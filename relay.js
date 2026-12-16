/* MMM-VideoPlayerMulti: the built-in stream relay.
 *
 * go2rtc (https://github.com/AlexxIT/go2rtc, MIT) turns an RTSP camera into a stream
 * the browser plays (MSE). This file fetches the go2rtc binary for this machine, runs
 * it on localhost only, and passes the two things the page needs through
 * MagicMirror's own web server:
 *
 *   GET  /MMM-VideoPlayerMulti/relay/video-stream.js, video-rtc.js  (the player)
 *   WS   /MMM-VideoPlayerMulti/relay/api/ws?src=vpm_...&t=<token>   (the video)
 *
 * Nothing else of go2rtc is reachable from outside: its API can add sources, so the
 * page only gets the player files and the registered stream names, behind a token.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const GO2RTC_VERSION = 'v1.10.0';
const PREFIX = '/MMM-VideoPlayerMulti/relay';
const PLAYER_FILES = new Set(['/video-stream.js', '/video-rtc.js']);
const STREAM_NAME = /^vpm_[a-z0-9_]+$/;

// go2rtc release asset for this platform, or null.
function assetName() {
  if (process.platform !== 'linux') return null;
  switch (process.arch) {
    case 'arm64': return 'go2rtc_linux_arm64';
    case 'x64': return 'go2rtc_linux_amd64';
    case 'ia32': return 'go2rtc_linux_i386';
    case 'arm': return String(process.config.variables.arm_version) === '6' ? 'go2rtc_linux_armv6' : 'go2rtc_linux_arm';
    default: return null;
  }
}

function isExecutable(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).size > 1e6; } catch { return false; }
}

function canWrite(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; }
}

// Where the binary lives: the module's bin/ (npm install puts it there), else a
// per-user cache (the module folder is often read-only to the MagicMirror user).
function candidates() {
  const name = `go2rtc-${GO2RTC_VERSION}`;
  return [
    path.join(__dirname, 'bin', name),
    path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'MMM-VideoPlayerMulti', name),
    path.join(os.tmpdir(), 'MMM-VideoPlayerMulti', name),
  ];
}

async function download(dest, log) {
  const asset = assetName();
  if (!asset) throw new Error(`no go2rtc build for ${process.platform}/${process.arch}: install go2rtc and set relayBinary`);
  const url = `https://github.com/AlexxIT/go2rtc/releases/download/${GO2RTC_VERSION}/${asset}`;
  log(`downloading ${url}`);
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`download failed: HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 1e6 || buf.readUInt32BE(0) !== 0x7f454c46) throw new Error('download is not a Linux binary');
  const tmp = `${dest}.${process.pid}.part`;
  fs.writeFileSync(tmp, buf, { mode: 0o755 });
  fs.renameSync(tmp, dest);
  return dest;
}

// The binary to run: relayBinary from the config, an existing one, or a fresh download.
async function ensureBinary(configured, log) {
  if (configured) {
    if (!isExecutable(configured)) throw new Error(`relayBinary ${configured} is not executable`);
    return configured;
  }
  const list = candidates();
  const found = list.find(isExecutable);
  if (found) return found;
  const dir = list.map(path.dirname).find(canWrite);
  if (!dir) throw new Error('no writable folder for the go2rtc binary');
  return download(path.join(dir, path.basename(list[0])), log);
}

class Relay {
  constructor(log, error) {
    this.log = log;
    this.error = error;
    this.port = 0;
    this.child = null;
    this.ready = null;
    this.stopped = false;
    this.token = crypto.randomBytes(16).toString('hex');
    this.attached = false;
  }

  // Start go2rtc once; resolves to its local API base URL.
  start(options) {
    if (this.ready) return this.ready;
    this.options = options;
    this.ready = (async () => {
      this.bin = await ensureBinary(options.relayBinary, this.log);
      this.port = Number(options.relayPort) || 1984;
      this.run();
      return `http://127.0.0.1:${this.port}`;
    })();
    this.ready.catch(() => { this.ready = null; });
    return this.ready;
  }

  run() {
    const conf = {
      api: { listen: `127.0.0.1:${this.port}` },
      // Internal RTSP server: only for sources that go through ffmpeg (when it exists).
      rtsp: { listen: `127.0.0.1:${this.port + 1}` },
      webrtc: { listen: '' },
      srtp: { listen: '' },
      log: { level: this.options.debug === true ? 'info' : 'warn' },
    };
    const child = spawn(this.bin, ['-config', JSON.stringify(conf)], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    const out = (d) => String(d).split('\n').filter(Boolean).forEach((l) => this.log(`go2rtc: ${l}`));
    child.stdout.on('data', out);
    child.stderr.on('data', out);
    child.on('error', (e) => this.error(`go2rtc: ${e.message}`));
    child.on('exit', (code, sig) => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopped) return;
      this.error(`go2rtc exited (${sig || code}), restarting in 5s`);
      setTimeout(() => { if (!this.stopped && !this.child) this.run(); }, 5000);
    });
  }

  stop() {
    this.stopped = true;
    if (this.child) this.child.kill('SIGTERM');
  }

  // Player files over HTTP, the video over a WebSocket: both through MagicMirror's port.
  attach(app, server) {
    if (this.attached || !app) return;
    this.attached = true;
    app.use(PREFIX, (req, res) => {
      const p = req.path || '/';
      if (req.method !== 'GET' || !PLAYER_FILES.has(p) || !this.port) { res.status(404).end(); return; }
      const up = http.get({ host: '127.0.0.1', port: this.port, path: p }, (r) => {
        res.status(r.statusCode);
        res.set('Content-Type', r.headers['content-type'] || 'application/javascript');
        res.set('Cache-Control', 'no-cache');
        r.pipe(res);
      });
      up.on('error', () => res.status(502).end());
    });
    if (!server) { this.error('no HTTP server to attach the video WebSocket to'); return; }
    server.on('upgrade', (req, socket, head) => {
      const u = new URL(req.url, 'http://x');
      if (!u.pathname.startsWith(`${PREFIX}/`)) return; // someone else's (socket.io)
      const src = u.searchParams.get('src') || '';
      if (u.pathname !== `${PREFIX}/api/ws` || u.searchParams.get('t') !== this.token || !STREAM_NAME.test(src) || !this.port) {
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      const up = net.connect(this.port, '127.0.0.1', () => {
        const lines = [`GET /api/ws?src=${src} HTTP/1.1`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i];
          if (/^(host|origin)$/i.test(k)) continue;
          lines.push(`${k}: ${req.rawHeaders[i + 1]}`);
        }
        lines.push(`Host: 127.0.0.1:${this.port}`);
        up.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head && head.length) up.write(head);
        up.pipe(socket);
        socket.pipe(up);
      });
      const close = () => { up.destroy(); socket.destroy(); };
      up.on('error', close);
      socket.on('error', close);
      up.on('close', close);
      socket.on('close', close);
    });
  }
}

module.exports = { Relay, ensureBinary, PREFIX, GO2RTC_VERSION };

// `node relay.js` (npm postinstall): fetch the binary into bin/ now, never fail the install.
if (require.main === module) {
  const dest = candidates()[0];
  if (isExecutable(dest) || !canWrite(path.dirname(dest))) process.exit(0);
  download(dest, (m) => console.log(`[MMM-VideoPlayerMulti] ${m}`))
    .then(() => console.log('[MMM-VideoPlayerMulti] go2rtc ready'))
    .catch((e) => console.log(`[MMM-VideoPlayerMulti] go2rtc not fetched now (${e.message}); the module fetches it on start`))
    .finally(() => process.exit(0));
}

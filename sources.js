/* MMM-VideoPlayerMulti: what kind of source each `streams` entry is.
 *
 *   rtsp://, rtsps://, rtmp://, http(s) camera (MJPEG), ffmpeg:...  -> the go2rtc relay
 *   http(s)://.../clip.mp4 (a video file on the web)                -> played by the page itself
 *   /path/clip.mp4, ~/clip.mp4, clip.mp4 (a file on this machine)    -> served by the module
 *
 * A local file is served only when it is listed in the config and is a video file, so the
 * route can never hand out anything else of the machine (config.js, keys, ...).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv|ogg)$/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// The folders a relative path is looked up in: MagicMirror's own folder, then the module's.
function roots(moduleDir) {
  const list = [];
  if (global.root_path) list.push(global.root_path);
  list.push(process.cwd(), moduleDir);
  return [...new Set(list)];
}

function resolveFile(src, moduleDir) {
  let p = src;
  if (/^file:\/\//i.test(p)) p = decodeURIComponent(p.replace(/^file:\/\//i, ''));
  if (p === '~' || p.startsWith('~/')) p = path.join(os.homedir(), p.slice(1));
  if (path.isAbsolute(p)) return path.normalize(p);
  for (const r of roots(moduleDir)) {
    const full = path.resolve(r, p);
    if (fs.existsSync(full)) return full;
  }
  return path.resolve(roots(moduleDir)[0], p);
}

// { type: 'relay', src } | { type: 'url', src } | { type: 'file', path } | { type: 'skip', why }
function classify(raw, moduleDir) {
  if (typeof raw !== 'string') return { type: 'skip', why: 'not a string' };
  const src = raw.trim();
  // An unset MirrorOS secret arrives empty or as its literal reference.
  if (src === '' || src.includes('${secret:')) return { type: 'skip', why: 'empty' };
  if (/^https?:\/\//i.test(src)) {
    let pathname = '';
    try { pathname = new URL(src).pathname; } catch { /* not a URL after all */ }
    return VIDEO_EXT.test(pathname) ? { type: 'url', src } : { type: 'relay', src };
  }
  if (SCHEME.test(src) && !/^file:\/\//i.test(src)) return { type: 'relay', src };
  const file = resolveFile(src, moduleDir);
  if (!VIDEO_EXT.test(file)) return { type: 'skip', why: `${src} is not a video file (${VIDEO_EXT.source})` };
  return { type: 'file', path: file };
}

module.exports = { classify, resolveFile, VIDEO_EXT };

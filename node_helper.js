const NodeHelper = require('node_helper');
const { spawn, execSync } = require('child_process');
const Log = require('logger');  // Import the Log module from MagicMirror
const fs = require('fs');
const { Relay } = require('./relay');
const { classify } = require('./sources');

module.exports = NodeHelper.create({
  start: function() {
    Log.log('[MMM-VideoPlayerMulti] Starting MMM-VideoPlayerMulti module...');
    this.config = {};
    this.streams = {};
    this.currentStreamIndex = { window1: -1, window2: -1 };
    this.vpmProcesses = { window1: null, window2: null }; // Track vpm processes for each window
    this.streamInterval = 30000;
    this.streamSwitcher = null;
    this.relayTimer = null;
    this.relay = new Relay(
      (m) => this.debug(m),
      (m) => Log.error(`[MMM-VideoPlayerMulti] ${m}`)
    );
  },

  stop: function() {
    this.relay.stop();
  },

  // Handle socket notifications from the frontend
  socketNotificationReceived: function(notification, payload) {
    switch(notification) {
      case 'SET_CONFIG':
        this.debug('Received configuration for MMM-VideoPlayerMulti module');

        // Save the configuration
        this.config = payload;

        const payloadJson = JSON.stringify(payload);
        this.debug(`${payloadJson}`);
        
        if ((this.config.player || 'browser') === 'browser') {
          this.startRelay();
        } else {
          // Adjust layout for the external player windows
          this.adjustLayout();
        }
        break;
      case 'START_STREAM_CYCLE':
        this.debug('Stream cycle process started.');
        // Start the stream cycle after receiving the notification
        this.cycleStreams();
        break;
      case 'STOP_STREAM_CYCLE':
        this.debug('Stream cycle process stopped.');
        // Stop the stream cycle after receiving the notification
        this.stopStreams();
        break;
    }
  },

  // Browser mode: every stream gets a stable name and the page gets only those names,
  // never the URLs. Cameras go to the built-in go2rtc relay (started only when there is
  // one); a video file on the web plays in the page directly; a video file on this
  // machine is served by the module at /MMM-VideoPlayerMulti/file/<name>, behind the
  // same token as the relay. Repeated every minute, so a relay that restarted (and lost
  // its streams) gets them back.
  startRelay: function() {
    this.relay.attach(this.expressApp, this.io && this.io.httpServer);
    this.attachFiles();
    const register = async () => {
      const plan = {};
      let cameras = false;
      for (const [win, list] of Object.entries(this.config.streams || {})) {
        plan[win] = [];
        const seen = new Set();
        for (const [i, raw] of (Array.isArray(list) ? list : [list]).entries()) {
          const s = classify(raw, __dirname);
          if (s.type === 'skip') {
            if (s.why !== 'empty') this.warnOnce(`streams.${win}[${i}]: ${s.why}`);
            continue;
          }
          // The same source twice in one window would only switch to itself (and go dark
          // until its next keyframe): it plays once.
          const key = s.src || s.path;
          if (seen.has(key)) continue;
          seen.add(key);
          const name = `vpm_${win.toLowerCase().replace(/[^a-z0-9]/g, '')}_${i}`;
          if (s.type === 'relay') cameras = true;
          plan[win].push({ ...s, name });
        }
      }
      let base = null;
      if (cameras) {
        try {
          base = await this.relay.start(this.config);
        } catch (e) {
          Log.error(`[MMM-VideoPlayerMulti] relay: ${e.message}`);
          return false;
        }
      }
      const names = {};
      const files = new Map();
      let ok = true;
      for (const [win, list] of Object.entries(plan)) {
        names[win] = [];
        for (const s of list) {
          if (s.type === 'url') {
            names[win].push({ type: 'video', url: s.src });
            continue;
          }
          if (s.type === 'file') {
            if (!fs.existsSync(s.path)) this.warnOnce(`${s.path} does not exist (inside a container, the folder must be mounted)`);
            files.set(s.name, s.path);
            names[win].push({ type: 'video', url: `/MMM-VideoPlayerMulti/file/${s.name}?t=${this.relay.token}` });
            continue;
          }
          const url = `${base}/api/streams?name=${encodeURIComponent(s.name)}&src=${encodeURIComponent(s.src)}`;
          try {
            // 400 "config file disabled" still adds the stream (it only could not be saved).
            const r = await fetch(url, { method: 'PUT' });
            if (r.status >= 500) ok = false;
          } catch (e) {
            ok = false;
            this.debug(`relay not reachable yet: ${e.message}`);
          }
          names[win].push({ type: 'relay', name: s.name });
        }
      }
      this.files = files;
      if (ok && !this.relayReady) {
        this.relayReady = true;
        Log.log(`[MMM-VideoPlayerMulti] ${cameras ? 'relay running, ' : ''}streams registered`);
      }
      if (ok) this.sendSocketNotification('STREAMS_READY', { names, token: this.relay.token });
      return ok;
    };
    if (this.relayTimer) clearTimeout(this.relayTimer);
    const loop = async () => {
      const ok = await register();
      this.relayTimer = setTimeout(loop, ok ? 60000 : 5000);
    };
    loop();
  },

  // Local video files of the config, with Range support (seeking, looping).
  attachFiles: function() {
    if (this.filesAttached || !this.expressApp) return;
    this.filesAttached = true;
    this.expressApp.get('/MMM-VideoPlayerMulti/file/:name', (req, res) => {
      const file = this.files && this.files.get(req.params.name);
      if (!file || req.query.t !== this.relay.token) { res.status(404).end(); return; }
      res.sendFile(file, { dotfiles: 'allow', headers: { 'Cache-Control': 'no-cache' } }, (err) => {
        if (err && !res.headersSent) res.status(err.status || 404).end();
      });
    });
  },

  warnOnce: function(msg) {
    this.warned = this.warned || new Set();
    if (this.warned.has(msg)) return;
    this.warned.add(msg);
    Log.warn(`[MMM-VideoPlayerMulti] ${msg}`);
  },

  // Start or refresh the streams
  cycleStreams: function() {
    if ((this.config.player || 'browser') === 'browser') return;
    if (typeof this.config?.streams !== 'object') {
        this.debug("Error: config probably not initialized, streams is not yet set.");
        return;
    }

    this.debug('cycleStreams - STREAM_CYCLE_STARTED');
  
    // Fire up the streams immediately
    this.debug(`streams window1: ${this.config?.streams['window1'] ?? 'unknown'}`);
    if (this.config?.streams['window1'] === undefined) {
      this.debug('streams window1 is undefined - no stream to start');
    } else {
      this.switchStream('window1');
    }

    this.debug(`streams window2: ${this.config?.streams['window2'] ?? 'unknown'}`);
    if (this.config?.streams['window2'] === undefined) {
      this.debug('streams window2 is undefined - no stream to start');
    } else {
      this.switchStream('window2');
    }

    if (this.streamSwitcher == null) {
      this.streamSwitcher = setInterval(() => {
        if (this.config?.streams['window1'] === undefined) {
          this.debug('streams window1 is undefined - no stream to cycle');
        } else {
          this.switchStream('window1');
        }
        if (this.config?.streams['window2'] === undefined) {
          this.debug('streams window2 is undefined - no stream to cycle');
        } else {
          this.switchStream('window2');
        }
      }, this.config.streamInterval);  // Cycle based on the config
    
      this.sendSocketNotification('STREAM_CYCLE_STARTED');
    }
  },

  stopStreams: function() {
    this.debug('stopStreams - killVideoPlayerMulti');
    if (this.streamSwitcher != null) {
      clearInterval(this.streamSwitcher);
      if (this.config?.streams['window1'] === undefined) {
        this.debug('streams window1 is undefined - no stream to cycle');
      } else {
        this.killVideoPlayerMulti('window1');
      }
      if (this.config?.streams['window2'] === undefined) {
        this.debug('streams window2 is undefined - no stream to cycle');
      } else {
        this.killVideoPlayerMulti('window2');
      }
      this.streamSwitcher = null;
      this.currentStreamIndex = { window1: -1, window2: -1 };
    }
  },

  // Switch the stream for the given window
  switchStream: function(window) {
    this.debug('switchStream - killVideoPlayerMulti + launchVideoPlayerMulti');
    this.debug(`Switching stream for ${window}`);
    const windowStreams = this.config?.streams[window];
    this.debug(`windowStreams: ${windowStreams}`);
    const currentIndex = this.currentStreamIndex[window];
    this.debug(`currentIndex: ${currentIndex}`);
    const nextIndex = (currentIndex + 1) % windowStreams.length;
    this.debug(`nextIndex: ${nextIndex}`);

    // Update stream index
    this.currentStreamIndex[window] = nextIndex;

    if (currentIndex != nextIndex) {
        // Kill the old vpm process for the window using SIGTERM
        this.killVideoPlayerMulti(window);

        // Launch new vpm process for the window
        this.launchVideoPlayerMulti(windowStreams[nextIndex], window);
    }
  },

  // Kill any existing vpm process for a window using SIGTERM
  killVideoPlayerMulti: function(window) {
    const vpmProcess = this.vpmProcesses[window];
    this.debug(`killVideoPlayerMulti PID:${vpmProcess?.pid ?? 'undefined'}`);
    if (vpmProcess) {
      try {
        // Check if the process exists before killing
        process.kill(vpmProcess.pid, 0);
        
        this.debug(`Killing vpm process for ${window} PID ${vpmProcess.pid}`);
        process.kill(vpmProcess.pid, 'SIGTERM');
        this.vpmProcesses[window] = null;
      } catch (err) {
        this.debug(`Process ${vpmProcess.pid} for ${window} is not running.`);
      }
    }
  },

  // Launch a new vpm process for the window using spawn
  launchVideoPlayerMulti: function(stream, window) {
    if (!this.isMonitorOn()) {
      return;
    }

    const monitorAspect = this.config.monitorAspect || 0;
    const rotate = this.config.rotate ?? -1;
    const size = this.config.windowSize;
    const position = this.config[`${window}Position`] || this.config.windowPosition;

    this.debug(`Using ${this.config.player} for ${window}Position.`);

    let vpmProcess = {};

    try {
      // Spawn a new process
      if (this.config.player === 'mplayer') {
        // Experimental, not working with wayland
        const env = { ...process.env, DISPLAY: ':0' };
        const args = [  
          '-vo gl',
          '-noborder',
          '-monitoraspect',
          `${monitorAspect}`,
          `-vf`,
          `rotate=${rotate}`,
          '-geometry',
          `${position.x}:${position.y}`,
          `-xy`, `${size.width}`, `${size.height}`,

          // The stream itself
          `${stream}`,
        ];
        this.config.playerToSpawn = 'mplayer';
                
        vpmProcess = this.spawn(this.config.playerToSpawn, args, {env: env});
      } else if (this.config.player === 'vlc') {
        // Experimental, not working with wayland
        const env = {
          ...process.env, 
          WAYLAND_DISPLAY: 'none',
          DISPLAY: ':0'
        };
        const args = [
          '--intf', 'dummy',               // Use the dummy interface
          '--no-video-title-show',         // Don't show video title
          '--no-alsa',                     // Disable ALSA audio output
          '--no-audio',                    // Disable audio output
          '--no-osd',                      // Disable on-screen display
          '--no-interact',                 // Disable user interaction
          // '--vout', 'wayland',                // Disable video output (no display needed)
          '--aout', 'none',                // Disable audio output
          '--avcodec-hw', 'none',          // Disable hardware-accelerated decoding
          '--video-x', `${position.x}`,                // Position video at (0,0)
          '--video-y', `${position.y}`,                // Position video at (0,0)
          '--loop',                        // Loop the stream
    
          // The stream itself
          `${stream}`,
        ];
        
        this.config.playerToSpawn = 'cvlc';
                
        vpmProcess = this.spawn(this.config.playerToSpawn, args, {env: env});

      } else if (this.config.player === 'mpv') {
        // Wayland when the session has one (WAYLAND_DISPLAY set), X11 otherwise
        const wayland = !!process.env.WAYLAND_DISPLAY;
        const env = wayland ? { ...process.env } : { ...process.env, DISPLAY: process.env.DISPLAY || ':0' };
        const args = [
          '--no-config',               // Ignore config files for a clean start
          '--gpu-api=opengl',
          wayland ? '--gpu-context=wayland' : '--gpu-context=x11egl',
          '--vo=gpu',                  // Use GPU for video output (Wayland compatible)
          // '--gpu-context=wayland',     // Make use of video context wayland
          '--profile=low-latency',     // Optimize for low-latency (useful for streaming)
          '--no-audio',                // Disable audio output
          '--no-border',               // Remove window borders
          '--loop',                    // Loop the stream
          // '--quiet',                   // Suppress unnecessary log output
          // `--wid=${window}`,                   // Optionally, specify an existing window ID (use 0 for headless)
          // '--input-ipc-server=/tmp/mpvsocket', // IPC for controlling MPV via socket (optional)
                
          // Window positioning and sizing
          `--geometry=${position.x}:${position.y}`,  // Set the window position (x, y)
          `--autofit-larger=${size.width}x${size.height}`, // Set the window size (width x height)

          // The stream itself
          `${stream}`,
        ];
        
        this.config.playerToSpawn = 'mpv';
                
        vpmProcess = this.spawn(this.config.playerToSpawn, args, {env: env});

      } else if (this.config.player === 'gstreamer') {
        // Experimental, not working with wayland
        const env = { ...process.env, DISPLAY: ':0' };
        const args = [
          'rtspsrc',                     // RTSP source element
          'latency=0',                   // Minimize latency
          
          // The stream itself
          `location=${stream}`,

          '! decodebin',                 // Decode the incoming video stream
          '! videoconvert',              // Convert the video to a usable format
          '! xvimagesink',              // Convert the video to a usable format

          `window-x=${position.x}`,
          `window-y=${position.y}`,
          `width=${size.width}`,
          `height=${size.height}`,
        ];
        this.config.playerToSpawn = 'gst-launch-1.0';
                
        vpmProcess = this.spawn(this.config.playerToSpawn, args, {env: env});

      } else if (this.config.player === 'ffmpeg') {
        // Experimental, not working with wayland
        const env = { ...process.env, DISPLAY: ':0' };
        const args = [
          '-hide_banner',                // Hide FFmpeg banner
          '-loglevel', 'error',          // Suppress unnecessary logs
          '-an',                         // Disable audio
          '-vn',                         // Disable video
          '-f', 'null',                  // Output to a null file (discards the output)
          '/dev/null',                    // Send the output to null (discards the stream)
          
          // The stream itself
          '-i', `${stream}`,  // RTSP stream URL
        ];
                
        this.config.playerToSpawn = 'ffmpeg';
                
        vpmProcess = this.spawn(this.config.playerToSpawn, args, {env: env});
      } else {
        throw Error(`${this.config.player} is not a valid player, check your config! Exiting...`);
      }

      // Track the process for future termination
      this.vpmProcesses[window] = vpmProcess;

      this.debug(`Launched process for ${window} with PID ${vpmProcess.pid}`);

      // Handle standard output and error
      vpmProcess.stdout.on('data', (data) => {
        // this.debug(`[${window}] stdout: ${data}`);
      });

      vpmProcess.stderr.on('data', (data) => {
        // this.debug(`[${window}] stderr: ${data}`);
      });

      // A missing player binary must not take MagicMirror down (unhandled 'error').
      vpmProcess.on('error', (e) => {
        Log.error(`[MMM-VideoPlayerMulti] ${this.config.playerToSpawn}: ${e.message}`);
      });

      vpmProcess.on('close', (code) => {
        this.debug(`Process for ${window} exited with code ${code}`);
        if (this.vpmProcesses[window] === vpmProcess) {
          this.vpmProcesses[window] = null;
          if (this.streamSwitcher != null) {
            setTimeout(() => {
              if (this.streamSwitcher != null && this.vpmProcesses[window] == null) this.launchVideoPlayerMulti(stream, window);
            }, 5000);
          }
        }
      });
    } catch (e) {
      Log.error(`[MMM-VideoPlayerMulti] Error: ${JSON.stringify(e)}`);
      return;
    }
  },

  // Adjust stream positions and size based on layout
  adjustLayout: function() {
    if (typeof this.config?.windowPosition !== 'object') {
        this.debug("Error: config probably not initialized, windowPosition is not yet set.");
        return;
    }

    const windowPosition = this.config.windowPosition; // General window position for window1
    const windowSize = this.config.windowSize;
    const layout = this.config.layout;

    // Calculate position for second window automatically based on layout
    if (layout === 'column') {
      // If layout is column, position window 2 below window 1
      this.config.window2Position = {
        x: windowPosition.x,  // Same x position
        y: windowPosition.y + windowSize.height + 5 // y position of window2 is below window1
      };
    } else if (layout === 'row') {
      // If layout is row, position window 2 to the right of window 1
      this.config.window2Position = {
        x: windowPosition.x + windowSize.width * 2 + 5, // x position of window2 is to the right of window1
        y: windowPosition.y  // Same y position
      };
    }
    this.debug(`adjustLayout - layout: ${layout} window1Position: ${this.config.windowPosition.x}:${this.config.windowPosition.y}`);
    this.debug(`adjustLayout - layout: ${layout} window2Position: ${this.config.window2Position.x}:${this.config.window2Position.y}`);
  },

  spawn: function (bin, args, env) {
    // Log.log(`${bin} ${args.join(' ')}`);

    return spawn(bin, args, env);
  },

  isMonitorOn() {
    let isMonitorOn = false;
    try {
        const wlrOutput = execSync("command -v wlr-randr && wlr-randr", { encoding: "utf-8", stdio: "pipe" });
        if (wlrOutput.includes("Enabled: yes")) isMonitorOn = true;
    } catch {}

    try {
        const xrandrOutput = execSync("command -v xrandr && xrandr", { encoding: "utf-8", stdio: "pipe" });
        if(xrandrOutput.split("\n").some(line => 
          line.includes(" connected") && /\d+x\d+/.test(line) // Ensure it's actively displaying something
        )) isMonitorOn = true;
      } catch {}

    Log.debug(`Monitor is: ${isMonitorOn ? 'on' : 'off'}`);
  
    return isMonitorOn;
  },

  debug: function (message) {
    if (this.config?.debug === true) {
      Log.debug(`[MMM-VideoPlayerMulti] ${message}`);
    }
  },

});

/* MagicMirror Module: MMM-VideoPlayerMulti
 *
 * Two ways to show camera / video streams:
 *
 * A source is an RTSP camera (rtsp://...), a video file on the web
 * (https://.../clip.mp4) or a video file on this machine (/path/clip.mp4).
 *
 *  - player "browser" (default): the stream plays inside the mirror page. The module
 *    runs its own go2rtc relay (relay.js) that turns an H.264 RTSP camera into a
 *    stream the browser plays (MSE), through MagicMirror's own port. The page only
 *    sees stream names, never the camera URLs. Works on Wayland, X11, kiosks and
 *    remote browsers, also when MagicMirror runs in a container.
 *  - player "mpv" | "mplayer" | "vlc" | "gstreamer": the backend starts an external
 *    player window on the host display (legacy; needs the player and a display next
 *    to the MagicMirror process).
 */

Module.register('MMM-VideoPlayerMulti', {
  defaults: {
    title: null,
    debug: false,
    layout: 'column',          // column | row
    player: 'browser',         // browser | mpv | mplayer | vlc | gstreamer
    monitorAspect: 0,
    rotate: -1,
    windowSize: { width: 640, height: 360 },
    windowPosition: { x: 5, y: 225 },  // external players only
    streamInterval: 30000,     // cycle period when a window has more than one stream
    // How the next source comes in: none | fade | slide (= slide-left) | slide-right |
    // slide-up | slide-down | zoom | random, and how long it takes (ms).
    transition: 'fade',
    transitionDuration: 800,
    // Built-in go2rtc relay: its local port (127.0.0.1 only; the next port is its
    // internal RTSP server), an optional own binary, and the browser play modes.
    relayPort: 11984,
    relayBinary: '',
    relayModes: 'mse',
    streams: {
      window1: [],
      window2: []
    }
  },

  start: function () {
    this.names = null;            // { window1: [relay names], ... } once registered
    this.index = { window1: 0, window2: 0 };
    this.active = true;
    this.cycler = null;
    this.tiles = {};              // { window1: tile element } of the shown DOM
    this.waits = {};              // { window1: timer } of a camera that has not shown a picture yet
    if (this.config.title) this.data.header = this.config.title;
    this.sendSocketNotification('SET_CONFIG', this.config);
  },

  getStyles: function () {
    return ['MMM-VideoPlayerMulti.css'];
  },

  isBrowser: function () {
    return (this.config.player || 'browser') === 'browser';
  },

  socketNotificationReceived: function (notification, payload) {
    if (notification === 'STREAMS_READY' && this.isBrowser()) {
      // Sent again every minute: rebuild the players only when something changed,
      // or the video would restart each time.
      const same = this.token === payload.token && JSON.stringify(this.names) === JSON.stringify(payload.names);
      this.names = payload.names;
      this.token = payload.token;
      if (same) return;
      this.loadPlayer();
      this.startCycle();
      this.updateDom();
    }
  },

  notificationReceived: function (notification, payload) {
    switch (notification) {
      case 'DOM_OBJECTS_CREATED':
        this.setActive(true);
        break;
      case 'MMM_PIR-SCREEN_POWERSTATUS':
        this.setActive(payload == true);
        break;
      case 'NEW_PAGE':
      case 'PAGE_CHANGED':
        this.setActive(payload == 0);
        break;
    }
  },

  setActive: function (on) {
    this.active = on;
    if (this.isBrowser()) {
      // Stopping = removing the players, so nothing is pulled while the screen is off.
      this.updateDom();
    } else {
      this.sendSocketNotification(on ? 'START_STREAM_CYCLE' : 'STOP_STREAM_CYCLE');
    }
  },

  // The relay is reached through the MagicMirror server itself (same origin).
  relayBase: function () {
    return `${window.location.origin}/MMM-VideoPlayerMulti/relay`;
  },

  // The relay serves its player as a custom element; build players only once it is
  // defined (properties set on a not-yet-upgraded element would shadow its setters).
  loadPlayer: function () {
    const cameras = Object.values(this.names || {}).some((l) => l.some((s) => s.type === 'relay'));
    if (!cameras) {
      this.playerReady = true;
      return;
    }
    if (!document.getElementById('vpm-video-stream-js')) {
      const s = document.createElement('script');
      s.type = 'module';
      s.id = 'vpm-video-stream-js';
      s.src = `${this.relayBase()}/video-stream.js`;
      document.head.appendChild(s);
    }
    window.customElements.whenDefined('video-stream').then(() => {
      this.playerReady = true;
      this.updateDom();
    });
  },

  startCycle: function () {
    if (this.cycler) return;
    const many = Object.values(this.names || {}).some((l) => l.length > 1);
    if (!many) return;
    this.cycler = setInterval(() => {
      if (!this.active) return;
      let rebuild = false;
      for (const w of Object.keys(this.names)) {
        if (this.names[w].length < 2) continue;
        this.index[w] = (this.index[w] + 1) % this.names[w].length;
        if (!this.swapPlayer(w)) rebuild = true;
      }
      if (rebuild) this.updateDom();
    }, this.config.streamInterval);
  },
  // The player of the window's current source: go2rtc's <video-stream> for a camera,
  // a plain <video> for a video file.
  makePlayer: function (w) {
    const list = this.names[w];
    const item = list[this.index[w] % list.length];
    if (item.type === 'video') {
      const v = document.createElement('video');
      v.className = 'vpm-player';
      v.muted = true;
      v.autoplay = true;
      v.loop = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.src = item.url;
      return v;
    }
    const ws = this.relayBase().replace(/^http/, 'ws');
    const player = document.createElement('video-stream');
    player.className = 'vpm-player';
    player.mode = this.config.relayModes;
    player.media = 'video';
    player.background = true; // keep playing when the kiosk tab is not focused
    player.visibilityCheck = false;
    player.src = `${ws}/api/ws?src=${encodeURIComponent(item.name)}&t=${this.token}`;
    return player;
  },
  // A player taken off the page must be closed by hand: with `background` set, go2rtc's
  // player keeps its connection (and the camera stream) open after it is removed.
  stopPlayer: function (player) {
    if (player.tagName === 'VIDEO') {
      // Free the decoder and the download now, not when the element is collected.
      player.pause();
      player.removeAttribute('src');
      player.load();
      player.remove();
      return;
    }
    try { if (typeof player.ondisconnect === 'function') player.ondisconnect(); } catch (e) { /* already closed */ }
    player.remove();
  },
  // Next camera in a shown tile. A Pi decodes one camera at a time, so the two cannot
  // play side by side: the last picture of the current camera is kept as a still, the
  // current player is closed, and the still stays until the new camera plays (it only
  // starts at its next keyframe, which can be seconds away). A camera that shows no
  // picture within 12 s is skipped for the next one in the list. When the new one plays,
  // the still leaves with the configured transition (only a picture moves, so this costs
  // no second decoder).
  swapPlayer: function (w) {
    const tile = this.tiles[w];
    if (!tile || !tile.isConnected) return false;
    clearTimeout(this.waits[w]);
    const video = tile.querySelector('.vpm-player video') || tile.querySelector('video.vpm-player');
    if (video && video.readyState >= 2 && video.videoWidth) {
      // A fresh still of what is on screen now; an older one (still leaving) goes.
      for (const s of tile.querySelectorAll('canvas.vpm-still')) s.remove();
      const still = document.createElement('canvas');
      still.className = 'vpm-still';
      still.width = video.videoWidth;
      still.height = video.videoHeight;
      try {
        still.getContext('2d').drawImage(video, 0, 0);
        tile.appendChild(still);
      } catch (e) { /* no picture to keep */ }
    }
    for (const old of tile.querySelectorAll('.vpm-player')) this.stopPlayer(old);
    const next = this.makePlayer(w);
    const show = () => {
      clearTimeout(this.waits[w]);
      next.removeEventListener('playing', show, true);
      this.reveal(tile, next);
    };
    next.addEventListener('playing', show, true); // the inner <video>'s event, caught on the way down
    this.waits[w] = setTimeout(() => {
      next.removeEventListener('playing', show, true);
      if (!next.isConnected || this.names[w].length < 2) return;
      this.index[w] = (this.index[w] + 1) % this.names[w].length;
      this.swapPlayer(w);
    }, 12000);
    tile.insertBefore(next, tile.firstChild);
    return true;
  },

  // The ways a still can leave and the new picture come in: [still keyframes, new keyframes].
  transitions: {
    fade: [[{ opacity: 1 }, { opacity: 0 }], null],
    'slide-left': [[{ transform: 'translateX(0)' }, { transform: 'translateX(-100%)' }], [{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }]],
    'slide-right': [[{ transform: 'translateX(0)' }, { transform: 'translateX(100%)' }], [{ transform: 'translateX(-100%)' }, { transform: 'translateX(0)' }]],
    'slide-up': [[{ transform: 'translateY(0)' }, { transform: 'translateY(-100%)' }], [{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }]],
    'slide-down': [[{ transform: 'translateY(0)' }, { transform: 'translateY(100%)' }], [{ transform: 'translateY(-100%)' }, { transform: 'translateY(0)' }]],
    zoom: [[{ transform: 'scale(1)', opacity: 1 }, { transform: 'scale(1.3)', opacity: 0 }], [{ transform: 'scale(0.85)' }, { transform: 'scale(1)' }]]
  },
  transitionName: function () {
    let t = String(this.config.transition || 'none').toLowerCase();
    if (t === 'slide') t = 'slide-left';
    if (t === 'random') {
      const all = Object.keys(this.transitions);
      t = all[Math.floor(Math.random() * all.length)];
    }
    return this.transitions[t] ? t : 'none';
  },
  // The new source plays: the still of the previous one leaves.
  reveal: function (tile, next) {
    const stills = tile.querySelectorAll('canvas.vpm-still');
    const t = this.transitionName();
    const duration = Math.max(0, Number(this.config.transitionDuration) || 0);
    if (!stills.length || t === 'none' || !duration || typeof next.animate !== 'function') {
      for (const s of stills) s.remove();
      return;
    }
    const [out, inn] = this.transitions[t];
    const opts = { duration, easing: 'ease-in-out', fill: 'forwards' };
    for (const s of stills) {
      const a = s.animate(out, opts);
      a.onfinish = () => s.remove();
      a.oncancel = () => s.remove();
    }
    if (inn) next.animate(inn, { duration, easing: 'ease-in-out' });
  },

  getDom: function () {
    // The DOM is rebuilt (screen off/on, page change, new streams): close the old players.
    for (const t of Object.values(this.tiles || {})) for (const p of t.querySelectorAll('.vpm-player')) this.stopPlayer(p);
    for (const t of Object.values(this.waits || {})) clearTimeout(t);
    this.tiles = {};
    this.waits = {};
    const wrapper = document.createElement('div');
    if (!this.isBrowser()) return wrapper;
    wrapper.className = `vpm vpm-${this.config.layout === 'row' ? 'row' : 'column'}`;
    if (!this.active || !this.names || !this.playerReady) return wrapper;
    for (const w of Object.keys(this.names)) {
      const list = this.names[w];
      if (!list.length) continue;
      const tile = document.createElement('div');
      tile.className = `vpm-tile vpm-${w}`;
      tile.style.width = `${this.config.windowSize.width}px`;
      tile.style.aspectRatio = `${this.config.windowSize.width} / ${this.config.windowSize.height}`;
      tile.appendChild(this.makePlayer(w));
      this.tiles[w] = tile;
      wrapper.appendChild(tile);
    }
    return wrapper;
  }
});

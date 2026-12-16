/* MagicMirror Module: MMM-VideoPlayerMulti
 *
 * Two ways to show camera / video streams:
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
      for (const w of Object.keys(this.names)) {
        if (this.names[w].length > 1) this.index[w] = (this.index[w] + 1) % this.names[w].length;
      }
      this.updateDom();
    }, this.config.streamInterval);
  },

  getDom: function () {
    const wrapper = document.createElement('div');
    if (!this.isBrowser()) return wrapper;
    wrapper.className = `vpm vpm-${this.config.layout === 'row' ? 'row' : 'column'}`;
    if (!this.active || !this.names || !this.playerReady) return wrapper;
    const ws = this.relayBase().replace(/^http/, 'ws');
    for (const w of Object.keys(this.names)) {
      const list = this.names[w];
      if (!list.length) continue;
      const tile = document.createElement('div');
      tile.className = `vpm-tile vpm-${w}`;
      tile.style.width = `${this.config.windowSize.width}px`;
      tile.style.aspectRatio = `${this.config.windowSize.width} / ${this.config.windowSize.height}`;
      const player = document.createElement('video-stream');
      player.mode = this.config.relayModes;
      player.media = 'video';
      player.background = true; // keep playing when the kiosk tab is not focused
      player.visibilityCheck = false;
      player.src = `${ws}/api/ws?src=${encodeURIComponent(list[this.index[w] % list.length])}&t=${this.token}`;
      tile.appendChild(player);
      wrapper.appendChild(tile);
    }
    return wrapper;
  }
});

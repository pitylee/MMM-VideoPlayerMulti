/* MagicMirror Module: MMM-VideoPlayerMulti.js
 * This script communicates with the backend (node_helper.js) to control vpm window streaming
 * It starts the stream cycle process only after the DOM is fully loaded.
 */

Module.register('MMM-VideoPlayerMulti', {
    // Define the module's defaults
    defaults: {
      title: null,
      useTwoWindows: true,
      debug: false,
      layout: 'column',
      player: 'mplayer',
      monitorAspect: 0,
      rotate: -1,
      windowSize: { width: 640, height: 480 },
      windowPosition: { x: 5, y: 225 }, 
      streamInterval:30000,
      streams: {
        window1: [
          'http://stream1.example.com/video1',
          'http://stream2.example.com/video1'
        ],
        window2: [
          'http://stream1.example.com/video2',
          'http://stream2.example.com/video2'
        ]
      }
    },
  
    // Start the module
    start: function() {
      Log.info('MMM-VideoPlayerMulti module starting...');
    
      // Send the configuration to the backend
      this.sendSocketNotification('SET_CONFIG', this.config);
      
      if(this.config.title) this.data.header = this.config.title;
    },
  
    // Define socket notification handlers
    socketNotificationReceived: function(notification, payload) {
      switch(notification)
      {
        case 'STREAM_CYCLE_STARTED':
          Log.info('Stream cycle process started.');
          break;
      }
    },
  
    // This function listens to the DOM_CREATED event and starts the stream cycle process
    notificationReceived: function(notification, payload, sender) {
      switch(notification) {
        case 'DOM_OBJECTS_CREATED':
          Log.info('DOM created. Starting the stream cycle process...');
          
          // Send the notification to the backend to initiate the stream cycle
          this.sendSocketNotification('START_STREAM_CYCLE');
          break;
        case 'MMM_PIR-SCREEN_POWERSTATUS':
          Log.info(`Received PIR Screen Show Notification ${payload}`);
          if (payload == true) {
            this.sendSocketNotification('START_STREAM_CYCLE');
          }
          else {
            this.sendSocketNotification('STOP_STREAM_CYCLE');
          }
          break;
        case 'NEW_PAGE':
          Log.info(`Received MMM-pages NEW_PAGE ${payload}`);
          this.curPage = payload;
          if (payload == 0) {
            this.sendSocketNotification('START_STREAM_CYCLE');
          }
          else {
            this.sendSocketNotification('STOP_STREAM_CYCLE');
          }
          break;
        case 'PAGE_CHANGED':
          Log.info(`Received MMM-pages PAGE_CHANGED ${payload}`);
          this.curPage = payload;
          if (payload == 0) {
            this.sendSocketNotification('START_STREAM_CYCLE');
          }
          else {
            this.sendSocketNotification('STOP_STREAM_CYCLE');
          }
          break;
        case 'MAX_PAGES_CHANGED':
          Log.info(`Received MMM-pages PAGE_NUMBER_IS ${payload}`);
          this.maxPages = payload;
          break;
      }
    },

    getDom: function() {
        var wrapper = document.createElement("div");
        wrapper.innerHTML = '';
        return wrapper;
    }
  });

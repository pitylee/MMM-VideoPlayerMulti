# MMM-VideoPlayerMulti
This is a module for [MagicMirror²](https://github.com/MagicMirrorOrg/MagicMirror) that uses VideoPlayerMulti to display various video files and RTSP streams.

## Screenshot
![Screenshot](screenshot.png)

## Project Status
This module is working. The external players have some positioning issues.<br>
See the [known bugs](#known-bugs) section for details.

PIR functions have not been tested by me, as I do not use it.

## Browser player (default)
With `player: 'browser'` the streams play inside the MagicMirror page, so they work
on Wayland, X11, kiosk browsers and remote browsers alike, and need no player on the
MagicMirror host. A [go2rtc](https://github.com/AlexxIT/go2rtc) relay converts each
stream (RTSP, HTTP, files, anything ffmpeg reads) into one the browser can play.

- The module's backend registers every stream with the relay (`relayInternal`,
  default `http://camera:1984`) under a name like `vpm_window1_0`. The page only
  gets these names, never the camera addresses.
- The page connects to the relay on the host it was loaded from, at `relayPort`
  (default `1984`). The relay must allow cross-origin requests (`api: origin: "*"`).
- On MirrorOS the relay starts by itself when this module is installed
  (`package.json` asks for the `camera-relay` service).

Run your own relay elsewhere, for example with Docker:
```sh
docker run -d --name go2rtc -p 1984:1984 alexxit/go2rtc \
  go2rtc -config '{"rtsp":{"listen":"127.0.0.1:8554"},"webrtc":{"listen":""},"api":{"listen":":1984","origin":"*"}}'
```
and set `relayInternal: 'http://<relay-host>:1984'`.

| Option | Description | Default |
| ------------- | ------------- | ------------- |
| `player` | `browser`, or an external player: `mpv`, `mplayer`, `vlc`, `gstreamer`. | browser |
| `relayInternal` | Where the module's backend reaches the relay. | http://camera:1984 |
| `relayPort` | The relay's port, as the browser reaches it. | 1984 |
| `relayModes` | go2rtc playback modes, in order of preference. | mse,mjpeg |

The external players open their own window next to MagicMirror and need that player
installed on the same machine; `mpv` uses Wayland when `WAYLAND_DISPLAY` is set.

## Installation of mplayer
### Verify if mplayer is already installed
```shell
$ which mplayer
/usr/bin/mplayer
$ which cvlc
/usr/bin/cvlc
$ which mpv
/usr/bin/mpv
```
### Install players (when not installed yet)

```shell
sudo -i
apt-get -qy --allow-unauthenticated install mplayer ; \
apt-get -qy --allow-unauthenticated install vlc-bin vlc-plugin-base ; \
apt-get -qy --allow-unauthenticated install libavcodec-extra ffmpeg ; \
apt-get -qy --allow-unauthenticated install mpv ; \
apt-get -qy --allow-unauthenticated install gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-plugins-ugly ; \

```

## Installation of the MM module
1. In your terminal, change to your MagicMirror module directory `cd ~/MagicMirror/modules`

2. Clone this repository `git clone https://github.com/pitylee/MMM-VideoPlayerMulti`

3. Make changes to your `config.js` file.

### Config Example
Edit the file `~/MagicMirror/config/config.js` to add or modify the module.
```javascript
{
	module: 'MMM-VideoPlayerMulti',
	disabled: false,
	position: "top_left",
	header: "VideoPlayerMulti",
	config: {
	  useTwoWindows: true,
	  layout: 'row',
	  monitorAspect: 0,
	  rotate: -1,
	  windowSize: { width: 640, height: 360 },
	  windowPosition: { x: 5, y: 225 },
	  streamInterval: 30000,
	  streams: {
		window1: [
		  'something.mp4',
		  'something_else.mp4'
		],
		window2: [
		  'rtsp://foo',
		  'rtsp://bar',
		]
	  }
	}
},
```
## Configuration Options 
###
| Option | Description | Default |
| ------------- | ------------- | ------------- |
| `useTwoWindows`  | Use two windows. | true |
| `layout`  | Can be 'row' or 'column'. | row |
| `monitorAspect`  | Set the aspect ratio of your monitor or TV screen.<br>Examples:<br>16:9 or 1.7777<br>4:3 or 1.3333<br> | 0 |
| `rotate`  | Rotate window.<br>-1: Do not rotate (default).<br>0: Rotate by 90 degrees clockwise and flip.<br>1: Rotate by 90 degrees clockwise.<br>2: Rotate by 90 degrees counterclockwise.<br>3: Rotate by 90 degrees counterclockwise and flip. | -1 |
| `windowSize`  | Window size for both windows. | { width: 640, height: 360 } |
| `windowPosition`  | Position of the first window (window1).<br>[window2 is either 5px below or to the right of this window, depending on layout] | { x: 5, y: 225 } |
| `streamInterval`  | Cycles the streams defined in window1 and/or window2 after the provided interval (in milliseconds).<br>Where applicable, the streams will start from the beginning again (for example for mp4 videos). | 30000 |
| `streams`  | window1 and / or window2 streams [ mp4 , rtsp ]  |  |

### Streams for testing
These public streams can be used for testing:
- http://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4
- http://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ElephantsDream.mp4
- http://commondatastorage.googleapis.com/gtv-videos-bucket/sample/VolkswagenGTIReview.mp4

## Test environment
This procedure has been tested on:

- Raspberry Pi 4 Model B Rev 1.5 with 8 GB RAM
- Debian GNU/Linux 12 (bookworm)
- MagicMirror version: 2.30.0

## Support for MMM-pages
[Still under development]<br>
This module has support for the module MMM-pages:
https://github.com/sdetweil/MMM-pages

It will start and stop the video stream based on the notifications:
- NEW_PAGE
- PAGE_CHANGED

If payload == 0 then START_STREAM_CYCLE else STOP_STREAM_CYCLE.
Requirement for the moment, is that MMM-VideoPlayerMulti needs to have page index 0, so it needs to be the first page in the config.

## Known bugs
- When using 1 stream in 1 window, the positioning is not always correct. Restart of MM may be necessary.
- When using 2 streams in 1 window, the positioning is not correct when cycling through the streams.
- When using 2 streams in 2 windows, the positioning is not correct when cycling through the streams.

All 3 issues seem to be more related to mplayer then to the module.

## Opening Issues
Opening an Issue is possible, but I cannot promise to be able to do something about it.<br>
The code for the module was inherited and many stuff heavily depends on the VideoPlayerMulti code (the latest VideoPlayerMulti release is 1.5, created on 2022-02-27).

When opening an issue, be sure to include you config, a good description of the issue and [MMM-VideoPlayerMulti] entries you might find in the log(s).

## Contributions
Code adapted by user 'pitylee'.<br>
https://forum.magicmirror.builders/user/pitylee

## VideoPlayerMulti Project
VideoPlayerMulti Documentation:<br>
http://www.mplayerhq.hu/design7/documentation.html

## License
This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

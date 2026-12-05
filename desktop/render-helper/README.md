# editmamei-render

A small program bundled with Editmamei Desktop that renders one HTML page with the operating system's own webview and
answers over JSON lines. It downloads no browser. It holds no application logic: the caller sends the page, the files the
page may load, and the scripts to run, and asks for measurements, a PNG, or a recorded video file.

- **Windows**: WebView2 (through `wry`). Output comes from DevTools `Page.captureScreenshot` with a transparent default
  background; the device scale is forced to 1 whatever the display's scaling is, and the capture's scale is set by the
  viewport.
- **macOS**: WKWebView (through `wry`). Output comes from `takeSnapshot` with the web view's background switched off.
- **Linux**: WebKitGTK 4.1 (through `wry`), in a GTK offscreen window. Output comes from `webkit_web_view_get_snapshot`
  with a transparent background; the device scale is forced to 1 and the capture's scale is set with page zoom. Rendering
  is software only. With no display (`DISPLAY` and `WAYLAND_DISPLAY` unset) the helper starts its own `Xvfb`, if
  installed, and the X server goes away with the helper. The web process runs in WebKit's bubblewrap sandbox; where that
  cannot start (an unprivileged container), `open` fails and says so.
- One process renders one page. Start a new process for each page.

Environment: Desktop starts its own engine with `EDITMAMEI_RENDER_HELPER` set to the absolute path of this program. Nothing
else reads that variable here; the helper itself takes no environment and no arguments.

## Protocol

One JSON object per line on stdin; one JSON object per line back on stdout, in the order commands finish. Every request has
an `id` (any JSON value, echoed back), an `op`, and optionally `timeoutMs` (default 30000, clamped to 100..120000; `record` and `join` allow up to 600000).

An answer is `{"id": ..., "ok": true, "result": {...}}` or `{"id": ..., "ok": false, "error": "..."}`. stderr is for
diagnostics only and carries no page content.

### `open`

```json
{"id":1,"op":"open","document":"<!doctype html>...","width":300,"height":200,"scale":2,
 "origin":"http://compose.local","csp":"default-src 'none'; img-src http://compose.local data:",
 "assets":{"/photo/a.png":{"data":"<base64>"},"/font/My%20Font.ttf":{"data":"<base64>","type":"font/ttf"}},
 "window":"default"}
```

- `width`, `height`: the page's size in CSS pixels (1..16384). `scale`: pixels per CSS pixel in the capture (0.25..8,
  default 1); width x scale by height x scale may not pass 268 million pixels.
- `document`: the HTML text (at most 8 MiB). It is served at `<origin>/` with the policy in `csp` as a response header.
- `origin`: `http://host[:port]` or `https://host[:port]`. The document, the policy and the scripts are written with this
  origin. On Windows the page really runs there. On macOS and Linux a web view cannot take over http, so the page runs at a custom
  scheme and the helper replaces `origin` with the real one in the document, the policy and every script it is sent, and
  replaces it back in every value it returns. The caller never sees the difference.
- `csp`: the Content-Security-Policy for the document (at most 4096 bytes, no line breaks). The page's own scripts are
  expected to be forbidden by it; scripts the caller sends with `evaluate` are not subject to it. On macOS and Linux the
  policy is also written into the document as a `<meta>`.
- `assets`: files the page may load, by URL path exactly as the page requests it (so a percent-encoded name stays
  encoded). `data` is base64; `type` is optional (otherwise sniffed from the bytes, then the extension). At most 512
  assets, 64 MiB each, 256 MiB together. A path may use letters, digits and `/ - . _ ~ %`; no `..`, `//`, query or fragment.
- `window`: `default`, `hidden`, `offscreen` or `visible` (visible is for debugging). The window is never shown on a
  display by default: Windows keeps it hidden; macOS parks it off screen (a web view paints only inside a window); Linux
  uses a GTK offscreen window.

Answer: `{"loaded": true, "backend": "webview2" | "wkwebview" | "webkitgtk", "buildMs": n, "totalMs": n, "profile": path | null}` once the
page has loaded. `profile` is the helper's own temporary folder (Windows: the browser's user data; Linux: the compiled content filter),
deleted when the helper exits.

### `evaluate`

`{"id":2,"op":"evaluate","script":"..."}` runs `script` in the page and answers `{"value": <JSON>}`. The script is a
JavaScript expression and may be a promise (it is awaited). `value` is the JSON-serializable result (`null` for
`undefined`). A script that throws answers an error.

### `capture`

`{"id":3,"op":"capture"}` answers `{"png": "<base64>", "width": n, "height": n}`: the page on a transparent background,
`width x scale` by `height x scale` pixels. It can be called more than once.

### `record` (Windows, macOS, Linux)

```json
{"id":7,"op":"record","out":"video.mp4","format":"mp4","fps":30,"from":0,"to":12,
 "seek":"(document.getAnimations().forEach(a=>{a.pause();a.currentTime=__T__*1000}), new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(1)))))",
 "quality":92,"timeoutMs":600000}
```

Steps the open page through the times `from..to` and writes the frames as a video file.

- `fps`: a whole number, 1..60. The frames are `round(from*fps)` up to (not including) `round(to*fps)`; at most 5400 (90 s at 60 fps). Frame
  `f` is at `f/fps` seconds.
- `seek`: a JavaScript expression, awaited like `evaluate`. Every `__T__` in it is replaced by the frame's time in seconds
  before each frame (at most 64 KiB).
- `format`: `mp4` (H.264: Media Foundation on Windows, hardware where the machine has it; AVFoundation on macOS; on Linux
  GStreamer with the system's own encoder, the first of `x264enc`, `openh264enc`, `vah264enc`, `vaapih264enc` that starts,
  and an error naming the package to install when there is none; width and height must be even; bitrate about width x
  height x fps x 0.06 bits a second, kept between 1.5 and 10 Mbps, as on every platform) or `gif` (256 colors chosen for
  each frame, delay `round(100/fps)` centiseconds, loops forever).
- `quality`: JPEG quality of the capture, 1..100 (default 92). Frames are captured with `Page.captureScreenshot`, decoded in
  the helper and passed to the encoder on its own thread; a frame whose size differs from the first frame's is an error.
- `downscale`: 1 or 2 (default 1). Open the page at scale 2 and each captured frame is reduced by the factor with an
  area average (box filter) before encoding, so the file is the capture size divided by the factor. The capture must divide
  evenly, and an MP4 must still have an even width and height after the reduction. Applies to MP4 and GIF.
- `subframes`: 1..8 (default 1), for motion blur. Each output frame is the per-channel mean of `subframes` captures seeked
  at `f/fps + k/(fps x subframes)`, k = 0..subframes-1. The frame count, timestamps and file stay those of `fps`; the
  capture time grows with `subframes`. The reduction by `downscale` is applied to each capture before they are averaged.
- `timeoutMs`: for `record` alone it may be up to 600000 (default 120000).
- `out`: a plain file name, `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(mp4|gif)$`, with the extension equal to `format`, and not a
  Windows device name (`CON`, `NUL`, `COM1` ...). The file is created in the helper's current working directory, as a new
  file: if anything is already there the command fails and what was there is untouched. A failed or timed-out recording
  deletes its partial file.

Answer: `{"frames": n, "bytes": n, "width": n, "height": n, "fps": n, "format": "mp4"|"gif", "captureMs": n, "encodeMs": n,
"totalMs": n}`. `captureMs` is the time spent seeking and capturing, `encodeMs` the encoder thread's own busy time.

### `join`

```json
{"id":8,"op":"join","parts":["part-1.mp4","part-2.mp4"],"out":"video.mp4","audio":"mix.wav","timeoutMs":120000}
```

Joins MP4 files written by `record` into one MP4, in order, without re-encoding, and can add a sound track. On Windows the H.264
samples are remuxed through a Media Foundation source reader and sink writer in pass-through, with timestamps continuing
across the parts; on Linux through GStreamer (below); on macOS through an AVAssetReader and AVAssetWriter, one part only (a Mac video is recorded whole). It needs
no open page, so a helper can be started only to join.

- `parts`: 1..8 names, each following `record`'s `out` rule (a plain name in the helper's working directory, `.mp4`). They
  must exist, and must have been recorded with the same size, fps and codec settings: otherwise the command fails and says
  what differs. Parts are left in place. On macOS exactly one.
- `audio` (optional): a plain `.wav` name in the working directory, which must be exactly 16-bit stereo PCM at 44.1 kHz with
  the canonical 44-byte header (what `decode` and the mixer write). It is encoded AAC-LC at 192 kbit/s by the system's own
  encoder and written as a second stream, interleaved with the video. Sound after the video's end is cut; a shorter track
  leaves silence after it.
- `out`: one name under the same rule, created new (refused if anything is already there, or if it is one of the parts). A
  failed or timed-out join deletes its partial file. A join, a `decode` and a `record` never run at the same time.
- `timeoutMs`: up to 600000, like `record`.

On Linux the samples are remuxed through GStreamer (`qtdemux`, `concat`, `mp4mux`), with the same checks, and the sound track
is encoded by the first of `avenc_aac`, `fdkaacenc`, `voaacenc` that is installed (an error names the package when there is
none). The packages recommend `gstreamer1.0-libav` (deb) and `gstreamer1-plugin-libav` (rpm) for `avenc_aac`; Ubuntu also has
`voaacenc` in plugins-bad, and Fedora Workstation ships `avenc_aac` and `fdkaacenc`.

Answer: `{"frames": n, "bytes": n, "audio": true|false}`.

### `decode`

```json
{"id":9,"op":"decode","in":"music.mp3","out":"music.wav","seconds":95,"timeoutMs":120000}
```

Decodes the first audio stream of a sound file with the system's own decoder (Media Foundation on Windows, AVFoundation on
macOS, GStreamer on Linux) and writes it as a 16-bit PCM WAV with the canonical 44-byte header. It needs no open page.

- `in`: a plain name in the working directory ending in `.wav`, `.mp3`, `.m4a`, `.aac` or `.flac` (the name rule is
  `record`'s, with these extensions). It must be a file, not a link. What the system cannot read is an error.
- `out`: a plain `.wav` name, created new, not the input. A failed decode deletes its partial file.
- `seconds` (optional): stop after this much sound, more than 0 and at most 600 (the default).
- The WAV is 44.1 kHz stereo, converted by the system's reader, so ten minutes is at most about 106 MB. Where Windows
  cannot convert a file, it keeps the file's own sample rate and channel count (8000..192000 Hz, 1..8 channels).

Answer: `{"rate": n, "channels": n, "frames": n, "bytes": n}`.

### `blocked`

`{"id":4,"op":"blocked"}` answers `{"refused": [...], "violations": [{"directive": "...", "url": "..."}]}`.

- `refused`: URLs the page asked for that were refused (anything outside its own origin and assets, shortened to 80
  characters, at most 200). Also holds the URL of each policy violation that names one.
- `violations`: what the page's own policy reported (for example `img-src`, `script-src-elem`). `url` is `inline` or the
  blocked address.

### `cdp` (Windows only)

`{"id":5,"op":"cdp","method":"DOM.getDocument","params":{}}` makes one DevTools call and answers its result. On macOS and Linux it
answers an error.

### `close`

`{"id":6,"op":"close"}` closes the page, deletes the profile folder, answers `{}` and exits with status 0.

## Containment

- Every request outside the page's own origin is refused and recorded; a `data:` image is allowed. A request to the page's
  own origin is served only for the document and the given assets (no query or fragment). On Windows this happens at the
  request level (every request is intercepted), and the browser is also started with no host resolution and a proxy that
  answers nothing. On macOS the policy is the guard, on Linux a content filter and a dead proxy (see below).
- The page cannot navigate away, open a window or start a download.
- The files the helper writes are `record`'s, `join`'s and `decode`'s output: a plain name in its working directory, created
  new (see `record`). `join` and `decode` also read their inputs by plain name from there, never through a link.
- Limits: the request line (384 MiB), the document, the assets, the page size and the capture's pixel count are capped as
  listed above; a request over a limit is answered with an error and the helper carries on.
- A hard time limit per command: past it the command is answered with an error that starts `timeout` and the helper exits
  with status 3. A page that hangs cannot be trusted with another command.
- The helper exits when stdin closes (the caller is gone), after removing its profile folder. Folders left by a helper that
  was killed outright are removed by the next helper that starts, once they are an hour old.

macOS has no request-level interception for http(s): there, the policy (header and `<meta>`), the navigation handler, and the
custom-scheme handler are the guards. On Linux a WebKit content filter blocks every load that is not on the page's own
scheme, `data:` or `blob:`, and the network process is pointed at a proxy that answers nothing; WebRTC and media capture
are off. DNS prefetching is asked off too, but WebKitGTK may ignore that setting, so a link hint the policy does not
govern (for example a DNS prefetch) is not blocked.

## Tests

```
cargo test                      # unit tests, and the helper against fixture pages (needs the platform's webview)
EDITMAMEI_RENDER_REPORT_DIR=out cargo test --test chrome_report -- --nocapture
```

The second writes the helper's PNGs and, when Chrome is found (or `CHROME_BIN` names it), the difference from Chrome's own
rendering. It is a report, not a gate. The fixture pages and the measuring script are in `tests/fixtures`.

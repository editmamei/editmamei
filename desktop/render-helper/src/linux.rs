//! Linux backend: WebKitGTK through wry. As on macOS, the page is served by a custom URL scheme, so it lives at
//! `emrender://localhost` and the helper swaps that origin for the one the client wrote, in the document, the policy and
//! the scripts it is sent, and back in the values it returns.
//!
//! What keeps the page off the network:
//! - the policy, as a response header and again as a `<meta>` in the document;
//! - a navigation handler that allows only the page itself, with no new windows and no downloads;
//! - a scheme handler that answers only the document and the assets it was given;
//! - a content filter that blocks every load not on the page's own scheme or `data:`/`blob:`;
//! - every request the network process could still make goes to a proxy that answers nothing.
//!
//! WebRTC and media capture are off, and WebRTC is removed from every frame. DNS prefetching is asked off, which
//! WebKitGTK may ignore. `sealed` is true only when the proxy and the filter both took.
//!
//! The window is a GTK offscreen window: it is never on a display, yet it counts as shown, so WebKit keeps painting and
//! keeps animation frames running. The web process runs in WebKit's own sandbox (bubblewrap). Where the sandbox cannot
//! start, as in an unprivileged container, the page fails with a message that says so; the helper never turns it off.
//!
//! WebKitGTK needs a display server. With neither `DISPLAY` nor `WAYLAND_DISPLAY` set, the helper starts its own `Xvfb`
//! when one is installed (`ensure_display`), and the X server goes away with the helper.

use crate::app::{Done, FrameDone, Loaded, Session};
use crate::proto::{self, Content, Open, Route};
use gtk::prelude::*;
use javascriptcore::ValueExt;
use serde_json::{json, Value};
use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use tao::event_loop::{EventLoop, EventLoopWindowTarget};
use webkit2gtk::{
    HardwareAccelerationPolicy, NetworkProxyMode, NetworkProxySettings, SettingsExt,
    SnapshotOptions, SnapshotRegion, WebContextExt, WebViewExt, WebsiteDataManagerExt,
};
use wry::http::{Request, Response};
use wry::{PageLoadEvent, WebView, WebViewBuilder, WebViewBuilderExtUnix, WebViewExtUnix};

pub const BACKEND: &str = "webkitgtk";

const SCHEME: &str = "emrender";

/// Loads the content filter lets through: the page's own scheme, inline data, and blobs the page made itself. Everything
/// else (http, https, ws, file, other schemes) is blocked before it reaches the network process.
const FILTER: &str = r#"[
 {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
 {"trigger":{"url-filter":"^emrender:"},"action":{"type":"ignore-previous-rules"}},
 {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
 {"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}}
]"#;

/// The X server this helper started, if it had to start one. It goes when the helper does (parent-death signal, and
/// `-terminate` once its last client is gone), so the helper never stops it on the way out: GTK still holds a connection
/// then, and losing it would end the process before its last answer is sent.
static XVFB: Mutex<Option<std::process::Child>> = Mutex::new(None);

/// Runs first, before GTK starts: a fixed device scale (the display's scaling must not leak into the capture), software
/// rendering (repeatable pixels, and no blank page on drivers that cannot share buffers), and a display server.
pub fn ensure_display() {
    // The helper is single-threaded until here, so changing the environment is safe.
    std::env::set_var("GDK_SCALE", "1");
    std::env::set_var("GDK_DPI_SCALE", "1");
    std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
    // The web process runs in WebKit's sandbox. This API version leaves it off by default, and it can only be turned on
    // before a context starts its first process, which wry does inside `build`; WebKit reads this when a context is made.
    std::env::set_var("WEBKIT_FORCE_SANDBOX", "1");
    // Inherited, this would skip bubblewrap while the context still reports the sandbox on.
    std::env::remove_var("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS");
    // No session bus and no accessibility bus: the helper uses neither, and on start-up GTK asks the session bus for the
    // session manager and the desktop portal. Where the bus can start a portal that never answers (a headless box, a CI
    // runner), that waits out D-Bus's 25-second timeout before the first command is read. With no bus to reach, GTK and
    // GLib carry on as a plain non-unique application.
    std::env::set_var(
        "DBUS_SESSION_BUS_ADDRESS",
        "unix:path=/dev/null/editmamei-render-has-no-session-bus",
    );
    std::env::set_var("NO_AT_BRIDGE", "1");
    let has = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
    if has("DISPLAY") || has("WAYLAND_DISPLAY") {
        return;
    }
    match start_xvfb() {
        Ok((display, auth)) => {
            std::env::set_var("DISPLAY", &display);
            std::env::set_var("XAUTHORITY", &auth);
            std::env::set_var("GDK_BACKEND", "x11");
        }
        Err(e) => {
            eprintln!("editmamei-render: {e}");
            println!(
                "{}",
                json!({"id": Value::Null, "ok": false, "error": format!("no display: {e}")})
            );
            std::process::exit(2);
        }
    }
}

/// A system program by absolute path, never through `PATH`: `/usr/bin` (Debian, Ubuntu, Fedora), or under the Nix package
/// the store path its wrapper sets in `env` (accepted only inside `/nix/store`, which only Nix writes).
fn system_program(name: &str, env: &str) -> Result<PathBuf, String> {
    if let Some(p) = std::env::var_os(env).map(PathBuf::from) {
        if p.is_absolute() && p.starts_with("/nix/store") && p.is_file() {
            return Ok(p);
        }
    }
    let p = PathBuf::from("/usr/bin").join(name);
    if p.is_file() {
        Ok(p)
    } else {
        Err(format!("{} is not installed", p.display()))
    }
}

/// The X server's cookie folder: 0700, this helper's own, removed when it exits (`cleanup_display`). Its name starts with
/// the profile prefix and this process id, so a folder left by a killed helper is swept up like a profile.
static XAUTH: Mutex<Option<PathBuf>> = Mutex::new(None);

/// One Xauthority entry for any host (FamilyWild) on display `number`, with an MIT-MAGIC-COOKIE-1.
fn xauth_entry(number: &str, cookie: &[u8]) -> Vec<u8> {
    let mut v = 0xffffu16.to_be_bytes().to_vec();
    for field in [&b""[..], number.as_bytes(), b"MIT-MAGIC-COOKIE-1", cookie] {
        v.extend_from_slice(&(field.len() as u16).to_be_bytes());
        v.extend_from_slice(field);
    }
    v
}

/// Writes `bytes` as a new 0600 file at `path` (through a new file and a rename when `path` exists).
fn write_private(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let tmp = path.with_extension("new");
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&tmp)
        .map_err(|e| format!("the X cookie could not be written: {e}"))?;
    f.write_all(bytes)
        .and_then(|()| f.sync_all())
        .map_err(|e| format!("the X cookie could not be written: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("the X cookie could not be written: {e}"))
}

/// A private folder for the X cookie, named like a profile folder of this process.
fn xauth_dir() -> Result<PathBuf, String> {
    use std::os::unix::fs::DirBuilderExt;
    let mut last = None;
    for attempt in 0..8u32 {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "{}{}-x{:x}",
            crate::app::profile_prefix(),
            std::process::id(),
            nanos ^ (u128::from(attempt) << 64)
        ));
        match std::fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => return Ok(dir),
            Err(e) => last = Some(e),
        }
    }
    Err(format!(
        "the X cookie folder could not be made: {}",
        last.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// Reads the display number Xvfb writes to `fd` once it listens, waiting until `until`.
fn read_display_number(fd: std::os::fd::OwnedFd, until: std::time::Instant) -> Result<u32, String> {
    use std::io::Read;
    use std::os::fd::AsRawFd;
    let mut file = std::fs::File::from(fd);
    let mut got = Vec::new();
    loop {
        let left = until.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() {
            return Err("Xvfb did not start in time".into());
        }
        let mut pfd = libc::pollfd {
            fd: file.as_raw_fd(),
            events: libc::POLLIN,
            revents: 0,
        };
        // SAFETY: one valid pollfd, for the duration of the call.
        let ready = unsafe { libc::poll(&mut pfd, 1, left.as_millis().min(1000) as libc::c_int) };
        if ready <= 0 {
            if let Some(c) = XVFB.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
                if let Ok(Some(status)) = c.try_wait() {
                    return Err(format!("Xvfb stopped at start ({status})"));
                }
            }
            continue;
        }
        let mut buf = [0u8; 16];
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("Xvfb's display number could not be read: {e}"))?;
        if n == 0 {
            return Err("Xvfb stopped at start".into());
        }
        got.extend_from_slice(&buf[..n]);
        if let Some(end) = got.iter().position(|&b| b == b'\n') {
            return std::str::from_utf8(&got[..end])
                .ok()
                .and_then(|s| s.trim().parse().ok())
                .ok_or_else(|| "Xvfb gave no display number".to_string());
        }
        if got.len() > 32 {
            return Err("Xvfb gave no display number".into());
        }
    }
}

/// Starts a private X server: it picks a free display itself (`-displayfd`, so no other program can take the number
/// between a check and the start) and lets in only clients holding this helper's random cookie (`-auth`). Answers the
/// display and the cookie file for `DISPLAY` and `XAUTHORITY`.
fn start_xvfb() -> Result<(String, PathBuf), String> {
    use std::io::Read;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
    use std::os::unix::process::CommandExt;
    let xvfb = system_program("Xvfb", "EDITMAMEI_RENDER_XVFB").map_err(|_| {
        "no display is set and Xvfb is not installed (install the xvfb package to render without a desktop)"
            .to_string()
    })?;
    let mut cookie = [0u8; 16];
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut cookie))
        .map_err(|e| format!("no random cookie for the X server: {e}"))?;
    let dir = xauth_dir()?;
    *XAUTH.lock().unwrap_or_else(|p| p.into_inner()) = Some(dir.clone());
    let auth = dir.join("Xauthority");
    // The server loads every cookie in the file at start, whatever its display number; the file is rewritten for the
    // number it picks before any client reads it.
    write_private(&auth, &xauth_entry("0", &cookie))?;

    let mut fds = [0 as libc::c_int; 2];
    // SAFETY: pipe2 fills two descriptors on success, owned from here on. Both close on exec, so no other program this
    // helper starts inherits them; the child below clears the flag on the write end alone, for Xvfb.
    if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err(format!(
            "Xvfb could not start: {}",
            std::io::Error::last_os_error()
        ));
    }
    // SAFETY: both descriptors were just made by pipe2 and nothing else owns them.
    let (read_end, write_end) =
        unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) };
    let write_raw = write_end.as_raw_fd();
    let mut cmd = std::process::Command::new(&xvfb);
    cmd.arg("-displayfd")
        .arg(write_end.as_raw_fd().to_string())
        .arg("-auth")
        .arg(&auth)
        .args([
            "-screen",
            "0",
            "1920x1080x24",
            "-nolisten",
            "tcp",
            "-terminate",
        ])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    // SAFETY: prctl and fcntl only, in the child before exec: the X server is killed when this helper dies, however it
    // dies, and keeps only the pipe's write end (the read end closes on exec).
    unsafe {
        cmd.pre_exec(move || {
            libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGTERM);
            if libc::fcntl(write_raw, libc::F_SETFD, 0) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("Xvfb could not start: {e}"))?;
    drop(write_end);
    *XVFB.lock().unwrap_or_else(|p| p.into_inner()) = Some(child);
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let n = match read_display_number(read_end, until) {
        Ok(n) => n,
        Err(e) => {
            stop_xvfb();
            return Err(e);
        }
    };
    if let Err(e) = write_private(&auth, &xauth_entry(&n.to_string(), &cookie)) {
        stop_xvfb();
        return Err(e);
    }
    Ok((format!(":{n}"), auth))
}

/// Removes the X cookie folder. Called with the profile clean-up on every way out that runs Rust code.
pub fn cleanup_display() {
    if let Some(dir) = XAUTH.lock().unwrap_or_else(|p| p.into_inner()).take() {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Stops the X server this helper started, if any. Called on every way out that runs Rust code.
fn stop_xvfb() {
    if let Some(mut c) = XVFB.lock().unwrap_or_else(|p| p.into_inner()).take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

pub fn configure(_event_loop: &mut EventLoop<String>) {}

pub fn page_origin(_logical: &str) -> String {
    format!("{SCHEME}://localhost")
}

/// The policy is also written into the document, in case the response header is not applied to a custom scheme.
pub fn prepare_document(document: &str, csp: &str) -> String {
    proto::inject_meta_csp(document, csp)
}

/// Linux can always seal: the proxy and the content filter are part of every WebKitGTK the app supports.
pub fn can_seal() -> bool {
    true
}

struct LinuxSession {
    _window: gtk::Window,
    webview: Rc<WebView>,
    width: f64,
    height: f64,
    scale: f64,
}

/// The size, in pixels, of a page of `w` by `h` CSS pixels at `scale`.
fn pixels(w: f64, h: f64, scale: f64) -> (i32, i32) {
    ((w * scale).round() as i32, (h * scale).round() as i32)
}

/// `surface` drawn into a new image surface of exactly `w` x `h` pixels in `format`, over `under` (or nothing). A surface
/// a pixel or two off the asked size (WebKit rounds at fractional scales) is redrawn to it; one further off is an error,
/// never stretched.
fn exact(
    surface: &cairo::Surface,
    w: i32,
    h: i32,
    format: cairo::Format,
    under: Option<(f64, f64, f64)>,
) -> Result<cairo::ImageSurface, String> {
    if w <= 0 || h <= 0 {
        return Err("the picture has no size".into());
    }
    let (gw, gh) = match cairo::ImageSurface::try_from(surface.clone()) {
        Ok(img) => (img.width(), img.height()),
        Err(_) => {
            let ext = surface
                .map_to_image(None)
                .map_err(|e| format!("the snapshot could not be read: {e}"))?;
            (ext.width(), ext.height())
        }
    };
    if gw.abs_diff(w) > 2 || gh.abs_diff(h) > 2 {
        return Err(format!("the snapshot was {gw}x{gh}, not {w}x{h}"));
    }
    let out = cairo::ImageSurface::create(format, w, h)
        .map_err(|e| format!("the picture buffer could not be made: {e}"))?;
    {
        let cr = cairo::Context::new(&out).map_err(|e| e.to_string())?;
        if let Some((r, g, b)) = under {
            cr.set_source_rgb(r, g, b);
            cr.paint().map_err(|e| e.to_string())?;
        }
        if (gw, gh) != (w, h) {
            cr.scale(w as f64 / gw as f64, h as f64 / gh as f64);
        }
        cr.set_source_surface(surface, 0.0, 0.0)
            .map_err(|e| e.to_string())?;
        if under.is_none() {
            cr.set_operator(cairo::Operator::Source);
        }
        cr.paint().map_err(|e| e.to_string())?;
    }
    out.flush();
    Ok(out)
}

/// The snapshot as a PNG of exactly `w` x `h` pixels, transparency kept.
fn png_sized(surface: &cairo::Surface, w: i32, h: i32) -> Result<Vec<u8>, String> {
    let img = exact(surface, w, h, cairo::Format::ARgb32, None)?;
    let mut png = Vec::new();
    img.write_to_png(&mut png)
        .map_err(|e| format!("the snapshot could not be encoded: {e}"))?;
    Ok(png)
}

/// The snapshot over white, as RGB bytes of exactly `w` x `h` pixels, top row first: a video frame is opaque, and what
/// the page leaves transparent is white, as in a browser.
fn rgb_of(surface: &cairo::Surface, w: i32, h: i32) -> Result<Vec<u8>, String> {
    let mut img = exact(surface, w, h, cairo::Format::Rgb24, Some((1.0, 1.0, 1.0)))?;
    let stride = img.stride() as usize;
    let (w, h) = (w as usize, h as usize);
    let data = img
        .data()
        .map_err(|e| format!("the frame could not be read: {e}"))?;
    let mut rgb = Vec::with_capacity(w * h * 3);
    for y in 0..h {
        let row = &data[y * stride..y * stride + w * 4];
        for p in row.as_chunks::<4>().0 {
            // CAIRO_FORMAT_RGB24 is a native-endian 32-bit 0x00RRGGBB.
            let v = u32::from_ne_bytes(*p);
            rgb.extend_from_slice(&[(v >> 16) as u8, (v >> 8) as u8, v as u8]);
        }
    }
    Ok(rgb)
}

/// Where a snapshot goes.
type Shot = Box<dyn FnOnce(Result<cairo::Surface, String>)>;

impl LinuxSession {
    fn snapshot(&self, then: Shot) {
        let view = self.webview.webview();
        view.snapshot(
            SnapshotRegion::Visible,
            SnapshotOptions::TRANSPARENT_BACKGROUND,
            None::<&gio::Cancellable>,
            move |res| {
                then(res.map_err(|e| format!("capture failed: {}", first_line(e.message()))))
            },
        );
    }
}

fn first_line(s: &str) -> String {
    s.lines().next().unwrap_or("").chars().take(200).collect()
}

impl Session for LinuxSession {
    fn evaluate(&self, script: &str, done: Done) {
        // The function form awaits a returned promise. The value is serialized in the page, so what comes back is one
        // string, never a JavaScript object graph.
        let body = format!("return JSON.stringify(await (\n{script}\n));");
        let view = self.webview.webview();
        view.call_async_javascript_function(
            &body,
            None,
            None,
            None,
            None::<&gio::Cancellable>,
            move |res| match res {
                Err(e) => done(Err(format!(
                    "evaluation failed: {}",
                    first_line(e.message())
                ))),
                Ok(v) => {
                    if v.is_undefined() || v.is_null() {
                        return done(Ok(Value::Null));
                    }
                    if !v.is_string() {
                        return done(Ok(Value::Null));
                    }
                    let text = ValueExt::to_str(&v);
                    done(
                        serde_json::from_str(text.as_str())
                            .map_err(|_| "the page answered with something unreadable".to_string()),
                    )
                }
            },
        );
    }

    fn capture(&self, done: Done) {
        let (w, h) = pixels(self.width, self.height, self.scale);
        self.snapshot(Box::new(move |shot| {
            done(shot.and_then(|s| png_sized(&s, w, h)).and_then(|png| {
                use base64::Engine;
                let (w, h) = proto::png_size(&png).ok_or("the capture was not a PNG")?;
                Ok(json!({"png": base64::engine::general_purpose::STANDARD.encode(&png), "width": w, "height": h}))
            }))
        }));
    }

    fn frame(&self, _quality: u8, done: FrameDone) {
        let (w, h) = pixels(self.width, self.height, self.scale);
        self.snapshot(Box::new(move |shot| {
            done(
                shot.and_then(|s| rgb_of(&s, w, h))
                    .map(|rgb| (w as u32, h as u32, rgb)),
            )
        }));
    }
}

fn respond(
    content: &Arc<Mutex<Content>>,
    request: Request<Vec<u8>>,
) -> Response<Cow<'static, [u8]>> {
    let url = request.uri().to_string();
    let decision = proto::route(&content.lock().unwrap(), &url);
    let build = |status: u16, headers: &[(&str, String)], body: Vec<u8>| {
        let mut b = Response::builder()
            .status(status)
            .header("X-Content-Type-Options", "nosniff");
        for (k, v) in headers {
            b = b.header(*k, v.as_str());
        }
        b.body(Cow::Owned(body))
            .unwrap_or_else(|_| Response::new(Cow::Borrowed(&[][..])))
    };
    match decision {
        Route::Document => {
            let c = content.lock().unwrap();
            build(
                200,
                &[
                    ("Content-Type", "text/html; charset=utf-8".into()),
                    ("Content-Security-Policy", c.csp.clone()),
                ],
                c.document.clone(),
            )
        }
        Route::Asset(a) => build(
            200,
            &[("Content-Type", a.content_type.clone())],
            a.body.to_vec(),
        ),
        Route::Quiet404 | Route::Pass => build(404, &[], vec![]),
        Route::Refuse(shown) => {
            content.lock().unwrap().refuse(shown);
            build(403, &[], vec![])
        }
    }
}

fn fire(loaded: &Loaded, r: Result<Value, String>) {
    let f = loaded.borrow_mut().take();
    if let Some(f) = f {
        f(r);
    }
}

/// The folder for this helper's content-filter store: a profile like Windows', deleted at exit and swept if killed.
///
/// The temp folder is shared by every user here, so the folder is always a new one, made by this process and open to
/// this user only. A folder that was already there is never used: another user could have made it, and could then swap
/// the compiled filter before WebKit reads it.
fn profile_dir() -> Result<PathBuf, String> {
    use std::os::unix::fs::DirBuilderExt;
    let mut last = None;
    for attempt in 0..8u32 {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "{}{}-{:x}",
            crate::app::profile_prefix(),
            std::process::id(),
            nanos ^ (u128::from(attempt) << 64)
        ));
        match std::fs::DirBuilder::new().mode(0o700).create(&dir) {
            Ok(()) => {
                crate::app::set_profile(dir.clone());
                return Ok(dir);
            }
            Err(e) => last = Some(e),
        }
    }
    Err(format!(
        "the profile folder could not be made: {}",
        last.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// Whether WebKit's sandbox (bubblewrap) can start here, checked once by running it the way WebKit does: a
/// non-setuid `bwrap` needs an unprivileged user namespace. Where it cannot start, WebKit would abort the whole helper
/// when the page's process launches, so the page is refused first with a message that says why.
fn sandbox_ready() -> Result<(), String> {
    static READY: std::sync::OnceLock<Result<(), String>> = std::sync::OnceLock::new();
    READY
        .get_or_init(|| {
            let out = system_program("bwrap", "EDITMAMEI_RENDER_BWRAP").and_then(|bwrap| {
                std::process::Command::new(bwrap)
                    .args(["--ro-bind", "/", "/", "--dev", "/dev", "true"])
                    .stdin(std::process::Stdio::null())
                    .output()
                    .map_err(|e| format!("bwrap could not be run: {e}"))
            });
            let why = match out {
                Ok(o) if o.status.success() => return Ok(()),
                Ok(o) => first_line(String::from_utf8_lossy(&o.stderr).trim()),
                Err(e) => e,
            };
            Err(format!(
                "WebKit's page sandbox cannot start on this system ({why}). On Ubuntu 24.04 or later it needs an AppArmor profile: `editmamei status` prints the commands that load one (Editmamei Desktop's package loads its own); in a container, run it in a VM or on the desktop instead"
            ))
        })
        .clone()
}

/// Turns off what reaches outside the request path or the page (WebRTC, media capture, DNS prefetch, GPU paths) and
/// points the network process at a proxy that answers nothing. True when the proxy took.
fn harden(view: &webkit2gtk::WebView) -> bool {
    if let Some(s) = WebViewExt::settings(view) {
        s.set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
        s.set_enable_webrtc(false);
        s.set_enable_media_stream(false);
        s.set_enable_mediasource(false);
        #[allow(deprecated)]
        s.set_enable_dns_prefetching(false);
        s.set_enable_page_cache(false);
        s.set_enable_developer_extras(false);
        s.set_javascript_can_open_windows_automatically(false);
        s.set_enable_write_console_messages_to_stdout(false);
        s.set_enable_back_forward_navigation_gestures(false);
    }
    let Some(data) = view.website_data_manager() else {
        return false;
    };
    let mut proxy = NetworkProxySettings::new(Some("http://127.0.0.1:9"), &[]);
    data.set_network_proxy_settings(NetworkProxyMode::Custom, Some(&mut proxy));
    true
}

pub fn open(
    o: &Open,
    content: Arc<Mutex<Content>>,
    _target: &EventLoopWindowTarget<String>,
    loaded: Loaded,
) -> Result<Box<dyn Session>, String> {
    let started = std::time::Instant::now();
    sandbox_ready()?;
    let origin = content.lock().unwrap().origin.clone();
    let (pw, ph) = pixels(o.width, o.height, o.scale);

    // An offscreen window is never on a display yet counts as shown; "visible" (debugging only) is a normal window.
    let window: gtk::Window = if o.window == "visible" {
        let w = gtk::Window::new(gtk::WindowType::Toplevel);
        w.set_resizable(false);
        w
    } else {
        gtk::OffscreenWindow::new().upcast()
    };
    window.set_default_size(pw, ph);
    window.set_size_request(pw, ph);
    let vbox = gtk::Box::new(gtk::Orientation::Vertical, 0);
    vbox.set_size_request(pw, ph);
    window.add(&vbox);

    let report = content.clone();
    let served = content.clone();
    let nav_origin = format!("{origin}/");
    let load_started = loaded.clone();
    let sealed = Rc::new(Cell::new(false));
    let sealed_at_load = sealed.clone();
    let built_ms = Rc::new(Cell::new(0u64));
    let built_at_load = built_ms.clone();
    let profile = Rc::new(RefCell::new(Value::Null));
    let profile_at_load = profile.clone();
    let webview = WebViewBuilder::new()
        .with_transparent(true)
        .with_incognito(true)
        .with_devtools(false)
        .with_initialization_script(proto::POLICY_REPORTER_JS)
        .with_initialization_script_for_main_only(proto::NO_RTC_JS, false)
        .with_ipc_handler(move |req| report.lock().unwrap().record_violation(req.body()))
        .with_custom_protocol(SCHEME.to_string(), move |_id, request| {
            respond(&served, request)
        })
        .with_navigation_handler(move |url| url == nav_origin)
        .with_new_window_req_handler(|_, _| wry::NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .with_on_page_load_handler(move |event, _url| {
            if matches!(event, PageLoadEvent::Finished) {
                fire(
                    &load_started,
                    Ok(json!({"buildMs": built_at_load.get(), "profile": profile_at_load.borrow().clone(), "sealed": sealed_at_load.get()})),
                );
            }
        })
        .build_gtk(&vbox)
        .map_err(|e| e.to_string())?;
    window.show_all();

    let view = webview.webview();
    let proxied = harden(&view);
    // Page zoom keeps the CSS viewport at the page's own size while the view holds width x scale pixels.
    view.set_zoom_level(o.scale);
    if !view.context().is_some_and(|c| c.is_sandbox_enabled()) {
        return Err("WebKit's page sandbox is not on, so the page was not opened".into());
    }
    let dead = loaded.clone();
    view.connect_web_process_terminated(move |_, reason| {
        fire(
            &dead,
            Err(format!(
                "the page's web process stopped ({reason:?}). If this runs inside a container, WebKit's sandbox may not be able to start there; run it in a VM or on the desktop"
            )),
        );
    });
    built_ms.set(started.elapsed().as_millis() as u64);

    // The content filter is compiled once per page into the profile folder, then the page loads: never before.
    let dir = profile_dir()?;
    *profile.borrow_mut() = json!(dir.to_string_lossy());
    let Some(manager) = view.user_content_manager() else {
        return Err("the page's content filter could not be set up".into());
    };
    let to_load = format!("{origin}/");
    let failed = loaded.clone();
    let must_seal = o.seal;
    let view_for_load = view.clone();
    filter_store::save_and_add(
        &dir.join("filters"),
        "emrender",
        FILTER,
        &manager,
        move |filtered| {
            sealed.set(proxied && filtered);
            if must_seal && !sealed.get() {
                return fire(
                    &failed,
                    Err("the page could not be sealed off the network on this system".into()),
                );
            }
            if !filtered {
                return fire(
                    &failed,
                    Err("the page's content filter could not be set up".into()),
                );
            }
            view_for_load.load_uri(&to_load);
        },
    );

    Ok(Box::new(LinuxSession {
        _window: window,
        webview: Rc::new(webview),
        width: o.width,
        height: o.height,
        scale: o.scale,
    }))
}

/// WebKit's content filter store, which the webkit2gtk crate does not wrap: these few calls go to the C API.
mod filter_store {
    use glib::translate::ToGlibPtr;
    use std::ffi::CString;
    use std::path::Path;
    use webkit2gtk::ffi;

    struct Pending {
        store: *mut ffi::WebKitUserContentFilterStore,
        manager: webkit2gtk::UserContentManager,
        // Kept alive until the store has compiled them.
        _identifier: CString,
        _source: glib::Bytes,
        done: Box<dyn FnOnce(bool)>,
    }

    unsafe extern "C" fn saved(
        _store: *mut glib::gobject_ffi::GObject,
        result: *mut gio::ffi::GAsyncResult,
        data: glib::ffi::gpointer,
    ) {
        // SAFETY: `data` is the `Pending` boxed in `save_and_add`, handed over once; `store` is still referenced by it.
        unsafe {
            let pending = Box::from_raw(data as *mut Pending);
            let mut error: *mut glib::ffi::GError = std::ptr::null_mut();
            let filter = ffi::webkit_user_content_filter_store_save_finish(
                pending.store,
                result,
                &mut error,
            );
            let added = !filter.is_null();
            if added {
                ffi::webkit_user_content_manager_add_filter(
                    pending.manager.to_glib_none().0,
                    filter,
                );
                ffi::webkit_user_content_filter_unref(filter);
            }
            if !error.is_null() {
                glib::ffi::g_error_free(error);
            }
            glib::gobject_ffi::g_object_unref(pending.store as *mut glib::gobject_ffi::GObject);
            (pending.done)(added);
        }
    }

    /// Compiles `source` into a filter stored under `dir`, adds it to `manager`, then calls `done` with whether it took.
    pub fn save_and_add(
        dir: &Path,
        identifier: &str,
        source: &'static str,
        manager: &webkit2gtk::UserContentManager,
        done: impl FnOnce(bool) + 'static,
    ) {
        let (Ok(path), Ok(id)) = (
            CString::new(dir.to_string_lossy().as_bytes()),
            CString::new(identifier),
        ) else {
            return done(false);
        };
        // SAFETY: plain C calls with valid, NUL-terminated strings; ownership of `Pending` passes to `saved`.
        unsafe {
            let store = ffi::webkit_user_content_filter_store_new(path.as_ptr());
            if store.is_null() {
                return done(false);
            }
            let source = glib::Bytes::from_static(source.as_bytes());
            let bytes: *mut glib::ffi::GBytes = source.to_glib_none().0;
            let id_ptr = id.as_ptr();
            let pending = Box::new(Pending {
                store,
                manager: manager.clone(),
                _identifier: id,
                _source: source,
                done: Box::new(done),
            });
            ffi::webkit_user_content_filter_store_save(
                store,
                id_ptr,
                bytes,
                std::ptr::null_mut(),
                Some(saved),
                Box::into_raw(pending) as glib::ffi::gpointer,
            );
        }
    }
}

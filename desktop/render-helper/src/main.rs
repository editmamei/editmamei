//! editmamei-render: renders one HTML page with the operating system's own webview (WebView2 on Windows, WKWebView on
//! macOS, WebKitGTK on Linux) and answers JSON lines on stdin/stdout. It holds no application logic: the caller sends the page, the assets it
//! may load and the scripts to run, and asks for measurements and a PNG. The protocol is in README.md.
//!
//! One process renders one page. The page is served from memory on a custom origin; every other request is refused and
//! recorded. A command that takes longer than its time limit is answered with an error and the process exits. The process
//! also exits when stdin closes (the caller is gone).

mod audio;
#[cfg(target_os = "linux")]
mod audio_linux;
#[cfg(windows)]
mod audio_win;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod join;
#[cfg(target_os = "macos")]
mod join_mac;
mod proto;
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod record;

#[cfg(target_os = "linux")]
mod encode_linux;
#[cfg(target_os = "macos")]
mod encode_mac;
#[cfg(windows)]
mod encode_win;
#[cfg(target_os = "linux")]
mod join_linux;
#[cfg(windows)]
mod join_win;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod win;

#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use mac as platform;
#[cfg(windows)]
use win as platform;

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn main() {
    eprintln!("editmamei-render: this platform has no system webview backend");
    std::process::exit(2);
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
use app::main;

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod app {
    use super::platform;
    use super::proto::{self, Content};
    use serde_json::{json, Value};
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::io::{BufReader, Write};
    use std::path::PathBuf;
    use std::rc::Rc;
    use std::sync::{Arc, Mutex, OnceLock};
    use std::time::{Duration, Instant};
    use tao::event::{Event, StartCause};
    use tao::event_loop::{ControlFlow, EventLoopBuilder};

    /// Where a command's answer goes: called once, on the main thread.
    pub type Done = Box<dyn FnOnce(Result<Value, String>)>;
    /// Where one recorded frame goes: (width, height, RGB bytes, top row first). Called once, on the main thread.
    pub type FrameDone = Box<dyn FnOnce(Result<(u32, u32, Vec<u8>), String>)>;
    /// The answer to `open`, shared so a failure to start can still be reported.
    pub type Loaded = Rc<RefCell<Option<Done>>>;

    /// One open page.
    pub trait Session {
        /// Runs `script` (an expression, which may be a promise) in the page and answers its JSON value.
        fn evaluate(&self, script: &str, done: Done);
        /// Answers `{"png": base64, "width": n, "height": n}` for the page on a transparent background.
        fn capture(&self, done: Done);
        /// A DevTools call (Windows only).
        fn cdp(&self, _method: &str, _params: &str, done: Done) {
            done(Err("cdp is not available on this platform".into()));
        }
        /// One opaque frame for `record`. By default a DevTools screenshot (JPEG at `quality`), decoded.
        fn frame(&self, quality: u8, done: FrameDone) {
            let params =
                json!({"format": "jpeg", "quality": quality, "captureBeyondViewport": false})
                    .to_string();
            self.cdp(
                "Page.captureScreenshot",
                &params,
                Box::new(move |res| done(res.and_then(|shot| crate::record::jpeg_frame(&shot)))),
            );
        }
    }

    static PENDING: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    static PROFILE: Mutex<Option<PathBuf>> = Mutex::new(None);
    static OUT: Mutex<()> = Mutex::new(());

    fn pending() -> &'static Mutex<HashMap<String, Instant>> {
        PENDING.get_or_init(|| Mutex::new(HashMap::new()))
    }

    /// The profile folder this process made: deleted at exit, and swept up later if the process is killed.
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    pub fn set_profile(dir: PathBuf) {
        *PROFILE.lock().unwrap() = Some(dir);
    }

    pub fn profile_prefix() -> &'static str {
        "editmamei-render-"
    }

    fn cleanup_profile() {
        // Every way out of the process passes here: a recording that did not finish leaves no file.
        super::record::discard_partial();
        #[cfg(target_os = "linux")]
        super::linux::cleanup_display();
        let Some(dir) = PROFILE.lock().unwrap().take() else {
            return;
        };
        // The browser's own processes hold the folder for a moment after the window closes.
        for _ in 0..25 {
            if std::fs::remove_dir_all(&dir).is_ok() || !dir.exists() {
                return;
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    /// Folders left by a helper that was killed: older than an hour, and on Linux only when the process named in the folder
    /// is gone, so a running helper's folder is never touched.
    fn sweep_stale_profiles() {
        let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else {
            return;
        };
        for e in entries.flatten() {
            if !e
                .file_name()
                .to_string_lossy()
                .starts_with(profile_prefix())
            {
                continue;
            }
            // The temp folder is shared on Linux: only this user's folders are this helper's to remove.
            #[cfg(target_os = "linux")]
            {
                use std::os::unix::fs::MetadataExt;
                // SAFETY: getuid has no preconditions and cannot fail.
                let me = unsafe { libc::getuid() };
                if !e.metadata().is_ok_and(|m| m.uid() == me) {
                    continue;
                }
                let name = e.file_name().to_string_lossy().into_owned();
                let pid = name[profile_prefix().len()..]
                    .split('-')
                    .next()
                    .unwrap_or("");
                if !pid.is_empty()
                    && pid.bytes().all(|b| b.is_ascii_digit())
                    && std::path::Path::new("/proc").join(pid).exists()
                {
                    continue;
                }
            }
            let old = e
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > Duration::from_secs(3600));
            if old {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }

    fn send(v: &Value) {
        let _guard = OUT.lock().unwrap_or_else(|p| p.into_inner());
        let out = std::io::stdout();
        let mut o = out.lock();
        let _ = writeln!(o, "{v}");
        let _ = o.flush();
    }

    /// An answer for a command that was never started (a bad request).
    fn reject(id: &Value, error: impl ToString) {
        send(&json!({"id": id, "ok": false, "error": error.to_string()}));
    }

    /// Starts the clock on a command.
    fn arm(id: &Value, ms: u64) {
        pending()
            .lock()
            .unwrap()
            .insert(id.to_string(), Instant::now() + Duration::from_millis(ms));
    }

    /// Answers an armed command, unless its time already ran out (then the caller was told).
    fn finish(id: &Value, result: Result<Value, String>) {
        if pending().lock().unwrap().remove(&id.to_string()).is_none() {
            return;
        }
        match result {
            Ok(r) => send(&json!({"id": id, "ok": true, "result": r})),
            Err(e) => send(&json!({"id": id, "ok": false, "error": e})),
        }
    }

    /// The hard time limit: a command still unanswered at its deadline gets a timeout error, and the process exits (a page
    /// that will not answer cannot be trusted with another command).
    fn spawn_watchdog() {
        std::thread::spawn(|| loop {
            std::thread::sleep(Duration::from_millis(50));
            let late: Vec<String> = {
                let mut p = pending().lock().unwrap();
                let now = Instant::now();
                let keys: Vec<String> = p
                    .iter()
                    .filter(|(_, d)| **d <= now)
                    .map(|(k, _)| k.clone())
                    .collect();
                for k in &keys {
                    p.remove(k);
                }
                keys
            };
            if late.is_empty() {
                continue;
            }
            for key in late {
                let id: Value = serde_json::from_str(&key).unwrap_or(Value::Null);
                send(
                    &json!({"id": id, "ok": false, "error": "timeout: the command took longer than its time limit; the helper is exiting"}),
                );
            }
            cleanup_profile();
            std::process::exit(3);
        });
    }

    /// Reads stdin on its own thread and hands each line to the event loop. At end of input (the caller closed the pipe or
    /// died) it asks the loop to quit, and exits itself if the loop does not.
    fn spawn_stdin_reader(proxy: tao::event_loop::EventLoopProxy<String>) {
        std::thread::spawn(move || {
            let mut input = BufReader::with_capacity(1 << 20, std::io::stdin());
            loop {
                match proto::read_bounded_line(&mut input, proto::MAX_LINE) {
                    Ok(Some(Ok(line))) => {
                        if !line.trim().is_empty() && proxy.send_event(line).is_err() {
                            return;
                        }
                    }
                    Ok(Some(Err(()))) => reject(&Value::Null, "the request line is too long"),
                    Ok(None) | Err(_) => break,
                }
            }
            let _ = proxy.send_event("{\"op\":\"quit\"}".to_string());
            std::thread::sleep(Duration::from_secs(5));
            cleanup_profile();
            std::process::exit(0);
        });
    }

    fn from_page(c: &Content, v: Value) -> Value {
        if c.origin == c.logical_origin {
            return v;
        }
        serde_json::from_str(&proto::swap_origin(
            &v.to_string(),
            &c.origin,
            &c.logical_origin,
        ))
        .unwrap_or(v)
    }

    pub fn main() {
        #[cfg(target_os = "linux")]
        super::linux::ensure_display();
        sweep_stale_profiles();
        let mut event_loop = EventLoopBuilder::<String>::with_user_event().build();
        platform::configure(&mut event_loop);
        spawn_watchdog();
        spawn_stdin_reader(event_loop.create_proxy());

        let mut session: Option<Rc<dyn Session>> = None;
        let mut content: Option<Arc<Mutex<Content>>> = None;
        event_loop.run(move |event, target, flow| {
            *flow = ControlFlow::Wait;
            let line = match event {
                Event::UserEvent(line) => line,
                Event::NewEvents(StartCause::Init) => return,
                _ => return,
            };
            let req: Value = match serde_json::from_str(&line) {
                Ok(v) => v,
                Err(e) => return reject(&Value::Null, format!("bad json: {e}")),
            };
            let id = req["id"].clone();
            let op = req["op"].as_str().unwrap_or("").to_string();
            let limit = proto::timeout_ms(&req);
            match op.as_str() {
                "open" => {
                    if session.is_some() {
                        return reject(&id, "already open (one page per helper process)");
                    }
                    let o = match proto::parse_open(&req) {
                        Ok(o) => o,
                        Err(e) => return reject(&id, e),
                    };
                    arm(&id, limit);
                    let started = Instant::now();
                    let origin = platform::page_origin(&o.logical_origin);
                    let c = Arc::new(Mutex::new(Content {
                        document: platform::prepare_document(&proto::swap_origin(&o.document, &o.logical_origin, &origin), &proto::swap_origin(&o.csp, &o.logical_origin, &origin)).into_bytes(),
                        csp: proto::swap_origin(&o.csp, &o.logical_origin, &origin),
                        origin,
                        logical_origin: o.logical_origin.clone(),
                        assets: o.assets.clone(),
                        refused: vec![],
                        violations: vec![],
                    }));
                    let id_done = id.clone();
                    let loaded: Loaded = Rc::new(RefCell::new(Some(Box::new(move |r| {
                        finish(
                            &id_done,
                            r.map(|mut v| {
                                v["loaded"] = json!(true);
                                v["backend"] = json!(platform::BACKEND);
                                v["totalMs"] = json!(started.elapsed().as_millis() as u64);
                                v
                            }),
                        )
                    }))));
                    match platform::open(&o, c.clone(), target, loaded.clone()) {
                        Ok(s) => {
                            session = Some(Rc::from(s));
                            content = Some(c);
                        }
                        Err(e) => {
                            let f = loaded.borrow_mut().take();
                            if let Some(f) = f {
                                f(Err(e));
                            }
                        }
                    }
                }
                "evaluate" => {
                    let (Some(s), Some(c)) = (&session, &content) else { return reject(&id, "not open") };
                    let Some(script) = req["script"].as_str() else { return reject(&id, "script is missing") };
                    if script.len() > proto::MAX_DOCUMENT {
                        return reject(&id, "the script is too large");
                    }
                    arm(&id, limit);
                    let script = {
                        let c = c.lock().unwrap();
                        proto::swap_origin(script, &c.logical_origin, &c.origin)
                    };
                    let c2 = c.clone();
                    s.evaluate(&script, Box::new(move |r| finish(&id, r.map(|v| json!({"value": from_page(&c2.lock().unwrap(), v)})))));
                }
                "capture" => {
                    let Some(s) = &session else { return reject(&id, "not open") };
                    arm(&id, limit);
                    s.capture(Box::new(move |r| finish(&id, r)));
                }
                "cdp" => {
                    let Some(s) = &session else { return reject(&id, "not open") };
                    let Some(method) = req["method"].as_str() else { return reject(&id, "method is missing") };
                    let params = if req["params"].is_null() { "{}".to_string() } else { req["params"].to_string() };
                    arm(&id, limit);
                    s.cdp(method, &params, Box::new(move |r| finish(&id, r)));
                }
                "record" => {
                    let (Some(s), Some(c)) = (&session, &content) else { return reject(&id, "not open") };
                    let mut r = match super::record::parse(&req) {
                        Ok(r) => r,
                        Err(e) => return reject(&id, e),
                    };
                    r.seek = {
                        let c = c.lock().unwrap();
                        proto::swap_origin(&r.seek, &c.logical_origin, &c.origin)
                    };
                    arm(&id, super::record::timeout_ms(&req));
                    super::record::run(s.clone(), r, Box::new(move |res| finish(&id, res)));
                }
                "join" => {
                    let j = match super::join::parse(&req) {
                        Ok(j) => j,
                        Err(e) => return reject(&id, e),
                    };
                    arm(&id, super::record::timeout_ms(&req));
                    super::join::run(j, Box::new(move |res| finish(&id, res)));
                }
                "decode" => {
                    let d = match super::audio::parse_decode(&req) {
                        Ok(d) => d,
                        Err(e) => return reject(&id, e),
                    };
                    arm(&id, super::record::timeout_ms(&req));
                    super::join::run_decode(d, Box::new(move |res| finish(&id, res)));
                }
                "sealed" => {
                    // Asked before a page that runs scripts is sent: can this system keep it off the network?
                    send(&json!({"id": id, "ok": true, "result": {"sealed": platform::can_seal()}}));
                }
                "blocked" => {
                    let Some(c) = &content else { return reject(&id, "not open") };
                    let c = c.lock().unwrap();
                    let violations: Vec<Value> = c.violations.iter().map(|v| json!({"directive": v.directive, "url": v.url})).collect();
                    send(&json!({"id": id, "ok": true, "result": {"refused": c.refused, "violations": violations}}));
                }
                "close" | "quit" => {
                    arm(&id, 15_000);
                    drop(session.take());
                    cleanup_profile();
                    if op == "close" {
                        finish(&id, Ok(json!({})));
                    }
                    *flow = ControlFlow::Exit;
                }
                other => reject(&id, format!("unknown op {other}")),
            }
        });
    }
}

//! Windows backend: WebView2 through wry. Requests are intercepted for the whole page (`WebResourceRequested` on "*"):
//! the document and the assets come from memory, everything else is refused with a 403 and recorded. The browser also
//! starts with every host name sent nowhere and a proxy that answers nothing, so a request the interception missed still
//! goes nowhere. DevTools calls do the evaluation and the capture.

use crate::app::{self, Done, Loaded, Session};

/// Every page is sealed here: the browser starts with every host name sent nowhere and a proxy that answers nothing.
pub fn can_seal() -> bool {
    true
}
use crate::proto::{self, Content, Open, Route};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event_loop::{EventLoop, EventLoopWindowTarget};
use tao::platform::windows::WindowBuilderExtWindows;
use tao::window::{Window, WindowBuilder};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler, NavigationCompletedEventHandler,
    WebResourceRequestedEventHandler,
};
use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::UI::Shell::SHCreateMemStream;
use wry::{
    NewWindowResponse, WebContext, WebView, WebViewBuilder, WebViewBuilderExtWindows,
    WebViewExtWindows,
};

pub const BACKEND: &str = "webview2";

pub fn configure(_event_loop: &mut EventLoop<String>) {}

/// The document as the page gets it.
pub fn prepare_document(document: &str, _csp: &str) -> String {
    document.to_string()
}

/// The page runs at the origin the client wrote.
pub fn page_origin(logical: &str) -> String {
    logical.to_string()
}

struct WinSession {
    _window: Window,
    webview: WebView,
}

/// One DevTools call; `done` gets the result JSON text (or an error text).
fn cdp(
    view: &ICoreWebView2,
    method: &str,
    params: &str,
    done: Box<dyn FnOnce(Result<String, String>)>,
) {
    let m = HSTRING::from(method);
    let p = HSTRING::from(params);
    let done = Rc::new(RefCell::new(Some(done)));
    let in_handler = done.clone();
    let handler =
        CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, result| {
            let finish = in_handler.borrow_mut().take();
            if let Some(f) = finish {
                match hr {
                    Ok(()) => f(Ok(result)),
                    Err(e) => f(Err(e.to_string())),
                }
            }
            Ok(())
        }));
    if let Err(e) =
        unsafe { view.CallDevToolsProtocolMethod(PCWSTR(m.as_ptr()), PCWSTR(p.as_ptr()), &handler) }
    {
        let finish = done.borrow_mut().take();
        if let Some(f) = finish {
            f(Err(e.to_string()));
        }
    }
}

fn first_line(s: &str) -> String {
    s.lines().next().unwrap_or("").chars().take(200).collect()
}

/// The JSON value out of a `Runtime.evaluate` answer.
fn evaluation(text: &str) -> Result<Value, String> {
    let v: Value = serde_json::from_str(text)
        .map_err(|_| "the page answered with something unreadable".to_string())?;
    if let Some(ex) = v.get("exceptionDetails") {
        let what = ex["exception"]["description"]
            .as_str()
            .or_else(|| ex["text"].as_str())
            .unwrap_or("the script failed");
        return Err(format!("evaluation failed: {}", first_line(what)));
    }
    Ok(v["result"].get("value").cloned().unwrap_or(Value::Null))
}

impl Session for WinSession {
    fn evaluate(&self, script: &str, done: Done) {
        let params =
            json!({"expression": script, "awaitPromise": true, "returnByValue": true}).to_string();
        cdp(
            &self.webview.webview(),
            "Runtime.evaluate",
            &params,
            Box::new(move |r| done(r.and_then(|t| evaluation(&t)))),
        );
    }

    fn capture(&self, done: Done) {
        // What puppeteer's omitBackground does: a transparent default background for the capture, then put back.
        let view = self.webview.webview();
        let v2 = view.clone();
        let v3 = view.clone();
        cdp(
            &view,
            "Emulation.setDefaultBackgroundColorOverride",
            &json!({"color": {"r": 0, "g": 0, "b": 0, "a": 0}}).to_string(),
            Box::new(move |_| {
                cdp(
                    &v2,
                    "Page.captureScreenshot",
                    &json!({"format": "png", "captureBeyondViewport": false}).to_string(),
                    Box::new(move |shot| {
                        cdp(
                            &v3,
                            "Emulation.setDefaultBackgroundColorOverride",
                            "{}",
                            Box::new(move |_| {
                                done(shot.and_then(|t| {
                                    let v: Value = serde_json::from_str(&t)
                                        .map_err(|_| "the capture was unreadable".to_string())?;
                                    let data = v["data"]
                                        .as_str()
                                        .ok_or("the capture had no image")?
                                        .to_string();
                                    let (w, h) = proto::png_size(&base64_head(&data))
                                        .ok_or("the capture was not a PNG")?;
                                    Ok(json!({"png": data, "width": w, "height": h}))
                                }));
                            }),
                        )
                    }),
                )
            }),
        );
    }

    fn cdp(&self, method: &str, params: &str, done: Done) {
        cdp(
            &self.webview.webview(),
            method,
            params,
            Box::new(move |r| {
                done(r.and_then(|t| {
                    serde_json::from_str(&t).map_err(|_| "unreadable answer".to_string())
                }))
            }),
        );
    }
}

/// The first bytes of a base64 text, decoded (enough for a PNG header).
fn base64_head(data: &str) -> Vec<u8> {
    use base64::Engine;
    let head = &data[..data.len().min(64)];
    let head = &head[..head.len() / 4 * 4];
    base64::engine::general_purpose::STANDARD
        .decode(head)
        .unwrap_or_default()
}

fn fire(loaded: &Loaded, r: Result<Value, String>) {
    let f = loaded.borrow_mut().take();
    if let Some(f) = f {
        f(r);
    }
}

pub fn open(
    o: &Open,
    content: Arc<Mutex<Content>>,
    target: &EventLoopWindowTarget<String>,
    loaded: Loaded,
) -> Result<Box<dyn Session>, String> {
    let started = std::time::Instant::now();
    let origin = content.lock().unwrap().origin.clone();

    let mut wb = WindowBuilder::new()
        .with_decorations(false)
        .with_inner_size(LogicalSize::new(o.width, o.height))
        .with_visible(o.window == "visible" || o.window == "offscreen")
        .with_focused(false)
        .with_skip_taskbar(true)
        .with_resizable(false);
    if o.window == "offscreen" {
        wb = wb.with_position(PhysicalPosition::new(-32000, -32000));
    }
    let window = wb.build(target).map_err(|e| e.to_string())?;

    // Its own profile folder, deleted at exit.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let user_data: PathBuf = std::env::temp_dir().join(format!(
        "{}{}-{}",
        app::profile_prefix(),
        std::process::id(),
        nanos
    ));
    std::fs::create_dir_all(&user_data).map_err(|e| e.to_string())?;
    app::set_profile(user_data.clone());
    let profile_text = user_data.display().to_string();
    let mut ctx = WebContext::new(Some(user_data));
    // No network, no background work, sRGB, and a scale of 1 whatever the display's own scaling is (the viewport override
    // below sets the capture's scale).
    let args = [
        "--host-resolver-rules=\"MAP * ~NOTFOUND\"",
        "--proxy-server=http://127.0.0.1:9",
        "--proxy-bypass-list=<-loopback>",
        // WebRTC's UDP goes around a proxy; this sends it through the dead one too.
        "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--disable-domain-reliability",
        "--no-first-run",
        "--mute-audio",
        "--disable-gpu",
        "--force-device-scale-factor=1",
        "--force-color-profile=srgb",
        "--font-render-hinting=none",
        "--hide-scrollbars",
        "--js-flags=--jitless",
    ]
    .join(" ");
    let report = content.clone();
    let nav_origin = format!("{origin}/");
    let webview = WebViewBuilder::new_with_web_context(&mut ctx)
        .with_additional_browser_args(args)
        .with_visible(true)
        .with_transparent(true)
        .with_devtools(false)
        .with_initialization_script(proto::POLICY_REPORTER_JS)
        // WebRTC sends to an address it is given, outside the request interception, the host rules and the proxy: the
        // page has none, in any frame.
        .with_initialization_script_for_main_only(proto::NO_RTC_JS, false)
        .with_ipc_handler(move |req| report.lock().unwrap().record_violation(req.body()))
        .with_navigation_handler(move |url| url == nav_origin)
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_download_started_handler(|_, _| false)
        .build(&window)
        .map_err(|e| e.to_string())?;

    let view = webview.webview();
    let env = webview.environment();
    let c2 = content.clone();
    unsafe {
        let filter = HSTRING::from("*");
        view.AddWebResourceRequestedFilter(
            PCWSTR(filter.as_ptr()),
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        )
        .map_err(|e| e.to_string())?;
        let mut token = 0i64;
        view.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let request = args.Request()?;
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                let url = take_pwstr(uri);
                let decision = proto::route(&c2.lock().unwrap(), &url);
                let respond = |status: i32, reason: &str, headers: String, body: Option<&[u8]>| -> windows::core::Result<()> {
                    let stream = match body {
                        Some(b) if !b.is_empty() => SHCreateMemStream(Some(b)),
                        _ => None,
                    };
                    let r = env.CreateWebResourceResponse(stream.as_ref(), status, &HSTRING::from(reason), &HSTRING::from(headers))?;
                    args.SetResponse(&r)
                };
                match decision {
                    Route::Document => {
                        let c = c2.lock().unwrap();
                        respond(200, "OK", format!("Content-Type: text/html; charset=utf-8\r\nContent-Security-Policy: {}\r\nX-Content-Type-Options: nosniff\r\n", c.csp), Some(&c.document))?;
                    }
                    Route::Asset(a) => respond(200, "OK", format!("Content-Type: {}\r\nX-Content-Type-Options: nosniff\r\n", a.content_type), Some(&a.body))?,
                    Route::Quiet404 => respond(404, "Not Found", String::new(), None)?,
                    Route::Pass => {}
                    Route::Refuse(shown) => {
                        c2.lock().unwrap().refuse(shown);
                        respond(403, "Forbidden", String::new(), None)?;
                    }
                }
                Ok(())
            })),
            &mut token,
        )
        .map_err(|e| e.to_string())?;

        let nd = loaded.clone();
        let mut token3 = 0i64;
        let built_ms = started.elapsed().as_millis() as u64;
        view.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                let success = match args {
                    Some(a) => {
                        let mut s = windows::core::BOOL(0);
                        a.IsSuccess(&mut s)?;
                        s.as_bool()
                    }
                    None => false,
                };
                fire(
                    &nd,
                    if success {
                        Ok(json!({"buildMs": built_ms, "profile": profile_text, "sealed": true}))
                    } else {
                        Err("the page did not load".to_string())
                    },
                );
                Ok(())
            })),
            &mut token3,
        )
        .map_err(|e| e.to_string())?;
    }

    // The viewport (size and scale, like puppeteer's setViewport), then the page; the answer waits for "load".
    let v2 = view.clone();
    let metrics = json!({"width": o.width, "height": o.height, "deviceScaleFactor": o.scale, "mobile": false}).to_string();
    let start = format!("{origin}/");
    cdp(
        &view,
        "Emulation.setDeviceMetricsOverride",
        &metrics,
        Box::new(move |_| unsafe {
            let u = HSTRING::from(start);
            let _ = v2.Navigate(PCWSTR(u.as_ptr()));
        }),
    );
    // The controller must be shown for a hidden or off-screen window to paint at all; the window itself stays hidden.
    unsafe {
        let _ = webview.controller().SetIsVisible(true);
    }
    Ok(Box::new(WinSession {
        _window: window,
        webview,
    }))
}

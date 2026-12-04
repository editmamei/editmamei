//! macOS backend: WKWebView through wry. The page is served by a custom URL scheme (WKWebView cannot take over http or
//! https), so the page lives at `emrender://localhost` and the helper swaps that origin for the one the client wrote, in
//! the document, the policy and the scripts it is sent, and back in the values it returns.
//!
//! What keeps the page off the network: the policy (as a response header and again as a `<meta>` in the document), a
//! navigation handler that allows only the page itself, no new windows, no downloads, and a handler that answers only
//! the document and the assets it was given. There is no request interception for http(s) on this platform, so the policy
//! is the network guard; the Windows backend also refuses at the request level.
//!
//! The window is never shown. By default it is created off screen (WKWebView paints only inside a window) and the
//! application never appears in the Dock or takes focus.

use crate::app::{Done, Loaded, Session};
use crate::proto::{self, Content, Open, Route};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_foundation::{NSData, NSDictionary, NSError, NSNumber, NSString};
use objc2_web_kit::{WKContentWorld, WKSnapshotConfiguration};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event_loop::{EventLoop, EventLoopWindowTarget};
use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
use tao::window::{Window, WindowBuilder};
use wry::http::{Request, Response};
use wry::{PageLoadEvent, WebView, WebViewBuilder, WebViewExtMacOS};

pub const BACKEND: &str = "wkwebview";

const SCHEME: &str = "emrender";

/// No Dock icon, no menu bar, no focus stolen: this process only renders.
pub fn configure(event_loop: &mut EventLoop<String>) {
    event_loop.set_activation_policy(ActivationPolicy::Accessory);
}

pub fn page_origin(_logical: &str) -> String {
    format!("{SCHEME}://localhost")
}

/// The policy is also written into the document, in case the response header is not applied to a custom scheme.
pub fn prepare_document(document: &str, csp: &str) -> String {
    proto::inject_meta_csp(document, csp)
}

struct MacSession {
    _window: Window,
    webview: Rc<WebView>,
    width: f64,
    scale: f64,
}

fn error_text(err: *mut NSError) -> String {
    if err.is_null() {
        return "unknown error".into();
    }
    // SAFETY: WebKit passes a live NSError for the duration of the handler.
    let e: &NSError = unsafe { &*err };
    let text = e.localizedDescription().to_string();
    text.lines()
        .next()
        .unwrap_or("")
        .chars()
        .take(200)
        .collect()
}

/// A completion handler that can be called more than once by the framework without running `done` twice.
fn once(done: Done) -> Rc<RefCell<Option<Done>>> {
    Rc::new(RefCell::new(Some(done)))
}

fn take(slot: &Rc<RefCell<Option<Done>>>) -> Option<Done> {
    slot.borrow_mut().take()
}

fn png_of(image: &NSImage) -> Result<Vec<u8>, String> {
    // SAFETY: plain AppKit calls on live objects; each may answer nil, which is an error here.
    unsafe {
        let tiff: Retained<NSData> = image
            .TIFFRepresentation()
            .ok_or("the snapshot could not be read")?;
        let rep =
            NSBitmapImageRep::imageRepWithData(&tiff).ok_or("the snapshot could not be decoded")?;
        let png = rep
            .representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
            .ok_or("the snapshot could not be encoded")?;
        Ok(png.to_vec())
    }
}

impl Session for MacSession {
    fn evaluate(&self, script: &str, done: Done) {
        let Some(mtm) = MainThreadMarker::new() else {
            return done(Err("not on the main thread".into()));
        };
        let slot = once(done);
        let slot2 = slot.clone();
        // callAsyncJavaScript awaits a returned promise (evaluateJavaScript does not). The value is serialized in the page,
        // so what comes back is one string and never an Objective-C object graph.
        let body = NSString::from_str(&format!("return JSON.stringify(await (\n{script}\n));"));
        let handler = RcBlock::new(move |value: *mut AnyObject, err: *mut NSError| {
            let Some(done) = take(&slot2) else { return };
            if !err.is_null() {
                return done(Err(format!("evaluation failed: {}", error_text(err))));
            }
            if value.is_null() {
                return done(Ok(Value::Null));
            }
            // SAFETY: a non-null result is a live object for the duration of the handler.
            let object: &AnyObject = unsafe { &*value };
            match object.downcast_ref::<NSString>() {
                Some(text) => done(
                    serde_json::from_str(&text.to_string())
                        .map_err(|_| "the page answered with something unreadable".to_string()),
                ),
                None => done(Ok(Value::Null)),
            }
        });
        let view = self.webview.webview();
        // SAFETY: arguments are valid for the call; the block is retained by WebKit until it runs.
        unsafe {
            view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                &body,
                None,
                None,
                &WKContentWorld::pageWorld(mtm),
                Some(&handler),
            );
        }
    }

    fn capture(&self, done: Done) {
        let Some(mtm) = MainThreadMarker::new() else {
            return done(Err("not on the main thread".into()));
        };
        let slot = once(done);
        let slot2 = slot.clone();
        let view = self.webview.webview();
        // The snapshot has `backing` pixels to the point; ask for exactly width x scale pixels.
        let backing = self.webview.ns_window().backingScaleFactor().max(1.0);
        // SAFETY: configuration objects are created and used on the main thread.
        let config = unsafe { WKSnapshotConfiguration::new(mtm) };
        unsafe {
            config.setSnapshotWidth(Some(&NSNumber::new_f64(self.width * self.scale / backing)));
            config.setAfterScreenUpdates(true);
        }
        let handler = RcBlock::new(move |image: *mut NSImage, err: *mut NSError| {
            let Some(done) = take(&slot2) else { return };
            if image.is_null() {
                return done(Err(format!("capture failed: {}", error_text(err))));
            }
            // SAFETY: a non-null image is live for the duration of the handler.
            let image: &NSImage = unsafe { &*image };
            done(png_of(image).and_then(|png| {
                use base64::Engine;
                let (w, h) = proto::png_size(&png).ok_or("the capture was not a PNG")?;
                Ok(json!({"png": base64::engine::general_purpose::STANDARD.encode(&png), "width": w, "height": h}))
            }));
        });
        // SAFETY: as above.
        unsafe {
            view.takeSnapshotWithConfiguration_completionHandler(Some(&config), &handler);
        }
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
        .with_focused(false)
        .with_resizable(false);
    // WKWebView paints only inside a window: "hidden" never shows one (and may not paint on every macOS release), while the
    // default and "offscreen" show it where no display is.
    wb = match o.window.as_str() {
        "hidden" => wb.with_visible(false),
        "visible" => wb.with_visible(true),
        _ => wb
            .with_visible(true)
            .with_position(PhysicalPosition::new(-32000, -32000)),
    };
    let window = wb.build(target).map_err(|e| e.to_string())?;

    let report = content.clone();
    let served = content.clone();
    let nav_origin = format!("{origin}/");
    let load_started = loaded.clone();
    let built_ms = started.elapsed().as_millis() as u64;
    let webview = WebViewBuilder::new()
        .with_transparent(true)
        .with_incognito(true)
        .with_devtools(false)
        .with_initialization_script(proto::POLICY_REPORTER_JS)
        // WebRTC sends to an address it is given, outside the page's policy: the page has none, in any frame.
        .with_initialization_script_for_main_only(proto::NO_RTC_JS, false)
        .with_ipc_handler(move |req| report.lock().unwrap().record_violation(req.body()))
        .with_custom_protocol(SCHEME.to_string(), move |_id, request| {
            respond(&served, request)
        })
        .with_navigation_handler(move |url| url == nav_origin)
        // No popup handler on purpose: with one, wry reads the window's screen before asking it, and this
        // off-screen window has none, so window.open crashed the helper. Without one, WebKit opens nothing.
        .with_download_started_handler(|_, _| false)
        .with_on_page_load_handler(move |event, _url| {
            if matches!(event, PageLoadEvent::Finished) {
                fire(
                    &load_started,
                    Ok(json!({"buildMs": built_ms, "profile": Value::Null})),
                );
            }
        })
        .with_url(format!("{origin}/"))
        .build(&window)
        .map_err(|e| e.to_string())?;

    Ok(Box::new(MacSession {
        _window: window,
        webview: Rc::new(webview),
        width: o.width,
        scale: o.scale,
    }))
}

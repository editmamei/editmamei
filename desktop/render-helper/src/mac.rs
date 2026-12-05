//! macOS backend: WKWebView through wry. The page is served by a custom URL scheme (WKWebView cannot take over http or
//! https), so the page lives at `emrender://localhost` and the helper swaps that origin for the one the client wrote, in
//! the document, the policy and the scripts it is sent, and back in the values it returns.
//!
//! What keeps the page off the network: the policy (as a response header and again as a `<meta>` in the document), a
//! navigation handler that allows only the page itself, no new windows, no downloads, and a handler that answers only
//! the document and the assets it was given. There is no request interception for http(s) on this platform, so below the
//! policy the page is also sealed (`seal`): every request goes to a proxy that answers nothing (macOS 14 and later), a
//! content rule list blocks every load but the page's own (loopback included, which macOS never sends through a proxy),
//! DNS prefetch and preconnect are off, and WebRTC (which resolves host names outside the request path) is turned off
//! and removed from every frame. `open` answers `sealed: true` only when the proxy and the rule list took; a caller that
//! runs untrusted scripts must require it.
//!
//! The window is never shown. By default it is created off screen (WKWebView paints only inside a window) and the
//! application never appears in the Dock or takes focus.

use crate::app::{Done, FrameDone, Loaded, Session};
use crate::proto::{self, Content, Open, Route};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol};
use objc2::{msg_send, sel, AllocAnyThread, MainThreadMarker};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    kCGColorSpaceSRGB, CGBitmapContextCreate, CGBitmapContextCreateImage, CGColorSpace, CGContext,
    CGImage, CGImageAlphaInfo, CGInterpolationQuality,
};
use objc2_foundation::{
    ns_string, NSArray, NSDictionary, NSError, NSNumber, NSObjectNSKeyValueCoding, NSString,
};
use objc2_web_kit::{WKContentWorld, WKSnapshotConfiguration, WKWebsiteDataStore};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::cell::{Cell, RefCell};
use std::ffi::{c_char, c_int, c_void};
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

/// Network.framework's proxy functions, looked up at run time (they exist from macOS 14), with their documented C
/// signatures: an endpoint for a host and port, an HTTP CONNECT proxy configuration for it, and the switch that keeps a
/// connection from falling back to going direct when the proxy does not answer.
type CreateHost = unsafe extern "C" fn(*const c_char, *const c_char) -> *mut AnyObject;
type HttpConnect = unsafe extern "C" fn(*mut AnyObject, *mut AnyObject) -> *mut AnyObject;
type SetFailover = unsafe extern "C" fn(*mut AnyObject, bool);

struct ProxyFns {
    create_host: CreateHost,
    http_connect: HttpConnect,
    set_failover_allowed: SetFailover,
}

fn proxy_fns() -> Option<ProxyFns> {
    extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }
    const RTLD_LAZY: c_int = 1;
    // SAFETY: symbol lookups; each non-null symbol is Network.framework's own function with the signature named above.
    unsafe {
        let lib = dlopen(
            c"/System/Library/Frameworks/Network.framework/Network".as_ptr(),
            RTLD_LAZY,
        );
        if lib.is_null() {
            return None;
        }
        let find = |name: &std::ffi::CStr| Some(dlsym(lib, name.as_ptr())).filter(|p| !p.is_null());
        let host = find(c"nw_endpoint_create_host")?;
        let connect = find(c"nw_proxy_config_create_http_connect")?;
        let failover = find(c"nw_proxy_config_set_failover_allowed")?;
        Some(ProxyFns {
            create_host: std::mem::transmute::<*mut c_void, CreateHost>(host),
            http_connect: std::mem::transmute::<*mut c_void, HttpConnect>(connect),
            set_failover_allowed: std::mem::transmute::<*mut c_void, SetFailover>(failover),
        })
    }
}

/// Debug builds only: `EDITMAMEI_RENDER_TEST_UNSEALABLE` makes the helper behave like a macOS that cannot seal a page, so
/// the tests can check the refusal and that the leak test sees a request the seal would have stopped. Release builds
/// have no such switch.
fn test_unsealable() -> bool {
    cfg!(debug_assertions) && std::env::var_os("EDITMAMEI_RENDER_TEST_UNSEALABLE").is_some()
}

/// Points every request of the page's data store at a proxy that answers nothing (127.0.0.1:9), with no fallback to a
/// direct connection, so a request the policy missed goes nowhere and its host name is never resolved here.
fn dead_proxy(store: &WKWebsiteDataStore) -> bool {
    let Some(nw) = proxy_fns() else {
        return false;
    };
    // SAFETY: the setter is checked before KVC uses it (an unknown key would throw); the create functions return +1
    // objects that `Retained` takes over.
    unsafe {
        if !store.respondsToSelector(sel!(setProxyConfigurations:)) {
            return false;
        }
        let Some(endpoint) =
            Retained::from_raw((nw.create_host)(c"127.0.0.1".as_ptr(), c"9".as_ptr()))
        else {
            return false;
        };
        let Some(proxy) = Retained::from_raw((nw.http_connect)(
            Retained::as_ptr(&endpoint).cast_mut(),
            std::ptr::null_mut(),
        )) else {
            return false;
        };
        (nw.set_failover_allowed)(Retained::as_ptr(&proxy).cast_mut(), false);
        let list = NSArray::from_retained_slice(&[proxy]);
        store.setValue_forKey(Some(&list), ns_string!("proxyConfigurations"));
        store
            .valueForKey(ns_string!("proxyConfigurations"))
            .is_some()
    }
}

/// Whether pages can be sealed on this system, answered without a page: the proxy setting and Network.framework's proxy
/// functions exist (macOS 14 and later), and so does every switch `seal` must turn off, preconnect among WebKit's
/// features included.
pub fn can_seal() -> bool {
    if test_unsealable() || proxy_fns().is_none() {
        return false;
    }
    let (Some(store), Some(prefs)) = (
        objc2::runtime::AnyClass::get(c"WKWebsiteDataStore"),
        objc2::runtime::AnyClass::get(c"WKPreferences"),
    ) else {
        return false;
    };
    store.responds_to(sel!(setProxyConfigurations:))
        && prefs.responds_to(sel!(_setPeerConnectionEnabled:))
        && prefs.responds_to(sel!(_setDNSPrefetchingEnabled:))
        && prefs.responds_to(sel!(_setEnabled:forFeature:))
        && !feature_keys("Preconnect").is_empty()
}

/// Turns off WebRTC, DNS prefetch and preconnect, then installs the dead proxy. True only when every switch exists and
/// reads back off and the proxy took: a WebKit missing any of them is not sealed. Runs before the page is loaded.
fn seal(webview: &WebView) -> bool {
    if test_unsealable() {
        return false;
    }
    // SAFETY: main-thread calls on the live web view's own configuration; each private method is called only if present.
    unsafe {
        let config = webview.webview().configuration();
        let prefs = config.preferences();
        let rtc = prefs.respondsToSelector(sel!(_setPeerConnectionEnabled:)) && {
            let _: () = msg_send![&*prefs, _setPeerConnectionEnabled: false];
            let on: bool = prefs.respondsToSelector(sel!(_peerConnectionEnabled))
                && msg_send![&*prefs, _peerConnectionEnabled];
            !on
        };
        let dns = prefs.respondsToSelector(sel!(_setDNSPrefetchingEnabled:)) && {
            let _: () = msg_send![&*prefs, _setDNSPrefetchingEnabled: false];
            let on: bool = prefs.respondsToSelector(sel!(_dnsPrefetchingEnabled))
                && msg_send![&*prefs, _dnsPrefetchingEnabled];
            !on
        };
        let preconnect = !features_off(&prefs, "Preconnect").is_empty();
        let proxy = dead_proxy(&config.websiteDataStore());
        rtc && dns && preconnect && proxy
    }
}

/// The same block-all list as Linux's content filter: every load but the page's own scheme, `data:` and `blob:`. It sits
/// below the dead proxy and stops what macOS never sends through a proxy, loopback above all.
const RULES: &str = r#"[
 {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
 {"trigger":{"url-filter":"^emrender:"},"action":{"type":"ignore-previous-rules"}},
 {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}},
 {"trigger":{"url-filter":"^blob:"},"action":{"type":"ignore-previous-rules"}}
]"#;

/// Where `block_all`'s answer waits until WebKit calls back (or something answers first).
type Listed = Rc<RefCell<Option<Box<dyn FnOnce(bool)>>>>;

/// Compiles the block-all rule list and adds it to the web view's content controller. `then` runs once, on the main
/// thread, with whether the list is in place.
fn block_all(webview: &WebView, then: impl FnOnce(bool) + 'static) {
    let slot: Listed = Rc::new(RefCell::new(Some(Box::new(then))));
    let Some(class) = objc2::runtime::AnyClass::get(c"WKContentRuleListStore") else {
        if let Some(then) = slot.borrow_mut().take() {
            then(false);
        }
        return;
    };
    // SAFETY: main-thread calls on the live web view's own configuration, with WebKit's public content rule list API
    // (macOS 10.13 and later). A non-null list in the handler is live for its duration, and addContentRuleList: retains
    // it; WebKit retains the block until it runs.
    unsafe {
        let config = webview.webview().configuration();
        let controller: Retained<AnyObject> = msg_send![&*config, userContentController];
        let answer = slot.clone();
        let handler = RcBlock::new(move |list: *mut AnyObject, _err: *mut NSError| {
            let Some(then) = answer.borrow_mut().take() else {
                return;
            };
            if list.is_null() {
                return then(false);
            }
            let _: () = msg_send![&*controller, addContentRuleList: &*list];
            then(true)
        });
        let store: Option<Retained<AnyObject>> = msg_send![class, defaultStore];
        let Some(store) = store else {
            if let Some(then) = slot.borrow_mut().take() {
                then(false);
            }
            return;
        };
        let rules = NSString::from_str(RULES);
        let _: () = msg_send![
            &*store,
            compileContentRuleListForIdentifier: ns_string!("editmamei-render-seal"),
            encodedContentRuleList: &*rules,
            completionHandler: &*handler
        ];
    }
}

/// Keeps the page running as if it were on screen. The window sits off every screen, so macOS reports it hidden and
/// WebKit would stop animation frames (a seek that waits for one never finishes) and slow its timers. Each private
/// setter is called only if this WebKit has it.
fn keep_visible(webview: &WebView) {
    // SAFETY: main-thread calls on the live web view and its own preferences, each only when present.
    unsafe {
        let view = webview.webview();
        if view.respondsToSelector(sel!(_setWindowOcclusionDetectionEnabled:)) {
            let _: () = msg_send![&*view, _setWindowOcclusionDetectionEnabled: false];
        }
        let prefs = view.configuration().preferences();
        if prefs.respondsToSelector(sel!(_setHiddenPageDOMTimerThrottlingEnabled:)) {
            let _: () = msg_send![&*prefs, _setHiddenPageDOMTimerThrottlingEnabled: false];
        }
        if prefs.respondsToSelector(sel!(_setPageVisibilityBasedProcessSuppressionEnabled:)) {
            let _: () = msg_send![&*prefs, _setPageVisibilityBasedProcessSuppressionEnabled: false];
        }
    }
}

/// WebKit's features (macOS 14 and later), from its own run-time list: each `_WKFeature` with its key.
fn features() -> Vec<(Retained<AnyObject>, String)> {
    let mut out = Vec::new();
    let Some(class) = objc2::runtime::AnyClass::get(c"WKPreferences") else {
        return out;
    };
    // SAFETY: +_features is called only when present and returns an array of _WKFeature, each with a string `key`.
    unsafe {
        let has_list: bool = msg_send![class, respondsToSelector: sel!(_features)];
        if !has_list {
            return out;
        }
        let list: Option<Retained<NSArray<AnyObject>>> = msg_send![class, _features];
        for feature in list.iter().flat_map(|a| a.iter()) {
            if !feature.class().responds_to(sel!(key)) {
                continue;
            }
            let key: Option<Retained<NSString>> = msg_send![&*feature, key];
            if let Some(key) = key {
                out.push((feature, key.to_string()));
            }
        }
    }
    out
}

/// The keys of WebKit's features whose key contains `word`.
fn feature_keys(word: &str) -> Vec<String> {
    features()
        .into_iter()
        .map(|(_, k)| k)
        .filter(|k| k.contains(word))
        .collect()
}

/// Turns off every WebKit feature whose key contains `word` and returns the keys of those that read back off.
/// Preconnect opens a socket on its own, with no request: the policy does not cover it, and macOS never sends a loopback
/// connection through a proxy, so a page could otherwise reach a port on this computer.
fn features_off(prefs: &objc2_web_kit::WKPreferences, word: &str) -> Vec<String> {
    let mut off = Vec::new();
    // SAFETY: -_setEnabled:forFeature: and -_isEnabledForFeature: are called only when present, with a feature from
    // WebKit's own list.
    unsafe {
        if !prefs.respondsToSelector(sel!(_setEnabled:forFeature:)) {
            return off;
        }
        let can_read = prefs.respondsToSelector(sel!(_isEnabledForFeature:));
        for (feature, key) in features().into_iter().filter(|(_, k)| k.contains(word)) {
            let _: () = msg_send![prefs, _setEnabled: false, forFeature: &*feature];
            let still_on: bool = can_read && msg_send![prefs, _isEnabledForFeature: &*feature];
            if !still_on {
                off.push(key);
            }
        }
    }
    off
}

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
    height: f64,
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

/// The snapshot as a PNG of exactly `w` x `h` pixels, transparency kept. WebKit sizes a snapshot from its width and works
/// the height out itself, so at a fractional scale it can land a pixel off what the caller rounds to; such a snapshot is
/// redrawn at the exact size. One further off than that is an error, never stretched.
fn png_sized(image: &NSImage, w: usize, h: usize) -> Result<Vec<u8>, String> {
    if w == 0 || h == 0 {
        return Err("the picture has no size".into());
    }
    // SAFETY: plain CoreGraphics and AppKit calls on live objects; the bitmap context draws into `rgba`, which outlives
    // it and has exactly `h` rows of `w * 4` bytes.
    unsafe {
        let cg = image
            .CGImageForProposedRect_context_hints(std::ptr::null_mut(), None, None)
            .ok_or("the snapshot could not be read")?;
        let (gw, gh) = (CGImage::width(Some(&cg)), CGImage::height(Some(&cg)));
        let made;
        let exact: &CGImage = if (gw, gh) == (w, h) {
            &cg
        } else if gw.abs_diff(w) <= 2 && gh.abs_diff(h) <= 2 {
            let mut rgba = vec![0u8; w * h * 4];
            let space =
                CGColorSpace::with_name(Some(kCGColorSpaceSRGB)).ok_or("no sRGB color space")?;
            let ctx = CGBitmapContextCreate(
                rgba.as_mut_ptr().cast(),
                w,
                h,
                8,
                w * 4,
                Some(&space),
                CGImageAlphaInfo::PremultipliedLast.0,
            )
            .ok_or("the picture buffer could not be made")?;
            let all = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(w as f64, h as f64));
            CGContext::set_interpolation_quality(Some(&ctx), CGInterpolationQuality::High);
            CGContext::draw_image(Some(&ctx), all, Some(&cg));
            made = CGBitmapContextCreateImage(Some(&ctx)).ok_or("the picture could not be made")?;
            drop(ctx);
            &made
        } else {
            return Err(format!("the snapshot was {gw}x{gh}, not {w}x{h}"));
        };
        let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), exact);
        let png = rep
            .representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
            .ok_or("the snapshot could not be encoded")?;
        Ok(png.to_vec())
    }
}

/// The snapshot drawn once into an sRGB bitmap of exactly `w` x `h` pixels over white: RGB bytes, top row first. No file
/// format in between, so a frame costs one draw and one copy.
fn rgb_of(image: &NSImage, w: usize, h: usize) -> Result<Vec<u8>, String> {
    if w == 0 || h == 0 {
        return Err("the frame has no size".into());
    }
    let mut rgba = vec![0u8; w * h * 4];
    // SAFETY: the bitmap context draws into `rgba`, which outlives it (dropped before the buffer is read) and has exactly
    // `h` rows of `w * 4` bytes.
    unsafe {
        let cg = image
            .CGImageForProposedRect_context_hints(std::ptr::null_mut(), None, None)
            .ok_or("the snapshot could not be read")?;
        let (gw, gh) = (CGImage::width(Some(&cg)), CGImage::height(Some(&cg)));
        if gw.abs_diff(w) > 2 || gh.abs_diff(h) > 2 {
            return Err(format!("the snapshot was {gw}x{gh}, not {w}x{h}"));
        }
        let space =
            CGColorSpace::with_name(Some(kCGColorSpaceSRGB)).ok_or("no sRGB color space")?;
        let ctx = CGBitmapContextCreate(
            rgba.as_mut_ptr().cast(),
            w,
            h,
            8,
            w * 4,
            Some(&space),
            CGImageAlphaInfo::PremultipliedLast.0,
        )
        .ok_or("the frame buffer could not be made")?;
        let all = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(w as f64, h as f64));
        // A video frame is opaque: what the page leaves transparent is white, as in a browser.
        CGContext::set_rgb_fill_color(Some(&ctx), 1.0, 1.0, 1.0, 1.0);
        CGContext::fill_rect(Some(&ctx), all);
        CGContext::set_interpolation_quality(Some(&ctx), CGInterpolationQuality::High);
        CGContext::draw_image(Some(&ctx), all, Some(&cg));
        drop(ctx);
    }
    Ok(rgba
        .as_chunks::<4>()
        .0
        .iter()
        .flat_map(|p| [p[0], p[1], p[2]])
        .collect())
}

/// Where a snapshot goes: the image is live only for the call.
type Shot = Box<dyn FnOnce(Result<&NSImage, String>)>;

impl MacSession {
    /// A snapshot of the page at `width * scale` pixels wide, handed to `then` on the main thread.
    fn snapshot(&self, then: Shot) {
        let Some(mtm) = MainThreadMarker::new() else {
            return then(Err("not on the main thread".into()));
        };
        let slot = Rc::new(RefCell::new(Some(then)));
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
            let Some(then) = slot.borrow_mut().take() else {
                return;
            };
            if image.is_null() {
                return then(Err(format!("capture failed: {}", error_text(err))));
            }
            // SAFETY: a non-null image is live for the duration of the handler.
            then(Ok(unsafe { &*image }));
        });
        // SAFETY: as above; WebKit retains the block until it runs.
        unsafe {
            view.takeSnapshotWithConfiguration_completionHandler(Some(&config), &handler);
        }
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
        let w = (self.width * self.scale).round() as usize;
        let h = (self.height * self.scale).round() as usize;
        self.snapshot(Box::new(move |shot| {
            done(shot.and_then(|image| png_sized(image, w, h)).and_then(|png| {
                use base64::Engine;
                let (w, h) = proto::png_size(&png).ok_or("the capture was not a PNG")?;
                Ok(json!({"png": base64::engine::general_purpose::STANDARD.encode(&png), "width": w, "height": h}))
            }))
        }));
    }

    fn frame(&self, _quality: u8, done: FrameDone) {
        let w = (self.width * self.scale).round() as usize;
        let h = (self.height * self.scale).round() as usize;
        self.snapshot(Box::new(move |shot| {
            done(
                shot.and_then(|image| rgb_of(image, w, h))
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
    let sealed = Rc::new(Cell::new(false));
    let sealed_at_load = sealed.clone();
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
        // No new-window handler: with none, WebKit refuses every popup. wry reads the window's screen before it asks a
        // handler, and this window is off every screen, so a handler would crash the helper on the first window.open.
        .with_download_started_handler(|_, _| false)
        .with_on_page_load_handler(move |event, _url| {
            if matches!(event, PageLoadEvent::Finished) {
                fire(
                    &load_started,
                    Ok(json!({"buildMs": built_ms, "profile": Value::Null, "sealed": sealed_at_load.get()})),
                );
            }
        })
        .build(&window)
        .map_err(|e| e.to_string())?;
    // Sealed before anything loads: the page is loaded only after, and not at all if it had to be sealed and could not be.
    keep_visible(&webview);
    let webview = Rc::new(webview);
    let page = format!("{origin}/");
    if seal(&webview) {
        // The block-all list compiles off the main thread; the page loads once it is in place.
        let must_seal = o.seal;
        let view = Rc::downgrade(&webview);
        let failed = loaded.clone();
        block_all(&webview, move |listed| {
            sealed.set(listed);
            if must_seal && !listed {
                return fire(
                    &failed,
                    Err("the page could not be sealed off the network on this macOS".into()),
                );
            }
            // A session closed in the meantime has nothing left to load.
            if let Some(view) = view.upgrade() {
                if let Err(e) = view.load_url(&page) {
                    fire(&failed, Err(e.to_string()));
                }
            }
        });
    } else if o.seal {
        return Err("the page could not be sealed off the network on this macOS".into());
    } else {
        webview.load_url(&page).map_err(|e| e.to_string())?;
    }

    Ok(Box::new(MacSession {
        _window: window,
        webview,
        width: o.width,
        height: o.height,
        scale: o.scale,
    }))
}

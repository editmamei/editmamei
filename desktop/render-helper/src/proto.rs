//! The platform-independent half of the helper: the request limits, request parsing, and the decision of what a page may
//! load. Nothing here touches a webview, so all of it is unit tested.

use base64::Engine;
use serde_json::Value;
use std::collections::HashMap;
use std::io::BufRead;
use std::sync::Arc;

/// Runs before the page's own scripts (which its policy forbids anyway): reports every policy violation to the helper.
/// Runs at document start in every frame (an empty child frame has a fresh window of its own): the page has no WebRTC.
pub const NO_RTC_JS: &str = "(()=>{for(const k of ['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel',\
'RTCSessionDescription','RTCIceCandidate','RTCRtpSender','RTCRtpReceiver','RTCRtpTransceiver','RTCCertificate']){\
try{Object.defineProperty(window,k,{value:undefined,writable:false,configurable:false})}catch(e){}}})();";

pub const POLICY_REPORTER_JS: &str = "(function(){var post=function(d,u){try{window.ipc.postMessage(JSON.stringify({d:String(d||''),u:String(u||'')}));}catch(e){}};document.addEventListener('securitypolicyviolation',function(e){post(e.violatedDirective,e.blockedURI);},true);})();";

/// The longest request line accepted (the `open` line carries the document and every asset as base64).
pub const MAX_LINE: usize = 384 * 1024 * 1024;
/// The largest document (HTML text), in bytes.
pub const MAX_DOCUMENT: usize = 8 * 1024 * 1024;
/// The largest single asset, after base64 decoding.
pub const MAX_ASSET: usize = 64 * 1024 * 1024;
/// The largest total of all assets, after base64 decoding.
pub const MAX_ASSETS_TOTAL: usize = 256 * 1024 * 1024;
/// The most assets one page may carry.
pub const MAX_ASSET_COUNT: usize = 512;
/// The longest side of the page, in CSS pixels.
pub const MAX_SIDE: f64 = 16384.0;
/// The most pixels the capture may hold (width x scale by height x scale).
pub const MAX_PIXELS: f64 = 268_435_456.0;
pub const MIN_SCALE: f64 = 0.25;
pub const MAX_SCALE: f64 = 8.0;
/// A command with no `timeoutMs` gets this long.
pub const DEFAULT_TIMEOUT_MS: u64 = 30_000;
pub const MIN_TIMEOUT_MS: u64 = 100;
pub const MAX_TIMEOUT_MS: u64 = 120_000;
/// The most refused requests and policy violations kept; the rest are dropped.
pub const MAX_RECORDED: usize = 200;

/// One line from `input`, without its line break. `Ok(None)` at the end of the stream. A line longer than `max` bytes is
/// discarded as it is read (never held in memory) and reported as `Err(())`, and reading can go on with the next line.
pub fn read_bounded_line<R: BufRead>(
    input: &mut R,
    max: usize,
) -> std::io::Result<Option<Result<String, ()>>> {
    let mut line: Vec<u8> = Vec::new();
    let mut too_long = false;
    let mut any = false;
    loop {
        let (used, found) = {
            let buf = match input.fill_buf() {
                Ok(b) => b,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            if buf.is_empty() {
                break;
            }
            any = true;
            match buf.iter().position(|b| *b == b'\n') {
                Some(i) => {
                    if !too_long {
                        if line.len() + i > max {
                            too_long = true;
                            line.clear();
                        } else {
                            line.extend_from_slice(&buf[..i]);
                        }
                    }
                    (i + 1, true)
                }
                None => {
                    if !too_long {
                        if line.len() + buf.len() > max {
                            too_long = true;
                            line.clear();
                        } else {
                            line.extend_from_slice(buf);
                        }
                    }
                    (buf.len(), false)
                }
            }
        };
        input.consume(used);
        if found {
            break;
        }
    }
    if !any {
        return Ok(None);
    }
    if too_long {
        return Ok(Some(Err(())));
    }
    if line.last() == Some(&b'\r') {
        line.pop();
    }
    Ok(Some(Ok(String::from_utf8_lossy(&line).into_owned())))
}

/// The time a command may take, from its optional `timeoutMs`.
pub fn timeout_ms(req: &Value) -> u64 {
    match req["timeoutMs"].as_u64() {
        Some(ms) => ms.clamp(MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
        None => DEFAULT_TIMEOUT_MS,
    }
}

#[derive(Clone)]
pub struct Asset {
    pub body: Arc<[u8]>,
    pub content_type: String,
}

pub struct Violation {
    pub directive: String,
    pub url: String,
}

/// Everything the page may be served, and what it was refused.
pub struct Content {
    /// The origin the page runs at (`scheme://host`, no trailing slash).
    pub origin: String,
    /// The origin the client wrote in the document, the policy and its scripts.
    pub logical_origin: String,
    pub document: Vec<u8>,
    pub csp: String,
    /// By URL path, exactly as the page requests it.
    pub assets: HashMap<String, Asset>,
    pub refused: Vec<String>,
    pub violations: Vec<Violation>,
}

pub struct Open {
    pub document: String,
    pub csp: String,
    pub logical_origin: String,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub assets: HashMap<String, Asset>,
    /// "default" (the platform's own choice), "hidden", "offscreen" or "visible" (visible is for debugging).
    pub window: String,
    /// Load the page only if it can be sealed off the network below its policy (see `sealed`); for pages that run scripts.
    /// Windows always seals, so only macOS reads it.
    #[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
    pub seal: bool,
}

/// An `http(s)://host[:port]` origin: no path, query, credentials or spaces.
pub fn valid_origin(s: &str) -> bool {
    let Some(rest) = s
        .strip_prefix("http://")
        .or_else(|| s.strip_prefix("https://"))
    else {
        return false;
    };
    !rest.is_empty()
        && rest.len() <= 100
        && rest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-' || b == b':')
}

/// A path the page asks for: `/` then at least one character, nothing that could mean a query, a fragment or a way up.
pub fn valid_asset_path(p: &str) -> bool {
    p.len() > 1
        && p.len() <= 300
        && p.starts_with('/')
        && !p.contains("..")
        && !p.contains("//")
        && p.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/-._~%".contains(&b))
}

fn valid_type(t: &str) -> bool {
    t.len() <= 80
        && t.split_once('/')
            .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty())
        && t.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"/.+-".contains(&b))
}

/// The type a file's bytes announce, else what its name says.
pub fn sniff_type(path: &str, body: &[u8]) -> String {
    let by_bytes = if body.len() >= 8 && body.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("image/png")
    } else if body.len() >= 3 && body[0] == 0xff && body[1] == 0xd8 {
        Some("image/jpeg")
    } else if body.len() >= 12 && &body[0..4] == b"RIFF" && &body[8..12] == b"WEBP" {
        Some("image/webp")
    } else if body.starts_with(b"GIF8") {
        Some("image/gif")
    } else {
        None
    };
    if let Some(t) = by_bytes {
        return t.to_string();
    }
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
    .to_string()
}

fn number(req: &Value, key: &str) -> Result<f64, String> {
    req[key]
        .as_f64()
        .filter(|v| v.is_finite())
        .ok_or_else(|| format!("{key} is missing or not a number"))
}

/// Checks an `open` request against the limits and builds what the page is served from.
pub fn parse_open(req: &Value) -> Result<Open, String> {
    let width = number(req, "width")?;
    let height = number(req, "height")?;
    let scale = match &req["scale"] {
        Value::Null => 1.0,
        v => v
            .as_f64()
            .filter(|s| s.is_finite())
            .ok_or("scale is not a number")?,
    };
    if !(1.0..=MAX_SIDE).contains(&width) || !(1.0..=MAX_SIDE).contains(&height) {
        return Err(format!(
            "width and height must be between 1 and {MAX_SIDE} pixels"
        ));
    }
    if !(MIN_SCALE..=MAX_SCALE).contains(&scale) {
        return Err(format!("scale must be between {MIN_SCALE} and {MAX_SCALE}"));
    }
    if width * scale * height * scale > MAX_PIXELS {
        return Err("the capture would hold too many pixels".into());
    }
    let document = req["document"].as_str().ok_or("document is missing")?;
    if document.len() > MAX_DOCUMENT {
        return Err(format!("the document is larger than {MAX_DOCUMENT} bytes"));
    }
    let logical_origin = req["origin"].as_str().ok_or("origin is missing")?;
    if !valid_origin(logical_origin) {
        return Err("origin must be http:// or https:// followed by a host name".into());
    }
    let csp = req["csp"].as_str().unwrap_or("");
    if csp.len() > 4096 || csp.contains(['\r', '\n']) {
        return Err("csp is too long or holds a line break".into());
    }
    let window = match req["window"].as_str().unwrap_or("default") {
        w @ ("default" | "hidden" | "offscreen" | "visible") => w.to_string(),
        _ => return Err("window must be default, hidden, offscreen or visible".into()),
    };
    let seal = match &req["seal"] {
        Value::Null => false,
        v => v.as_bool().ok_or("seal must be true or false")?,
    };
    let mut assets = HashMap::new();
    let mut total = 0usize;
    if !req["assets"].is_null() {
        let map = req["assets"]
            .as_object()
            .ok_or("assets must be an object")?;
        if map.len() > MAX_ASSET_COUNT {
            return Err(format!("more than {MAX_ASSET_COUNT} assets"));
        }
        for (path, entry) in map {
            if !valid_asset_path(path) {
                return Err(format!("asset path {} is not allowed", short(path)));
            }
            let data = entry["data"].as_str().ok_or("an asset has no data")?;
            // Refuse on the encoded length first, so an oversized asset is never decoded.
            if data.len() / 4 * 3 > MAX_ASSET + 3 {
                return Err(format!(
                    "asset {} is larger than {MAX_ASSET} bytes",
                    short(path)
                ));
            }
            let body = base64::engine::general_purpose::STANDARD
                .decode(data)
                .map_err(|_| format!("asset {} is not valid base64", short(path)))?;
            if body.len() > MAX_ASSET {
                return Err(format!(
                    "asset {} is larger than {MAX_ASSET} bytes",
                    short(path)
                ));
            }
            total += body.len();
            if total > MAX_ASSETS_TOTAL {
                return Err(format!(
                    "the assets together are larger than {MAX_ASSETS_TOTAL} bytes"
                ));
            }
            let content_type = match entry["type"].as_str() {
                Some(t) if valid_type(t) => t.to_string(),
                Some(_) => {
                    return Err(format!(
                        "asset {} has a type that is not allowed",
                        short(path)
                    ))
                }
                None => sniff_type(path, &body),
            };
            assets.insert(
                path.clone(),
                Asset {
                    body: body.into(),
                    content_type,
                },
            );
        }
    }
    Ok(Open {
        document: document.to_string(),
        csp: csp.to_string(),
        logical_origin: logical_origin.to_string(),
        width,
        height,
        scale,
        assets,
        window,
        seal,
    })
}

pub fn short(s: &str) -> String {
    if s.chars().count() > 80 {
        format!("{}...", s.chars().take(77).collect::<String>())
    } else {
        s.to_string()
    }
}

/// What to do with one request the page makes.
pub enum Route {
    Document,
    Asset(Asset),
    /// Answered 404 and not recorded (a browser asking for the site icon).
    Quiet404,
    /// Left to the browser: an inline `data:` image never touches the network.
    Pass,
    /// Answered 403 and recorded.
    Refuse(String),
}

/// The only things the page may load: its own document, the assets it was given, and `data:` URLs. Anything else,
/// including another origin, another scheme, a query or a fragment on an asset, is refused. Never panics, whatever the
/// URL holds.
pub fn route(c: &Content, url: &str) -> Route {
    let shown = short(url);
    if let Some(path) = url.strip_prefix(c.origin.as_str()) {
        if path == "/" {
            return Route::Document;
        }
        if !path.contains(['?', '#']) {
            if let Some(a) = c.assets.get(path) {
                return Route::Asset(a.clone());
            }
            if path == "/favicon.ico" {
                return Route::Quiet404;
            }
        }
        // `origin` followed by anything but a path is another host (compose.local.evil.example), refused below.
        if path.starts_with('/') {
            return Route::Refuse(shown);
        }
    }
    if url.starts_with("data:") {
        return Route::Pass;
    }
    Route::Refuse(shown)
}

/// `text` with `from` replaced by `to`, for the platforms whose page lives on another origin than the one the client wrote.
pub fn swap_origin(text: &str, from: &str, to: &str) -> String {
    if from == to {
        text.to_string()
    } else {
        text.replace(from, to)
    }
}

/// `doc` with the policy also written into it as a `<meta http-equiv>`, for a webview that might not apply the policy
/// header of a custom-scheme response. The header stays; this is the second layer.
///
/// The tag goes before any of the page's own markup: after a byte-order mark, white space, leading comments and the
/// doctype, which is all that may come before it without changing how the page is parsed. Never after a `<head` found
/// further in: that text can sit inside a comment, a script or an attribute, and markup before it would load first.
#[cfg_attr(not(any(target_os = "macos", target_os = "linux")), allow(dead_code))]
pub fn inject_meta_csp(doc: &str, csp: &str) -> String {
    if csp.is_empty() {
        return doc.to_string();
    }
    // The second tag turns off DNS prefetch, which a content-security policy does not cover.
    let meta = format!(
        "<meta http-equiv=\"Content-Security-Policy\" content=\"{}\"><meta http-equiv=\"x-dns-prefetch-control\" content=\"off\">",
        csp.replace('&', "&amp;").replace('"', "&quot;")
    );
    let skip_space = |at: usize| {
        at + doc[at..].len()
            - doc[at..]
                .trim_start_matches(|c: char| c == '\u{feff}' || c.is_ascii_whitespace())
                .len()
    };
    let mut cut = skip_space(0);
    // Leading comments. A comment ends at the first `-->` from its third character on, so `<!-->` ends at once, or at
    // the first `--!>` after the opening `<!--`, whichever comes first, as the parser has it; one never closed leaves
    // the policy at its start.
    while doc[cut..].starts_with("<!--") {
        let arrow = doc[cut + 2..].find("-->").map(|e| cut + 2 + e + 3);
        let bang = doc[cut + 4..].find("--!>").map(|e| cut + 4 + e + 4);
        match (arrow, bang) {
            (Some(a), Some(b)) => cut = skip_space(a.min(b)),
            (Some(end), None) | (None, Some(end)) => cut = skip_space(end),
            (None, None) => break,
        }
    }
    let is_doctype = doc
        .get(cut..cut + 9)
        .is_some_and(|p| p.eq_ignore_ascii_case("<!doctype"));
    if is_doctype {
        if let Some(end) = doc[cut..].find('>') {
            cut += end + 1;
        }
    }
    format!("{}{}{}", &doc[..cut], meta, &doc[cut..])
}

/// The width and height a PNG file announces in its header.
pub fn png_size(png: &[u8]) -> Option<(u32, u32)> {
    if png.len() < 24 || &png[0..8] != b"\x89PNG\r\n\x1a\n" || &png[12..16] != b"IHDR" {
        return None;
    }
    Some((
        u32::from_be_bytes(png[16..20].try_into().ok()?),
        u32::from_be_bytes(png[20..24].try_into().ok()?),
    ))
}

impl Content {
    /// Records a refused URL (once).
    pub fn refuse(&mut self, shown: String) {
        if self.refused.len() < MAX_RECORDED && !self.refused.contains(&shown) {
            self.refused.push(shown);
        }
    }

    /// Takes one message from the page's own policy report (`{"d": directive, "u": blocked address}`). The page is not
    /// trusted: anything but two short strings is ignored.
    pub fn record_violation(&mut self, message: &str) {
        if message.len() > 1024 || self.violations.len() >= MAX_RECORDED {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(message) else {
            return;
        };
        let (Some(d), Some(u)) = (v["d"].as_str(), v["u"].as_str()) else {
            return;
        };
        let url = swap_origin(&short(u), &self.origin, &self.logical_origin);
        if u.contains("://") {
            self.refuse(url.clone());
        }
        self.violations.push(Violation {
            directive: short(d),
            url,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Cursor;

    fn content() -> Content {
        let mut assets = HashMap::new();
        assets.insert(
            "/photo/a.png".to_string(),
            Asset {
                body: Arc::from(&b"PNGDATA"[..]),
                content_type: "image/png".into(),
            },
        );
        assets.insert(
            "/font/My%20Font.ttf".to_string(),
            Asset {
                body: Arc::from(&b"F"[..]),
                content_type: "font/ttf".into(),
            },
        );
        Content {
            origin: "http://compose.local".into(),
            logical_origin: "http://compose.local".into(),
            document: b"<html></html>".to_vec(),
            csp: "default-src 'none'".into(),
            assets,
            refused: vec![],
            violations: vec![],
        }
    }

    fn is_refused(r: &Route) -> bool {
        matches!(r, Route::Refuse(_))
    }

    #[test]
    fn serves_the_document_and_its_assets() {
        let c = content();
        assert!(matches!(
            route(&c, "http://compose.local/"),
            Route::Document
        ));
        assert!(matches!(
            route(&c, "http://compose.local/photo/a.png"),
            Route::Asset(_)
        ));
        assert!(matches!(
            route(&c, "http://compose.local/font/My%20Font.ttf"),
            Route::Asset(_)
        ));
        assert!(matches!(
            route(&c, "http://compose.local/favicon.ico"),
            Route::Quiet404
        ));
        assert!(matches!(
            route(&c, "data:image/png;base64,AAAA"),
            Route::Pass
        ));
    }

    #[test]
    fn refuses_everything_else() {
        let c = content();
        for url in [
            "http://compose.local/photo/missing.png",
            "http://compose.local/photo/a.png?x=1",
            "http://compose.local/photo/a.png#frag",
            "http://compose.local/?x",
            "http://compose.local.evil.example/photo/a.png",
            "http://compose.local@evil.example/",
            "http://compose.localx/",
            "https://compose.local/photo/a.png",
            "http://other.example/photo/a.png",
            "https://example.com/x.png",
            "file:///etc/passwd",
            "ftp://example.com/",
            "javascript:alert(1)",
            "blob:http://compose.local/1",
            "about:blank",
            "",
        ] {
            assert!(is_refused(&route(&c, url)), "{url} must be refused");
        }
    }

    #[test]
    fn a_long_url_is_shortened_when_recorded() {
        let c = content();
        let url = format!("https://example.com/{}", "a".repeat(500));
        match route(&c, &url) {
            Route::Refuse(shown) => assert!(shown.chars().count() <= 80),
            _ => panic!("must be refused"),
        }
    }

    #[test]
    fn records_refusals_once_and_caps_them() {
        let mut c = content();
        c.refuse("a".into());
        c.refuse("a".into());
        assert_eq!(c.refused, vec!["a".to_string()]);
        for i in 0..1000 {
            c.refuse(format!("u{i}"));
        }
        assert_eq!(c.refused.len(), MAX_RECORDED);
    }

    #[test]
    fn violation_messages_are_untrusted() {
        let mut c = content();
        c.record_violation(r#"{"d":"img-src","u":"https://example.com/x.png"}"#);
        c.record_violation(r#"{"d":"script-src-elem","u":"inline"}"#);
        c.record_violation("not json");
        c.record_violation(r#"{"d":1,"u":2}"#);
        c.record_violation(&format!("{{\"d\":\"x\",\"u\":\"{}\"}}", "a".repeat(2000)));
        assert_eq!(c.violations.len(), 2);
        assert_eq!(c.refused, vec!["https://example.com/x.png".to_string()]);
    }

    #[test]
    fn reads_bounded_lines() {
        let mut r = Cursor::new(b"one\r\ntwo\nthree-too-long\nfour".to_vec());
        assert_eq!(
            read_bounded_line(&mut r, 10).unwrap(),
            Some(Ok("one".to_string()))
        );
        assert_eq!(
            read_bounded_line(&mut r, 10).unwrap(),
            Some(Ok("two".to_string()))
        );
        assert_eq!(read_bounded_line(&mut r, 10).unwrap(), Some(Err(())));
        assert_eq!(
            read_bounded_line(&mut r, 10).unwrap(),
            Some(Ok("four".to_string()))
        );
        assert_eq!(read_bounded_line(&mut r, 10).unwrap(), None);
    }

    #[test]
    fn a_line_longer_than_the_buffer_is_still_bounded() {
        let mut data = vec![b'x'; 100_000];
        data.push(b'\n');
        data.extend_from_slice(b"ok\n");
        let mut r = std::io::BufReader::with_capacity(16, Cursor::new(data));
        assert_eq!(read_bounded_line(&mut r, 1000).unwrap(), Some(Err(())));
        assert_eq!(
            read_bounded_line(&mut r, 1000).unwrap(),
            Some(Ok("ok".to_string()))
        );
    }

    #[test]
    fn timeouts_are_clamped() {
        assert_eq!(timeout_ms(&json!({})), DEFAULT_TIMEOUT_MS);
        assert_eq!(timeout_ms(&json!({"timeoutMs": 1})), MIN_TIMEOUT_MS);
        assert_eq!(
            timeout_ms(&json!({"timeoutMs": 10_000_000})),
            MAX_TIMEOUT_MS
        );
        assert_eq!(timeout_ms(&json!({"timeoutMs": 2500})), 2500);
    }

    fn open_req() -> Value {
        json!({"id": 1, "op": "open", "document": "<p>x</p>", "width": 300, "height": 200, "scale": 2, "origin": "http://compose.local",
               "csp": "default-src 'none'", "assets": {"/photo/a.png": {"data": "iVBORw0KGgo="}}})
    }

    #[test]
    fn parses_a_good_open() {
        let o = parse_open(&open_req()).unwrap();
        assert!(!o.seal, "seal is off unless asked for");
        let mut r = open_req();
        r["seal"] = json!(true);
        assert!(parse_open(&r).unwrap().seal);
        r["seal"] = json!("yes");
        assert!(parse_open(&r).is_err());
        assert_eq!((o.width, o.height, o.scale), (300.0, 200.0, 2.0));
        assert_eq!(o.window, "default");
        assert_eq!(o.assets["/photo/a.png"].content_type, "image/png");
    }

    #[test]
    fn open_limits() {
        let with = |k: &str, v: Value| {
            let mut r = open_req();
            r[k] = v;
            parse_open(&r)
        };
        assert!(with("width", json!(0)).is_err());
        assert!(with("width", json!(20000)).is_err());
        assert!(with("height", json!("x")).is_err());
        assert!(with("scale", json!(0.01)).is_err());
        assert!(with("scale", json!(50)).is_err());
        let mut big = open_req();
        big["width"] = json!(16000);
        big["height"] = json!(16000);
        big["scale"] = json!(8);
        assert!(parse_open(&big).is_err(), "too many pixels");
        assert!(with("document", json!("x".repeat(MAX_DOCUMENT + 1))).is_err());
        assert!(with("origin", json!("compose.local")).is_err());
        assert!(with("origin", json!("http://compose.local/path")).is_err());
        assert!(with("origin", json!("http://user@host")).is_err());
        assert!(with("csp", json!("a\r\nb: c")).is_err());
        assert!(with("window", json!("fullscreen")).is_err());
        assert!(with("assets", json!({"photo/a.png": {"data": ""}})).is_err());
        assert!(with("assets", json!({"/../a.png": {"data": ""}})).is_err());
        assert!(with("assets", json!({"/a?x=1": {"data": ""}})).is_err());
        assert!(with("assets", json!({"/a.png": {"data": "!!!"}})).is_err());
        assert!(with(
            "assets",
            json!({"/a.png": {"data": "AAAA", "type": "text/html; charset=x"}})
        )
        .is_err());
        let many: serde_json::Map<String, Value> = (0..=MAX_ASSET_COUNT)
            .map(|i| (format!("/a{i}.png"), json!({"data": "AAAA"})))
            .collect();
        assert!(with("assets", Value::Object(many)).is_err());
    }

    #[test]
    fn an_oversized_asset_is_refused_before_it_is_decoded() {
        let big = "A".repeat((MAX_ASSET / 3 + 10) * 4);
        let r = with_asset(json!({"data": big}));
        assert!(r.is_err());
    }

    fn with_asset(entry: Value) -> Result<Open, String> {
        let mut r = open_req();
        r["assets"] = json!({"/photo/big.png": entry});
        parse_open(&r)
    }

    #[test]
    fn sniffs_types() {
        assert_eq!(sniff_type("/a", b"\x89PNG\r\n\x1a\n...."), "image/png");
        assert_eq!(sniff_type("/a", &[0xff, 0xd8, 0xff]), "image/jpeg");
        assert_eq!(sniff_type("/a", b"RIFF1234WEBPxxxx"), "image/webp");
        assert_eq!(sniff_type("/font/a.ttf", b"\0\x01\0\0"), "font/ttf");
        assert_eq!(sniff_type("/font/a.WOFF2", b"wOF2"), "font/woff2");
        assert_eq!(sniff_type("/x", b"hello"), "application/octet-stream");
    }

    #[test]
    fn swaps_origins_both_ways() {
        let t = swap_origin(
            "img-src http://compose.local data:",
            "http://compose.local",
            "wv://localhost",
        );
        assert_eq!(t, "img-src wv://localhost data:");
        assert_eq!(
            swap_origin(&t, "wv://localhost", "http://compose.local"),
            "img-src http://compose.local data:"
        );
        assert_eq!(swap_origin("same", "a", "a"), "same");
    }

    #[test]
    fn writes_the_policy_before_any_of_the_pages_own_markup() {
        let csp = "default-src 'none'; img-src http://a.b";
        let out = inject_meta_csp(
            "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>",
            csp,
        );
        assert!(out.starts_with("<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src http://a.b\"><meta http-equiv=\"x-dns-prefetch-control\" content=\"off\"><html><head>"));
        // a head tag in a comment, or further in, changes nothing: the policy comes before the page's first markup
        let attack = "<!-- <head> --><img src=\"http://127.0.0.1:11434/x\"><head></head>";
        let out = inject_meta_csp(attack, csp);
        assert!(out.starts_with("<!-- <head> --><meta http-equiv"), "{out}");
        assert!(out.find("<meta http-equiv").unwrap() < out.find("<img").unwrap());
        let out = inject_meta_csp("<script>'<head>'</script><head></head>", csp);
        assert!(out.starts_with("<meta http-equiv"), "{out}");
        // a byte-order mark, white space, comments and the doctype stay first, in any case
        assert!(
            inject_meta_csp("\u{feff}\n <!-- a --> <!DOCTYPE html>\n<p>x</p>", csp)
                .starts_with("\u{feff}\n <!-- a --> <!DOCTYPE html><meta http-equiv")
        );
        assert!(inject_meta_csp("<!--><!doctype html><p>x</p>", csp)
            .starts_with("<!--><!doctype html><meta http-equiv"));
        assert!(inject_meta_csp("<!-- never closed <p>x</p>", csp).starts_with("<meta http-equiv"));
        // `--!>` ends a comment too, so markup after it is the page's, even with a `-->` further on
        let out = inject_meta_csp("<!-- x --!><img src=http://127.0.0.1/...> -->", csp);
        assert!(out.starts_with("<!-- x --!><meta http-equiv"), "{out}");
        assert!(out.find("<meta http-equiv").unwrap() < out.find("<img").unwrap());
        // the `--` of the opening `<!--` is not the start of a `--!>`, while `<!----!>` is a closed comment
        assert!(inject_meta_csp("<!--!><p>x</p>", csp).starts_with("<meta http-equiv"));
        assert!(inject_meta_csp("<!----!><p>x</p>", csp).starts_with("<!----!><meta http-equiv"));
        assert!(inject_meta_csp("<!--", csp).starts_with("<meta http-equiv"));
        assert!(inject_meta_csp("<HTML><HEAD></HEAD>", csp).starts_with("<meta http-equiv"));
        assert!(inject_meta_csp("<p>x</p>", csp).starts_with("<meta http-equiv"));
        assert!(inject_meta_csp("é<p>x</p>", csp).starts_with("<meta http-equiv"));
        // quotes in the policy cannot end the attribute
        assert!(inject_meta_csp("<head></head>", "a \"b\" & c")
            .contains("content=\"a &quot;b&quot; &amp; c\""));
        assert_eq!(inject_meta_csp("<p>x</p>", ""), "<p>x</p>");
    }

    #[test]
    fn reads_a_png_header() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend_from_slice(&600u32.to_be_bytes());
        png.extend_from_slice(&400u32.to_be_bytes());
        assert_eq!(png_size(&png), Some((600, 400)));
        assert_eq!(png_size(b"nope"), None);
    }
}

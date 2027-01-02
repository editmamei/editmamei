//! The person's Editmamei account: the sign-in, and everything the window may do with the photos it reaches. All of it
//! runs here; the webview never sees a token or an authorization code.
//!
//! - Sign-in is the native-app OAuth 2.1 flow: discovery, authorization code + PKCE S256 + `state`, with a
//!   loopback redirect on 127.0.0.1. The app is known by one fixed client id (`CLIENT_ID`, a client metadata
//!   document), and that is what lets its sign-in also pay for Editmamei AI (account_ai.rs). The listener exists
//!   only during a sign-in: it takes one valid callback and closes after success, an error answer or five minutes.
//! - The client id, access token, refresh token and expiry are one JSON value in the OS keychain
//!   (Windows Credential Manager). A sign-in made under another client id cannot pay for Editmamei AI, so it counts
//!   as signed out and says why. A refresh that the server refuses deletes the entry: signed out, and
//!   the next use says so (fail closed).
//! - `connect_http` carries the MCP client's requests to exactly one URL, adds the bearer token, and
//!   refuses any `tools/call` that is not on a short list of free, read-only tools.
//! - `connect_download` fetches one of Connect's own `/files/` links into `~/.editmamei/connect/`.
//!
//! Every URL the app calls is on Connect's origin. The origin is fixed to the live server; only a debug
//! build reads `EDITMAMEI_CONNECT_URL` (for tests against a local fake), and a release build ignores it.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State, Url};

use crate::error::AppError;
use crate::util::{is_loopback_host, now_secs};
use page::Page;
use tokio::io::{AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

mod page;

pub const KEY_ACCOUNT: &str = "editmamei-connect";
const LIVE_BASE: &str = "https://connect.editmamei.com";
/// Who this app is at sign-in: the address of its client metadata document. Not a secret.
pub const CLIENT_ID: &str = "https://ai.editmamei.com/desktop/client.json";

/// The only tools the window may call on Connect: free and read-only (`my_photos` never wakes the
/// editor; `export_photo` and every editing tool are billable and are refused here).
pub const ALLOWED_TOOLS: &[&str] = &["my_photos"];
/// Request headers the MCP client may send; everything else is dropped (Authorization is ours).
const FORWARD_REQUEST_HEADERS: &[&str] = &[
    "accept",
    "content-type",
    "mcp-session-id",
    "mcp-protocol-version",
    "last-event-id",
];
/// Response headers handed back to the window.
const RETURN_RESPONSE_HEADERS: &[&str] =
    &["content-type", "mcp-session-id", "mcp-protocol-version"];

const MAX_REQUEST_BODY: usize = 1_000_000;
const MAX_RESPONSE_BODY: usize = 16_000_000;
const MAX_JSON: usize = 1_000_000;
pub const MAX_DOWNLOAD: u64 = 512 * 1024 * 1024;
const LINK_TIMEOUT: Duration = Duration::from_secs(300);
/// A token that expires within this many seconds is refreshed before use.
const EXPIRY_SLACK: u64 = 60;
/// File extensions Connect exports (`export_photo` formats); anything else is refused.
const DOWNLOAD_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "tif", "tiff", "psd"];

const SIGNED_OUT: &str = "Your sign-in has ended. Sign in again.";
const NOT_SIGNED_IN: &str = "You are not signed in. Sign in to your Editmamei account first.";
const SIGN_IN_ONCE_MORE: &str =
    "One sign-in now covers your cloud photos and Editmamei AI. Sign in once more to use both.";

// ---------------------------------------------------------------------------------------------
// Where the server is
// ---------------------------------------------------------------------------------------------

#[derive(Clone)]
pub struct Endpoints {
    base: Url,
}

impl Endpoints {
    /// The live server. A debug build may be pointed at a fake with `EDITMAMEI_CONNECT_URL`.
    pub fn live() -> Self {
        #[cfg(debug_assertions)]
        if let Ok(v) = std::env::var("EDITMAMEI_CONNECT_URL")
            && let Ok(e) = Self::new(&v)
        {
            return e;
        }
        Self::new(LIVE_BASE).expect("the live address is valid")
    }

    /// https anywhere, or plain http for a loopback address (a local fake); no path, query or credentials.
    pub fn new(base: &str) -> Result<Self, String> {
        let url: Url = base
            .trim()
            .trim_end_matches('/')
            .parse()
            .map_err(|_| "The Editmamei Connect address is not a valid URL.".to_string())?;
        let loopback = is_loopback_host(url.host_str());
        let ok_scheme = url.scheme() == "https" || (url.scheme() == "http" && loopback);
        if !ok_scheme
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || url.path() != "/"
        {
            return Err("The Editmamei Connect address is not acceptable.".into());
        }
        Ok(Self { base: url })
    }

    pub(crate) fn is_live(&self) -> bool {
        self.base.as_str().trim_end_matches('/') == LIVE_BASE
    }

    pub(crate) fn at(&self, path: &str) -> Url {
        let mut u = self.base.clone();
        u.set_path(path);
        u
    }

    pub fn mcp(&self) -> Url {
        self.at("/mcp")
    }

    fn same_origin(&self, other: &Url) -> bool {
        other.origin() == self.base.origin()
            && other.username().is_empty()
            && other.password().is_none()
    }
}

// ---------------------------------------------------------------------------------------------
// The keychain value
// ---------------------------------------------------------------------------------------------

/// What is kept between runs. Never printed: no `Debug`.
#[derive(Serialize, Deserialize, Default, Clone, PartialEq)]
pub struct Stored {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    /// When the access token ends, in seconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
}

impl Stored {
    fn has_tokens(&self) -> bool {
        self.access_token.is_some() || self.refresh_token.is_some()
    }

    /// Whether the sign-in was made under this app's own client id.
    fn is_ours(&self) -> bool {
        self.client_id.as_deref() == Some(CLIENT_ID)
    }
}

pub trait Store: Send + Sync {
    fn load(&self) -> Result<Option<Stored>, String>;
    fn save(&self, value: &Stored) -> Result<(), String>;
    fn delete(&self) -> Result<(), String>;
}

/// The keychain entry for one server: the live server uses `editmamei-connect`; any other address (a debug
/// build pointed at a fake) gets its own entry, so live tokens are never read for or sent to another host.
pub struct KeyringStore {
    account: String,
}

impl KeyringStore {
    pub fn for_endpoints(endpoints: &Endpoints) -> Self {
        let account = if endpoints.is_live() {
            KEY_ACCOUNT.to_string()
        } else {
            format!(
                "{KEY_ACCOUNT}@{}",
                endpoints.base.origin().ascii_serialization()
            )
        };
        Self { account }
    }
}

impl Store for KeyringStore {
    fn load(&self) -> Result<Option<Stored>, String> {
        // Read from the keychain once per run, then from memory.
        match crate::keystore::store().read(&self.account) {
            Ok(Some(json)) => Ok(serde_json::from_str(&json).ok()),
            Ok(None) => Ok(None),
            Err(_) => Err("The system keychain could not be read.".into()),
        }
    }
    fn save(&self, value: &Stored) -> Result<(), String> {
        let json = serde_json::to_string(value).map_err(|_| "Could not encode the sign-in.")?;
        crate::keystore::store()
            .write(&self.account, &json)
            .map_err(|_| "The sign-in could not be saved to the system keychain.".to_string())
    }
    fn delete(&self) -> Result<(), String> {
        crate::keystore::store()
            .delete(&self.account)
            .map_err(|_| "The sign-in could not be removed from the system keychain.".to_string())
    }
}

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

fn random_b64(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf)
        .map_err(|_| "The system could not make a random value.".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

/// RFC 7636 S256: base64url(sha256(verifier)), no padding.
pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn same_secret(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |d, (x, y)| d | (x ^ y)) == 0
}

/// `application/x-www-form-urlencoded` body from pairs.
fn form_body(pairs: &[(&str, &str)]) -> String {
    let mut u = Url::parse("http://form.invalid/").expect("constant");
    u.query_pairs_mut().extend_pairs(pairs.iter().copied());
    u.query().unwrap_or("").to_string()
}

/// The URL the browser opens: the authorization request.
pub fn authorize_url(
    endpoint: &Url,
    client_id: &str,
    redirect: &str,
    challenge: &str,
    state: &str,
    resource: &Url,
) -> Url {
    let mut u = endpoint.clone();
    u.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", redirect)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", state)
        .append_pair("resource", resource.as_str());
    u
}

/// What the browser's request to the loopback listener asked for.
#[derive(Debug, PartialEq)]
pub struct CallbackRequest {
    pub method: String,
    pub path: String,
    pub query: HashMap<String, String>,
    pub host: Option<String>,
}

/// Parses the head of an HTTP request (request line and headers).
pub fn parse_request_head(head: &str) -> Option<CallbackRequest> {
    let mut lines = head.split("\r\n");
    let first = lines.next()?;
    let mut parts = first.split(' ');
    let method = parts.next()?.to_string();
    let target = parts.next()?;
    if !parts.next()?.starts_with("HTTP/") || !target.starts_with('/') {
        return None;
    }
    let url = Url::parse(&format!("http://loopback.invalid{target}")).ok()?;
    let mut host = None;
    for l in lines {
        if let Some((k, v)) = l.split_once(':')
            && k.eq_ignore_ascii_case("host")
        {
            host = Some(v.trim().to_string());
        }
    }
    Some(CallbackRequest {
        method,
        path: url.path().to_string(),
        query: url
            .query_pairs()
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect(),
        host,
    })
}

/// What a callback request means for a sign-in that expects `state` on `port`.
#[derive(Debug, PartialEq)]
pub enum CallbackVerdict {
    /// Not ours (another path or method, or a wrong Host): answered and ignored.
    Ignore(u16),
    /// A request that carries a different `state`, or none: answered 400 and ignored.
    BadState,
    /// The server (or the person) ended the sign-in.
    Denied(String),
    Code(String),
}

pub fn judge_callback(req: &CallbackRequest, port: u16, state: &str) -> CallbackVerdict {
    if req.method != "GET" {
        return CallbackVerdict::Ignore(405);
    }
    if req.path != "/callback" {
        return CallbackVerdict::Ignore(404);
    }
    // A page on the web cannot make the browser send this Host for another name (DNS rebinding).
    if let Some(h) = &req.host
        && h != &format!("127.0.0.1:{port}")
    {
        return CallbackVerdict::Ignore(400);
    }
    match req.query.get("state") {
        Some(s) if same_secret(s, state) => {}
        _ => return CallbackVerdict::BadState,
    }
    if let Some(err) = req.query.get("error") {
        let clean: String = err
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == ' ')
            .take(60)
            .collect();
        return CallbackVerdict::Denied(clean);
    }
    match req.query.get("code") {
        Some(c) if !c.is_empty() && c.len() <= 512 => CallbackVerdict::Code(c.clone()),
        _ => CallbackVerdict::BadState,
    }
}

/// Gives up on a reader that takes nothing: a sign-in never waits for one.
async fn respond(stream: &mut (impl AsyncWrite + Unpin), status: u16, page: Page) {
    let body = page.html();
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Error",
    };
    let msg = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-ancestors 'none'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let write = async {
        stream.write_all(msg.as_bytes()).await?;
        stream.shutdown().await
    };
    let _ = tokio::time::timeout(Duration::from_secs(3), write).await;
}

async fn read_head(stream: &mut TcpStream) -> Option<String> {
    let read = async {
        let mut buf = Vec::new();
        let mut tmp = [0u8; 1024];
        loop {
            let n = stream.read(&mut tmp).await.ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&tmp[..n]);
            if buf.windows(4).any(|w| w == b"\r\n\r\n") {
                return Some(String::from_utf8_lossy(&buf).into_owned());
            }
            if buf.len() > 8192 {
                return None;
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(3), read)
        .await
        .ok()
        .flatten()
}

/// The browser's tab, which waits to hear whether the app could finish the sign-in. One that is told nothing hears that it
/// could not.
struct Tab(Option<TcpStream>);

impl Tab {
    async fn show(mut self, page: Page) {
        if let Some(mut stream) = self.0.take() {
            respond(&mut stream, 200, page).await;
        }
    }

    /// The end of the sign-in, as the browser hears of it.
    async fn ends<T>(self, done: Result<T, String>) -> Result<T, String> {
        let page = if done.is_ok() {
            Page::Done
        } else {
            Page::Failed
        };
        self.show(page).await;
        done
    }
}

impl Drop for Tab {
    fn drop(&mut self) {
        if let Some(mut stream) = self.0.take()
            && let Ok(rt) = tokio::runtime::Handle::try_current()
        {
            rt.spawn(async move { respond(&mut stream, 200, Page::Failed).await });
        }
    }
}

enum CallbackFailure {
    Timeout,
    Cancelled,
    Other(String),
}

/// Takes connections until one is a valid callback (or the time is up). The listener is dropped on return.
async fn wait_for_callback(
    listener: TcpListener,
    state: &str,
    timeout: Duration,
    cancel: &mut tokio::sync::oneshot::Receiver<()>,
) -> Result<(String, Tab), CallbackFailure> {
    let port = listener
        .local_addr()
        .map_err(|_| CallbackFailure::Other("The sign-in listener failed.".into()))?
        .port();
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let accepted = tokio::select! {
            a = tokio::time::timeout_at(deadline, listener.accept()) => a,
            _ = &mut *cancel => return Err(CallbackFailure::Cancelled),
        };
        let (mut stream, _) = match accepted {
            Err(_) => return Err(CallbackFailure::Timeout),
            Ok(Err(_)) => {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
            Ok(Ok(c)) => c,
        };
        let Some(head) = read_head(&mut stream).await else {
            respond(&mut stream, 400, Page::Bad).await;
            continue;
        };
        let Some(req) = parse_request_head(&head) else {
            respond(&mut stream, 400, Page::Bad).await;
            continue;
        };
        match judge_callback(&req, port, state) {
            CallbackVerdict::Ignore(code) => respond(&mut stream, code, Page::Bad).await,
            CallbackVerdict::BadState => respond(&mut stream, 400, Page::Bad).await,
            CallbackVerdict::Denied(why) => {
                respond(&mut stream, 200, Page::Denied).await;
                let why = if why.is_empty() {
                    "access_denied".to_string()
                } else {
                    why
                };
                return Err(CallbackFailure::Other(format!(
                    "Editmamei ended the sign-in ({why})."
                )));
            }
            CallbackVerdict::Code(code) => {
                return Ok((code, Tab(Some(stream))));
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// What the window may send to Connect
// ---------------------------------------------------------------------------------------------

fn check_message(v: &Value) -> Result<(), String> {
    let Some(obj) = v.as_object() else {
        return Err("That request is not a valid MCP message.".into());
    };
    match obj.get("method") {
        Some(Value::String(m)) => match m.as_str() {
            "initialize" | "ping" | "tools/list" => Ok(()),
            n if n.starts_with("notifications/") => Ok(()),
            "tools/call" => {
                let name = v.pointer("/params/name").and_then(Value::as_str);
                match name {
                    Some(n) if ALLOWED_TOOLS.contains(&n) => Ok(()),
                    Some(n) => Err(format!(
                        "This app may not call \"{}\" on Editmamei Connect.",
                        n.chars().take(60).collect::<String>()
                    )),
                    None => Err("A tool call needs a tool name.".into()),
                }
            }
            other => Err(format!(
                "This app may not send \"{}\" to Editmamei Connect.",
                other.chars().take(60).collect::<String>()
            )),
        },
        Some(_) => Err("That request is not a valid MCP message.".into()),
        // A reply to something the server asked.
        None if obj.contains_key("id")
            && (obj.contains_key("result") || obj.contains_key("error")) =>
        {
            Ok(())
        }
        None => Err("That request is not a valid MCP message.".into()),
    }
}

/// The request rule: exactly the MCP endpoint, POST/GET/DELETE, and for a POST a JSON-RPC body whose
/// every `tools/call` is on the allowlist.
pub fn check_request(mcp: &Url, method: &str, url: &str, body: Option<&str>) -> Result<(), String> {
    let method = method.to_ascii_uppercase();
    if !matches!(method.as_str(), "POST" | "GET" | "DELETE") {
        return Err("That kind of request is not allowed.".into());
    }
    let parsed: Url = url
        .parse()
        .map_err(|_| "That address is not allowed.".to_string())?;
    if parsed.as_str() != mcp.as_str() {
        return Err("That address is not allowed.".into());
    }
    if method != "POST" {
        return match body {
            None | Some("") => Ok(()),
            Some(_) => Err("That request must not have a body.".into()),
        };
    }
    let body = body.ok_or("A POST request needs a body.")?;
    if body.len() > MAX_REQUEST_BODY {
        return Err("That request is too large.".into());
    }
    let v: Value =
        serde_json::from_str(body).map_err(|_| "The request body is not JSON.".to_string())?;
    match &v {
        Value::Array(items) if !items.is_empty() && items.len() <= 100 => {
            items.iter().try_for_each(check_message)
        }
        Value::Array(_) => Err("That request is not a valid MCP message.".into()),
        other => check_message(other),
    }
}

/// A download link must be one of Connect's own `/files/<32 hex>/<name>` routes (the rule the server's
/// own photos panel applies): this origin, no query, fragment or credentials.
pub fn check_download_url(endpoints: &Endpoints, raw: &str) -> Result<Url, String> {
    let bad = || "That is not a download link from Editmamei Connect.".to_string();
    if raw.len() > 600 {
        return Err(bad());
    }
    let url: Url = raw.parse().map_err(|_| bad())?;
    if !endpoints.same_origin(&url) || url.query().is_some() || url.fragment().is_some() {
        return Err(bad());
    }
    let mut segs = url.path().split('/');
    let (Some(""), Some("files"), Some(token), Some(name), None) = (
        segs.next(),
        segs.next(),
        segs.next(),
        segs.next(),
        segs.next(),
    ) else {
        return Err(bad());
    };
    let hex_ok = token.len() == 32
        && token
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    let name_ok = (1..=91).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if hex_ok && name_ok {
        Ok(url)
    } else {
        Err(bad())
    }
}

const RESERVED_NAMES: &[&str] = &[
    "con", "prn", "aux", "nul", "com0", "com1", "com2", "com3", "com4", "com5", "com6", "com7",
    "com8", "com9", "lpt0", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A safe local file name from a name the server gave: plain characters only, no leading dot, no
/// Windows device names, at most 100 characters, one of the export extensions.
pub fn sanitize_file_name(raw: &str) -> Result<String, String> {
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned = cleaned
        .trim_start_matches('.')
        .trim_end_matches(['.', ' '])
        .to_string();
    let (stem, ext) = match cleaned.rsplit_once('.') {
        Some((s, e)) if !s.is_empty() => (s.to_string(), e.to_ascii_lowercase()),
        _ => return Err("That photo has no usable file type.".into()),
    };
    if !DOWNLOAD_EXTENSIONS.contains(&ext.as_str()) {
        return Err("That file type is not one Editmamei Connect exports.".into());
    }
    let stem: String = stem
        .chars()
        .take(100usize.saturating_sub(ext.len() + 1))
        .collect();
    // Windows treats `CON.anything` as the device: the part before the first dot is what counts.
    let (first, rest) = match stem.split_once('.') {
        Some((f, r)) => (f.to_string(), Some(r.to_string())),
        None => (stem.clone(), None),
    };
    let first = if RESERVED_NAMES.contains(&first.to_ascii_lowercase().as_str()) {
        format!("{first}_")
    } else {
        first
    };
    Ok(match rest {
        Some(r) => format!("{first}.{r}.{ext}"),
        None => format!("{first}.{ext}"),
    })
}

/// Creates the file under `dir` without ever replacing one: `name.ext`, then `name-1.ext`, `name-2.ext`...
fn create_new_file(dir: &Path, name: &str) -> Result<(std::fs::File, PathBuf), String> {
    std::fs::create_dir_all(dir)
        .map_err(|_| "The downloads folder could not be made.".to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
    for n in 0..200 {
        let file = if n == 0 {
            name.to_string()
        } else {
            format!("{stem}-{n}.{ext}")
        };
        let path = dir.join(&file);
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&path) {
            Ok(f) => return Ok((f, path)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) => return Err("The photo could not be saved.".into()),
        }
    }
    Err("Too many photos with that name are already saved.".into())
}

// ---------------------------------------------------------------------------------------------
// The link
// ---------------------------------------------------------------------------------------------

#[derive(Serialize, Debug, PartialEq)]
pub struct Status {
    pub linked: bool,
    /// Why the link is not there when it ended on its own (never a secret).
    pub message: Option<String>,
    /// A sign-in from before the app had its own is stored: it can only be replaced or removed.
    pub old: bool,
}

#[derive(Serialize, Debug)]
pub struct HttpOut {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

#[derive(Clone)]
struct Discovery {
    authorization_endpoint: Url,
    token_endpoint: Url,
    revocation_endpoint: Option<Url>,
}

struct TokenReply {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u64,
}

enum RefreshFailure {
    /// The server refused it: the sign-in is over.
    Refused,
    /// The network or the server failed: nothing is changed.
    Unreachable,
}

struct Linking<'a>(&'a AtomicBool);
impl Drop for Linking<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

pub struct ConnectState {
    endpoints: Endpoints,
    store: Arc<dyn Store>,
    http: reqwest::Client,
    refresh_lock: tokio::sync::Mutex<()>,
    linking: AtomicBool,
    notice: Mutex<Option<String>>,
    discovery: Mutex<Option<Discovery>>,
    /// Ends the open sign-in (`connect_link_cancel`).
    cancel: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    /// Goes up when the sign-in is over or another one takes its place, in one step with the keychain (`hand_over`).
    era: tokio::sync::watch::Sender<u64>,
}

/// The sign-in there was when a piece of work began. It gives that person's tokens and never those of whoever signs in next.
pub(crate) struct SignIn<'a> {
    account: &'a ConnectState,
    era: u64,
    ended: tokio::sync::watch::Receiver<u64>,
}

impl SignIn<'_> {
    pub(crate) fn is_over(&self) -> bool {
        // Waits while the keychain changes hands, so a token read before this is of this sign-in when it is not over.
        *self.account.era.borrow() != self.era
    }

    /// Whether nobody is signed in with it any more. A keychain that could not be read says nothing about that.
    pub(crate) fn is_gone(&self) -> bool {
        self.is_over() || self.account.linked() == Some(false)
    }

    /// Ends once this sign-in is over.
    pub(crate) async fn over(&self) {
        if !self.is_over() {
            let _ = self.ended.clone().changed().await;
        }
    }

    /// Its number, for work that waits in the window.
    pub(crate) fn era(&self) -> u64 {
        self.era
    }

    fn mine(&self, token: Result<String, String>) -> Result<String, String> {
        if self.is_over() {
            return Err(SIGNED_OUT.to_string());
        }
        token
    }

    pub(crate) async fn access_token(&self) -> Result<String, String> {
        self.mine(self.account.access_token().await)
    }

    pub(crate) async fn refresh(&self, stale: &str) -> Result<String, String> {
        self.mine(self.account.refresh(Some(stale)).await)
    }

    pub(crate) fn account(&self) -> &ConnectState {
        self.account
    }
}

impl Default for ConnectState {
    fn default() -> Self {
        let endpoints = Endpoints::live();
        let store = Arc::new(KeyringStore::for_endpoints(&endpoints));
        Self::new(endpoints, store)
    }
}

fn status_of(store: &dyn Store, notice: Option<String>) -> Status {
    match store.load() {
        Ok(Some(s)) if s.has_tokens() && s.is_ours() => Status {
            linked: true,
            message: None,
            old: false,
        },
        Ok(Some(s)) if s.has_tokens() => Status {
            linked: false,
            message: Some(SIGN_IN_ONCE_MORE.to_string()),
            old: true,
        },
        Ok(_) => Status {
            linked: false,
            message: notice,
            old: false,
        },
        Err(e) => Status {
            linked: false,
            message: Some(e),
            old: false,
        },
    }
}

impl ConnectState {
    pub fn new(endpoints: Endpoints, store: Arc<dyn Store>) -> Self {
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("the network client builds");
        Self {
            endpoints,
            store,
            http,
            refresh_lock: tokio::sync::Mutex::new(()),
            linking: AtomicBool::new(false),
            notice: Mutex::new(None),
            discovery: Mutex::new(None),
            cancel: Mutex::new(None),
            era: tokio::sync::watch::Sender::new(0),
        }
    }

    /// The sign-in there is now, for one piece of work.
    pub(crate) fn sign_in(&self) -> SignIn<'_> {
        let era = *self.era.borrow();
        self.sign_in_of(era)
    }

    /// The sign-in with this number (`SignIn::era`), for work that waited. It may be over.
    pub(crate) fn sign_in_of(&self, era: u64) -> SignIn<'_> {
        SignIn {
            account: self,
            era,
            ended: self.era.subscribe(),
        }
    }

    /// Changes whose sign-in is kept. Work of the one before ends, and cannot read the new one.
    fn hand_over(&self, change: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        let mut done = Ok(());
        self.era.send_modify(|n| {
            *n += 1;
            done = change();
        });
        done
    }

    /// Ends the work that goes with the sign-in, before that is taken away.
    pub(crate) fn end_work(&self) {
        let _ = self.hand_over(|| Ok(()));
    }

    fn set_notice(&self, m: Option<&str>) {
        *self.notice.lock().unwrap() = m.map(str::to_string);
    }

    pub fn status(&self) -> Status {
        status_of(&*self.store, self.notice.lock().unwrap().clone())
    }

    /// Whether somebody is signed in. None when the keychain could not be read.
    pub(crate) fn linked(&self) -> Option<bool> {
        let kept = self.store.load().ok()?;
        Some(kept.is_some_and(|s| s.has_tokens() && s.is_ours()))
    }

    /// Ends the sign-in that is waiting for the browser, if there is one.
    pub fn cancel_link(&self) {
        if let Some(tx) = self.cancel.lock().unwrap().take() {
            let _ = tx.send(());
        }
    }

    /// Whether the server takes the authorization request (a client it does not know is answered 400).
    async fn authorize_accepted(&self, url: &Url) -> Result<bool, String> {
        let res = self
            .http
            .get(url.clone())
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| "Editmamei could not be reached.".to_string())?;
        Ok(res.status().as_u16() != 400)
    }

    async fn get_json(&self, url: &Url) -> Result<Value, String> {
        let bad = || "Editmamei Connect did not answer as expected.".to_string();
        let res = self
            .http
            .get(url.clone())
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| "Editmamei could not be reached.".to_string())?;
        if res.status().as_u16() != 200 {
            return Err(bad());
        }
        let bytes = read_capped(res, MAX_JSON).await?;
        serde_json::from_slice(&bytes).map_err(|_| bad())
    }

    async fn discover(&self) -> Result<Discovery, String> {
        if let Some(d) = self.discovery.lock().unwrap().clone() {
            return Ok(d);
        }
        let bad = || "Editmamei Connect's sign-in details are not as expected.".to_string();
        let mcp = self.endpoints.mcp();
        let resource = self
            .get_json(
                &self
                    .endpoints
                    .at("/.well-known/oauth-protected-resource/mcp"),
            )
            .await?;
        if resource
            .get("resource")
            .and_then(Value::as_str)
            .and_then(|r| r.parse::<Url>().ok())
            .as_ref()
            != Some(&mcp)
        {
            return Err(bad());
        }
        // The server must name an authorization server on its own origin: tokens go nowhere else.
        let issuer: Url = resource
            .get("authorization_servers")
            .and_then(Value::as_array)
            .and_then(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter_map(|s| s.parse::<Url>().ok())
                    .find(|u| self.endpoints.same_origin(u))
            })
            .ok_or_else(bad)?;
        let issuer_path = issuer.path().trim_end_matches('/');
        let meta = self
            .get_json(&self.endpoints.at(&format!(
                "/.well-known/oauth-authorization-server{issuer_path}"
            )))
            .await?;
        let endpoint = |key: &str| -> Option<Url> {
            meta.get(key)
                .and_then(Value::as_str)
                .and_then(|s| s.parse::<Url>().ok())
                .filter(|u| {
                    self.endpoints.same_origin(u) && u.query().is_none() && u.fragment().is_none()
                })
        };
        let lists = |key: &str, want: &str| -> bool {
            meta.get(key)
                .and_then(Value::as_array)
                .is_none_or(|a| a.iter().any(|v| v.as_str() == Some(want)))
        };
        if !lists("code_challenge_methods_supported", "S256")
            || !lists("token_endpoint_auth_methods_supported", "none")
        {
            return Err(bad());
        }
        let d = Discovery {
            authorization_endpoint: endpoint("authorization_endpoint").ok_or_else(bad)?,
            token_endpoint: endpoint("token_endpoint").ok_or_else(bad)?,
            revocation_endpoint: endpoint("revocation_endpoint"),
        };
        *self.discovery.lock().unwrap() = Some(d.clone());
        Ok(d)
    }

    /// One token request. A refusal (4xx) and a failure to get an answer are different outcomes.
    async fn token_request(
        &self,
        d: &Discovery,
        pairs: &[(&str, &str)],
    ) -> Result<TokenReply, RefreshFailure> {
        let res = self
            .http
            .post(d.token_endpoint.clone())
            .timeout(Duration::from_secs(20))
            .header("content-type", "application/x-www-form-urlencoded")
            .header("accept", "application/json")
            .body(form_body(pairs))
            .send()
            .await
            .map_err(|_| RefreshFailure::Unreachable)?;
        let status = res.status().as_u16();
        if (400..500).contains(&status) && status != 429 {
            return Err(RefreshFailure::Refused);
        }
        if status != 200 {
            return Err(RefreshFailure::Unreachable);
        }
        let bytes = read_capped(res, MAX_JSON)
            .await
            .map_err(|_| RefreshFailure::Unreachable)?;
        let v: Value = serde_json::from_slice(&bytes).map_err(|_| RefreshFailure::Unreachable)?;
        let access = v
            .get("access_token")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty());
        let bearer = v
            .get("token_type")
            .and_then(Value::as_str)
            .is_none_or(|t| t.eq_ignore_ascii_case("bearer"));
        let Some(access) = access.filter(|_| bearer) else {
            return Err(RefreshFailure::Unreachable);
        };
        Ok(TokenReply {
            access_token: access.to_string(),
            refresh_token: v
                .get("refresh_token")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            expires_in: v
                .get("expires_in")
                .and_then(Value::as_u64)
                .unwrap_or(3600)
                .clamp(60, 7 * 24 * 3600),
        })
    }

    /// Runs the sign-in. `open` shows the authorization URL in the browser.
    pub async fn link<F>(&self, open: F) -> Result<Status, String>
    where
        F: FnOnce(&str) -> Result<(), String>,
    {
        self.link_with(open, LINK_TIMEOUT).await
    }

    async fn link_with<F>(&self, open: F, timeout: Duration) -> Result<Status, String>
    where
        F: FnOnce(&str) -> Result<(), String>,
    {
        let (reply, tab) = self.authorize(open, timeout, &self.endpoints.mcp()).await?;
        tab.ends(self.keep(reply).await).await
    }

    /// The person is signed in with this from now on.
    async fn keep(&self, reply: TokenReply) -> Result<Status, String> {
        let replaced = {
            // Not while a refresh or an unlink is in flight: neither may write over a fresh sign-in, or the reverse.
            let _turn = self.refresh_lock.lock().await;
            let before = self.store.load().ok().flatten();
            let new = Stored {
                client_id: Some(CLIENT_ID.to_string()),
                access_token: Some(reply.access_token),
                refresh_token: reply.refresh_token,
                expires_at: Some(now_secs() + reply.expires_in),
            };
            self.hand_over(|| self.store.save(&new))?;
            before
        };
        // A sign-in under another client id is not used again: the server need not keep it.
        if let Some(old) = replaced.filter(|s| s.has_tokens() && !s.is_ours()) {
            let _ = tokio::time::timeout(Duration::from_secs(5), self.revoke(&old)).await;
        }
        self.set_notice(None);
        Ok(self.status())
    }

    /// A sign-in for one address of the server, used at once and never kept.
    pub async fn one_time_token<F>(&self, path: &str, open: F) -> Result<String, String>
    where
        F: FnOnce(&str) -> Result<(), String>,
    {
        let (reply, tab) = self
            .authorize(open, LINK_TIMEOUT, &self.endpoints.at(path))
            .await?;
        tab.show(Page::Done).await;
        Ok(reply.access_token)
    }

    pub fn origin(&self) -> String {
        self.endpoints.base.origin().ascii_serialization()
    }

    /// A request to one of the server's own paths, by an app part that adds its own proof. `?` and a query may follow the
    /// path. It follows no redirect.
    pub(crate) fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let (path, query) = match path.split_once('?') {
            Some((p, q)) => (p, Some(q)),
            None => (path, None),
        };
        let mut url = self.endpoints.at(path);
        url.set_query(query);
        self.http.request(method, url)
    }

    /// Posts JSON to one of the server's own paths. The status and what it answered (null when that was not JSON).
    pub async fn post_json(
        &self,
        path: &str,
        bearer: Option<&str>,
        body: &Value,
    ) -> Result<(u16, Value), String> {
        let mut req = self
            .http
            .post(self.endpoints.at(path))
            .timeout(Duration::from_secs(20))
            .json(body);
        if let Some(t) = bearer {
            req = req.bearer_auth(t);
        }
        let res = req
            .send()
            .await
            .map_err(|_| "Editmamei Connect could not be reached.".to_string())?;
        let status = res.status().as_u16();
        let bytes = read_capped(res, MAX_JSON).await?;
        Ok((
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        ))
    }

    /// The browser sign-in for `resource`. The tab is to be told how it ended.
    async fn authorize<F>(
        &self,
        open: F,
        timeout: Duration,
        resource: &Url,
    ) -> Result<(TokenReply, Tab), String>
    where
        F: FnOnce(&str) -> Result<(), String>,
    {
        if self.linking.swap(true, Ordering::SeqCst) {
            return Err(
                "A sign-in is already open. Finish it in your browser, or wait a few minutes."
                    .into(),
            );
        }
        let _guard = Linking(&self.linking);
        let d = self.discover().await?;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|_| "The sign-in could not listen on this computer.".to_string())?;
        let port = listener
            .local_addr()
            .map_err(|_| "The sign-in listener failed.".to_string())?
            .port();
        let redirect = format!("http://127.0.0.1:{port}/callback");

        let verifier = random_b64(32)?;
        let state = random_b64(32)?;
        let url = authorize_url(
            &d.authorization_endpoint,
            CLIENT_ID,
            &redirect,
            &pkce_challenge(&verifier),
            &state,
            resource,
        );
        if !self.authorize_accepted(&url).await? {
            return Err("Editmamei did not accept the sign-in request. Try again.".into());
        }

        let (cancel_tx, mut cancel_rx) = tokio::sync::oneshot::channel();
        *self.cancel.lock().unwrap() = Some(cancel_tx);
        let opened = open(url.as_str());
        if opened.is_err() {
            self.cancel.lock().unwrap().take();
        }
        opened?;
        let waited = wait_for_callback(listener, &state, timeout, &mut cancel_rx).await;
        self.cancel.lock().unwrap().take();
        let (code, tab) = match waited {
            Ok(x) => x,
            Err(CallbackFailure::Timeout) => {
                return Err("The sign-in was not finished within 5 minutes. Try again.".into());
            }
            Err(CallbackFailure::Cancelled) => return Err("The sign-in was canceled.".into()),
            Err(CallbackFailure::Other(m)) => return Err(m),
        };

        let reply = self
            .token_request(
                &d,
                &[
                    ("grant_type", "authorization_code"),
                    ("code", &code),
                    ("redirect_uri", &redirect),
                    ("client_id", CLIENT_ID),
                    ("code_verifier", &verifier),
                    ("resource", resource.as_str()),
                ],
            )
            .await
            .map_err(|f| match f {
                RefreshFailure::Refused => {
                    "Editmamei did not accept the sign-in. Try again.".to_string()
                }
                RefreshFailure::Unreachable => {
                    "Editmamei could not be reached to finish the sign-in.".to_string()
                }
            })?;
        Ok((reply, tab))
    }

    /// Revokes what the server holds (best effort, short timeouts) and deletes the keychain entry, even when the
    /// server cannot be reached. Waits for a refresh in flight, so it cannot write tokens back afterwards.
    pub async fn unlink(&self) -> Result<Status, String> {
        let _turn = self.refresh_lock.lock().await;
        let stored = self.store.load().ok().flatten();
        if let Some(s) = &stored {
            let _ = tokio::time::timeout(Duration::from_secs(12), self.revoke(s)).await;
        }
        self.hand_over(|| self.store.delete())?;
        self.set_notice(None);
        Ok(self.status())
    }

    async fn revoke(&self, s: &Stored) {
        let Some(client_id) = &s.client_id else {
            return;
        };
        let Ok(d) = self.discover().await else { return };
        let Some(endpoint) = d.revocation_endpoint else {
            return;
        };
        for (token, hint) in [
            (&s.refresh_token, "refresh_token"),
            (&s.access_token, "access_token"),
        ] {
            let Some(token) = token else { continue };
            let _ = self
                .http
                .post(endpoint.clone())
                .timeout(Duration::from_secs(8))
                .header("content-type", "application/x-www-form-urlencoded")
                .body(form_body(&[
                    ("token", token),
                    ("token_type_hint", hint),
                    ("client_id", client_id),
                ]))
                .send()
                .await;
        }
    }

    fn stored(&self) -> Result<Stored, String> {
        match self.store.load()? {
            Some(s) if s.has_tokens() && s.is_ours() => Ok(s),
            Some(s) if s.has_tokens() => Err(SIGN_IN_ONCE_MORE.to_string()),
            _ => Err(self
                .notice
                .lock()
                .unwrap()
                .clone()
                .unwrap_or_else(|| NOT_SIGNED_IN.to_string())),
        }
    }

    /// The access token to use now; refreshes first when it is about to end. Work gets it from its `SignIn`, so that it never
    /// has the token of whoever signed in since.
    async fn access_token(&self) -> Result<String, String> {
        let s = self.stored()?;
        if let (Some(at), Some(exp)) = (&s.access_token, s.expires_at)
            && exp > now_secs() + EXPIRY_SLACK
        {
            return Ok(at.clone());
        }
        self.refresh(None).await
    }

    /// Gets a new access token. One refresh at a time: a caller that waited finds the new token and uses it.
    /// `stale` is the token a 401 just refused. For `SignIn` only, as `access_token`.
    async fn refresh(&self, stale: Option<&str>) -> Result<String, String> {
        let _turn = self.refresh_lock.lock().await;
        let s = self.stored()?;
        if let Some(cur) = &s.access_token {
            let fresh_enough = s.expires_at.is_some_and(|e| e > now_secs() + EXPIRY_SLACK);
            match stale {
                Some(old) if old != cur => return Ok(cur.clone()),
                None if fresh_enough => return Ok(cur.clone()),
                _ => {}
            }
        }
        let Some(rt) = s.refresh_token.clone() else {
            return Err(self.sign_out());
        };
        let d = self.discover().await.map_err(|_| {
            "Editmamei could not be reached to renew the sign-in. Try again.".to_string()
        })?;
        match self
            .token_request(
                &d,
                &[
                    ("grant_type", "refresh_token"),
                    ("refresh_token", &rt),
                    ("client_id", CLIENT_ID),
                    ("resource", self.endpoints.mcp().as_str()),
                ],
            )
            .await
        {
            Ok(reply) => {
                self.store.save(&Stored {
                    client_id: Some(CLIENT_ID.to_string()),
                    access_token: Some(reply.access_token.clone()),
                    refresh_token: reply.refresh_token.or(Some(rt)),
                    expires_at: Some(now_secs() + reply.expires_in),
                })?;
                Ok(reply.access_token)
            }
            Err(RefreshFailure::Refused) => Err(self.sign_out()),
            Err(RefreshFailure::Unreachable) => {
                Err("Editmamei could not be reached to renew the sign-in. Try again.".into())
            }
        }
    }

    /// The server refused the refresh token: delete the entry and say so.
    fn sign_out(&self) -> String {
        let _ = self.hand_over(|| self.store.delete());
        self.set_notice(Some(SIGNED_OUT));
        SIGNED_OUT.to_string()
    }

    /// Whether the sign-in is with the live server (a debug build may point elsewhere).
    pub(crate) fn is_live(&self) -> bool {
        self.endpoints.is_live()
    }

    /// The sign-in with this number, or else the one there is now.
    pub(crate) fn sign_in_or_now(&self, era: Option<u64>) -> SignIn<'_> {
        era.map_or_else(|| self.sign_in(), |n| self.sign_in_of(n))
    }

    /// One request to the MCP endpoint, checked first, with the bearer token added and one refresh on a 401. `era` is of the
    /// sign-in it is for, if that may be over by now.
    pub async fn proxy(
        &self,
        era: Option<u64>,
        method: &str,
        url: &str,
        headers: &[(String, String)],
        body: Option<&str>,
    ) -> Result<HttpOut, String> {
        let mcp = self.endpoints.mcp();
        check_request(&mcp, method, url, body)?;
        let method_up = method.to_ascii_uppercase();
        let account = self.sign_in_or_now(era);
        let mut token = account.access_token().await?;
        let mut retried = false;
        loop {
            let mut req = self
                .http
                .request(
                    reqwest::Method::from_bytes(method_up.as_bytes())
                        .map_err(|_| "Bad method.".to_string())?,
                    mcp.clone(),
                )
                .timeout(Duration::from_secs(if method_up == "POST" {
                    120
                } else {
                    15
                }))
                .bearer_auth(&token);
            for (k, v) in headers {
                if FORWARD_REQUEST_HEADERS.contains(&k.to_ascii_lowercase().as_str())
                    && v.len() <= 1000
                {
                    req = req.header(k.as_str(), v.as_str());
                }
            }
            if let Some(b) = body.filter(|_| method_up == "POST") {
                req = req.body(b.to_string());
            }
            let res = req
                .send()
                .await
                .map_err(|_| "Editmamei could not be reached.".to_string())?;
            if res.status().as_u16() == 401 && !retried {
                retried = true;
                token = account.refresh(&token).await?;
                continue;
            }
            let status = res.status().as_u16();
            let headers: Vec<(String, String)> = RETURN_RESPONSE_HEADERS
                .iter()
                .filter_map(|h| {
                    res.headers()
                        .get(*h)
                        .and_then(|v| v.to_str().ok())
                        .map(|v| ((*h).to_string(), v.to_string()))
                })
                .collect();
            let bytes = read_capped(res, MAX_RESPONSE_BODY).await?;
            return Ok(HttpOut {
                status,
                headers,
                body: String::from_utf8_lossy(&bytes).into_owned(),
            });
        }
    }

    /// Streams one of Connect's own download links into `dir`. `max` is the size cap in bytes. The link needs no token, so nothing
    /// but this keeps it from work whose sign-in (`era`) is over.
    pub async fn download(
        &self,
        era: Option<u64>,
        raw_url: &str,
        dir: &Path,
        max: u64,
    ) -> Result<PathBuf, String> {
        if self.sign_in_or_now(era).is_over() {
            return Err(SIGNED_OUT.to_string());
        }
        let url = check_download_url(&self.endpoints, raw_url)?;
        let name = sanitize_file_name(url.path().rsplit('/').next().unwrap_or(""))?;
        let res = self
            .http
            .get(url)
            .timeout(Duration::from_secs(900))
            .send()
            .await
            .map_err(|_| "Editmamei could not be reached.".to_string())?;
        match res.status().as_u16() {
            200 => {}
            404 | 410 => {
                return Err("That download has expired. Export the photo again.".into());
            }
            _ => return Err("Editmamei Connect did not send the photo.".into()),
        }
        if res.content_length().is_some_and(|l| l > max) {
            return Err("That photo is larger than this app will download.".into());
        }
        let (mut file, path) = create_new_file(dir, &name)?;
        let mut size: u64 = 0;
        let mut stream = res.bytes_stream();
        let result: Result<(), String> = async {
            while let Some(chunk) = stream.next().await {
                let chunk = chunk.map_err(|_| "The download was interrupted.".to_string())?;
                size += chunk.len() as u64;
                if size > max {
                    return Err("That photo is larger than this app will download.".to_string());
                }
                file.write_all(&chunk)
                    .map_err(|_| "The photo could not be saved.".to_string())?;
            }
            file.flush()
                .map_err(|_| "The photo could not be saved.".to_string())
        }
        .await;
        drop(file);
        match result {
            Ok(()) => Ok(path),
            Err(e) => {
                let _ = std::fs::remove_file(&path);
                Err(e)
            }
        }
    }
}

async fn read_capped(res: reqwest::Response, max: usize) -> Result<Vec<u8>, String> {
    if res.content_length().is_some_and(|l| l > max as u64) {
        return Err("Editmamei Connect sent more than this app accepts.".into());
    }
    let mut out = Vec::new();
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "Editmamei Connect stopped answering.".to_string())?;
        if out.len() + chunk.len() > max {
            return Err("Editmamei Connect sent more than this app accepts.".into());
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

#[tauri::command]
pub async fn connect_status(state: State<'_, ConnectState>) -> Result<Status, AppError> {
    // The keychain read happens off the async runtime's threads.
    let store = state.store.clone();
    let notice = state.notice.lock().unwrap().clone();
    tokio::task::spawn_blocking(move || status_of(&*store, notice))
        .await
        .map_err(|_| AppError::from("The sign-in state could not be read."))
}

#[tauri::command]
pub fn connect_link_cancel(state: State<'_, ConnectState>) {
    state.cancel_link();
}

/// Shows a sign-in page in the browser.
pub fn open_sign_in(url: &str) -> Result<(), String> {
    let ok = url.starts_with("https://") || url.starts_with("http://127.0.0.1");
    if !ok {
        return Err("The sign-in address is not acceptable.".to_string());
    }
    // Debug builds only: a test signs in from a browser it drives, and reads the address here.
    #[cfg(debug_assertions)]
    if let Some(p) = std::env::var_os("EDITMAMEI_SIGN_IN_FILE") {
        return std::fs::write(p, url).map_err(|_| "The address could not be written.".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>)
        .map_err(|_| "The browser could not be opened.".to_string())
}

#[tauri::command]
pub async fn connect_link(
    app: AppHandle,
    state: State<'_, ConnectState>,
) -> Result<Status, AppError> {
    let done = state.link(open_sign_in).await?;
    // From the browser back to the app. Where Windows does not allow that, its button in the taskbar flashes.
    crate::show_main(&app);
    Ok(done)
}

#[tauri::command]
pub async fn connect_http(
    state: State<'_, ConnectState>,
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    era: Option<u64>,
) -> Result<HttpOut, AppError> {
    state
        .proxy(era, &method, &url, &headers, body.as_deref())
        .await
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn connect_download(
    app: AppHandle,
    state: State<'_, ConnectState>,
    url: String,
    era: Option<u64>,
) -> Result<String, AppError> {
    let home = app
        .path()
        .home_dir()
        .map_err(|_| "Your home folder could not be found.".to_string())?;
    let dir = home.join(".editmamei").join("connect");
    let path = state.download(era, &url, &dir, MAX_DOWNLOAD).await?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
pub(crate) mod tests;

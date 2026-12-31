//! Unit tests, and the full link flow against a local fake of Editmamei Connect (discovery,
//! authorize redirect, token, refresh, revoke, an MCP endpoint answering `my_photos`, and a `/files/` download).
//! The fake's address goes in through `Endpoints::new`; no environment variable is involved.

use super::*;
use std::collections::HashMap;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

// ---------------------------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------------------------

fn live() -> Endpoints {
    Endpoints::new("https://connect.editmamei.com").unwrap()
}

#[test]
fn pkce_matches_the_rfc_7636_example() {
    assert_eq!(
        pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
}

#[test]
fn random_values_are_url_safe_and_differ() {
    let a = random_b64(32).unwrap();
    let b = random_b64(32).unwrap();
    assert_ne!(a, b);
    assert_eq!(a.len(), 43);
    assert!(
        a.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    );
}

#[test]
fn the_authorize_url_carries_pkce_state_and_the_resource() {
    let ep = live();
    let end: Url = "https://connect.editmamei.com/authorize".parse().unwrap();
    let u = authorize_url(
        &end,
        "cid",
        "http://127.0.0.1:5555/callback",
        "chal",
        "st",
        &ep.mcp(),
    );
    let q: HashMap<_, _> = u.query_pairs().into_owned().collect();
    assert_eq!(q["response_type"], "code");
    assert_eq!(q["code_challenge_method"], "S256");
    assert_eq!(q["code_challenge"], "chal");
    assert_eq!(q["state"], "st");
    assert_eq!(q["client_id"], "cid");
    assert_eq!(q["redirect_uri"], "http://127.0.0.1:5555/callback");
    assert_eq!(q["resource"], "https://connect.editmamei.com/mcp");
}

#[test]
fn endpoints_accept_https_or_loopback_http_only() {
    assert!(Endpoints::new("https://connect.editmamei.com/").is_ok());
    assert!(Endpoints::new("http://127.0.0.1:8080").is_ok());
    assert!(Endpoints::new("http://connect.editmamei.com").is_err());
    assert!(Endpoints::new("https://user:pw@connect.editmamei.com").is_err());
    assert!(Endpoints::new("https://connect.editmamei.com/x").is_err());
    assert!(Endpoints::new("https://connect.editmamei.com?a=1").is_err());
    assert!(Endpoints::new("nonsense").is_err());
}

fn head(line: &str, host: &str) -> CallbackRequest {
    parse_request_head(&format!("{line}\r\nHost: {host}\r\nAccept: */*\r\n\r\n")).unwrap()
}

#[test]
fn callback_requests_parse_and_are_judged() {
    let r = head(
        "GET /callback?code=abc%20d&state=S1 HTTP/1.1",
        "127.0.0.1:4000",
    );
    assert_eq!(r.path, "/callback");
    assert_eq!(r.query["code"], "abc d");
    assert_eq!(
        judge_callback(&r, 4000, "S1"),
        CallbackVerdict::Code("abc d".into())
    );
    // wrong state, missing state
    assert_eq!(judge_callback(&r, 4000, "other"), CallbackVerdict::BadState);
    let r = head("GET /callback?code=abc HTTP/1.1", "127.0.0.1:4000");
    assert_eq!(judge_callback(&r, 4000, "S1"), CallbackVerdict::BadState);
    // another path, another method, another Host
    let r = head("GET /favicon.ico HTTP/1.1", "127.0.0.1:4000");
    assert_eq!(judge_callback(&r, 4000, "S1"), CallbackVerdict::Ignore(404));
    let r = head("POST /callback?code=a&state=S1 HTTP/1.1", "127.0.0.1:4000");
    assert_eq!(judge_callback(&r, 4000, "S1"), CallbackVerdict::Ignore(405));
    let r = head(
        "GET /callback?code=a&state=S1 HTTP/1.1",
        "evil.example:4000",
    );
    assert_eq!(judge_callback(&r, 4000, "S1"), CallbackVerdict::Ignore(400));
    // the server's refusal, with the right state; the text is reduced to plain characters
    let r = head(
        "GET /callback?error=access_denied%3Cb%3E&state=S1 HTTP/1.1",
        "127.0.0.1:4000",
    );
    assert_eq!(
        judge_callback(&r, 4000, "S1"),
        CallbackVerdict::Denied("access_deniedb".into())
    );
    // an error with the wrong state is not believed
    assert_eq!(judge_callback(&r, 4000, "S2"), CallbackVerdict::BadState);
    // garbage
    assert!(parse_request_head("nonsense").is_none());
    assert!(parse_request_head("GET http://x/ HTTP/1.1\r\n\r\n").is_none());
}

fn mcp() -> Url {
    live().mcp()
}
const MCP: &str = "https://connect.editmamei.com/mcp";

fn call(name: &str) -> String {
    serde_json::json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":{}}}).to_string()
}

#[test]
fn the_request_rule_allows_my_photos_and_the_protocol_messages() {
    assert!(check_request(&mcp(), "POST", MCP, Some(&call("my_photos"))).is_ok());
    for m in [
        "initialize",
        "tools/list",
        "ping",
        "notifications/initialized",
    ] {
        let body = serde_json::json!({"jsonrpc":"2.0","id":2,"method":m}).to_string();
        assert!(
            check_request(&mcp(), "POST", MCP, Some(&body)).is_ok(),
            "{m}"
        );
    }
    let reply = serde_json::json!({"jsonrpc":"2.0","id":3,"result":{}}).to_string();
    assert!(check_request(&mcp(), "POST", MCP, Some(&reply)).is_ok());
    assert!(check_request(&mcp(), "GET", MCP, None).is_ok());
    assert!(check_request(&mcp(), "delete", MCP, None).is_ok());
}

#[test]
fn the_request_rule_refuses_billable_tools_other_methods_and_other_addresses() {
    // billable or editing tools
    for t in [
        "export_photo",
        "open_photo",
        "my_looks",
        "request_upload",
        "MY_PHOTOS",
        "my_photos ",
        "",
    ] {
        assert!(
            check_request(&mcp(), "POST", MCP, Some(&call(t))).is_err(),
            "{t:?}"
        );
    }
    // a tool call with no name, or a name that is not text
    let no_name =
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{}}).to_string();
    assert!(check_request(&mcp(), "POST", MCP, Some(&no_name)).is_err());
    let num = serde_json::json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":7}})
        .to_string();
    assert!(check_request(&mcp(), "POST", MCP, Some(&num)).is_err());
    // a batch hides nothing
    let batch = format!("[{},{}]", call("my_photos"), call("export_photo"));
    assert!(check_request(&mcp(), "POST", MCP, Some(&batch)).is_err());
    assert!(check_request(&mcp(), "POST", MCP, Some("[]")).is_err());
    // other protocol methods
    for m in [
        "resources/read",
        "prompts/get",
        "completion/complete",
        "tasks/get",
    ] {
        let body = serde_json::json!({"jsonrpc":"2.0","id":2,"method":m}).to_string();
        assert!(
            check_request(&mcp(), "POST", MCP, Some(&body)).is_err(),
            "{m}"
        );
    }
    // methods, bodies
    assert!(check_request(&mcp(), "PUT", MCP, Some("{}")).is_err());
    assert!(check_request(&mcp(), "POST", MCP, None).is_err());
    assert!(check_request(&mcp(), "POST", MCP, Some("not json")).is_err());
    assert!(check_request(&mcp(), "GET", MCP, Some("{}")).is_err());
    // addresses: other origin, path, query, scheme, credentials, fragment, port
    for u in [
        "https://evil.example/mcp",
        "https://connect.editmamei.com/",
        "https://connect.editmamei.com/mcp/",
        "https://connect.editmamei.com/mcp?x=1",
        "https://connect.editmamei.com/mcp#f",
        "http://connect.editmamei.com/mcp",
        "https://connect.editmamei.com:8443/mcp",
        "https://user@connect.editmamei.com/mcp",
        "https://connect.editmamei.com.evil.example/mcp",
        "https://connect.editmamei.com/files/x",
        "/mcp",
        "",
    ] {
        assert!(
            check_request(&mcp(), "POST", u, Some(&call("my_photos"))).is_err(),
            "{u:?}"
        );
    }
}

const TOKEN: &str = "0123456789abcdef0123456789abcdef";

#[test]
fn the_download_rule_matches_the_server_panels() {
    let ep = live();
    let ok = format!("https://connect.editmamei.com/files/{TOKEN}/edited-1.jpg");
    assert!(check_download_url(&ep, &ok).is_ok());
    for bad in [
        format!("https://connect.editmamei.com/files/{TOKEN}/edited.jpg?x=1"),
        format!("https://connect.editmamei.com/files/{TOKEN}/edited.jpg#f"),
        format!("https://evil.example/files/{TOKEN}/edited.jpg"),
        format!("http://connect.editmamei.com/files/{TOKEN}/edited.jpg"),
        format!("https://user:pw@connect.editmamei.com/files/{TOKEN}/edited.jpg"),
        format!("https://connect.editmamei.com:444/files/{TOKEN}/edited.jpg"),
        format!("https://connect.editmamei.com/v/{TOKEN}/edited.jpg"),
        format!("https://connect.editmamei.com/files/{TOKEN}/sub/edited.jpg"),
        format!("https://connect.editmamei.com/files/{TOKEN}/.hidden"),
        format!("https://connect.editmamei.com/files/{TOKEN}/a%2fb.jpg"),
        format!(
            "https://connect.editmamei.com/files/{}/edited.jpg",
            "ABCDEF0123456789ABCDEF0123456789"
        ),
        "https://connect.editmamei.com/files/short/edited.jpg".to_string(),
        format!("https://connect.editmamei.com/files/{TOKEN}/"),
        "https://connect.editmamei.com/files".to_string(),
        format!(
            "https://connect.editmamei.com/files/{TOKEN}/{}.jpg",
            "a".repeat(100)
        ),
        "not a url".to_string(),
        String::new(),
    ] {
        assert!(check_download_url(&ep, &bad).is_err(), "{bad}");
    }
}

#[test]
fn file_names_are_made_plain_and_safe() {
    assert_eq!(sanitize_file_name("edited-1.JPG").unwrap(), "edited-1.jpg");
    assert_eq!(sanitize_file_name("a b&c.png").unwrap(), "a_b_c.png");
    assert_eq!(
        sanitize_file_name("..\\..\\win.ini.png").unwrap(),
        "win.ini.png"
    );
    assert_eq!(sanitize_file_name("dir/evil.tif").unwrap(), "evil.tif");
    assert_eq!(sanitize_file_name(".hidden.jpg").unwrap(), "hidden.jpg");
    assert_eq!(sanitize_file_name("CON.jpg").unwrap(), "CON_.jpg");
    assert_eq!(sanitize_file_name("nul.png").unwrap(), "nul_.png");
    assert_eq!(sanitize_file_name("con.tar.jpg").unwrap(), "con_.tar.jpg");
    assert_eq!(sanitize_file_name("COM0.jpg").unwrap(), "COM0_.jpg");
    assert_eq!(
        sanitize_file_name("lpt0.final.png").unwrap(),
        "lpt0_.final.png"
    );
    assert_eq!(sanitize_file_name("COM\u{b9}.jpg").unwrap(), "COM_.jpg");
    assert_eq!(sanitize_file_name("console.jpg").unwrap(), "console.jpg");
    assert_eq!(
        sanitize_file_name(&format!("{}.psd", "x".repeat(300)))
            .unwrap()
            .len(),
        100
    );
    for bad in [
        "",
        "noext",
        "run.exe",
        "x.jsx",
        "x.jpg.exe",
        ".jpg",
        "trailing.",
        "file.jpg ",
    ] {
        assert!(sanitize_file_name(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn files_are_never_overwritten() {
    let dir = std::env::temp_dir().join(format!("editmamei-connect-names-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (_, a) = create_new_file(&dir, "p.jpg").unwrap();
    let (_, b) = create_new_file(&dir, "p.jpg").unwrap();
    let (_, c) = create_new_file(&dir, "p.jpg").unwrap();
    assert_eq!(
        [a, b, c].map(|p| p.file_name().unwrap().to_string_lossy().into_owned()),
        ["p.jpg", "p-1.jpg", "p-2.jpg"]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_stored_value_never_prints_and_round_trips() {
    let s = Stored {
        client_id: Some("c".into()),
        access_token: Some("a".into()),
        refresh_token: Some("r".into()),
        expires_at: Some(5),
    };
    let back: Stored = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    assert!(back == s);
    let only_client: Stored = serde_json::from_str(r#"{"client_id":"c"}"#).unwrap();
    assert!(!only_client.has_tokens());
}

// ---------------------------------------------------------------------------------------------
// A fake Editmamei Connect
// ---------------------------------------------------------------------------------------------

struct Req {
    method: String,
    target: String,
    headers: HashMap<String, String>,
    body: String,
}
struct Resp {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}
fn json_resp(status: u16, v: serde_json::Value) -> Resp {
    Resp {
        status,
        headers: vec![("content-type".into(), "application/json".into())],
        body: v.to_string().into_bytes(),
    }
}

#[derive(Default)]
pub(crate) struct FakeState {
    challenge: String,
    redirect: String,
    state: String,
    n: u32,
    pub(crate) access: String,
    refresh: String,
    expires_in: u64,
    refresh_calls: u32,
    reject_refresh: bool,
    revoked: Vec<String>,
    tool_calls: Vec<String>,
    mcp_auth: Vec<String>,
    file_size: usize,
    file_auth: Vec<bool>,
    evil_meta: bool,
    token_delay_ms: u64,
    /// Signalled when a token request arrives, so a test can act while it is in flight.
    token_started: Arc<tokio::sync::Notify>,
    redirect_to: Option<String>,
    ai_delay_ms: u64,
    /// Signalled when an Editmamei AI request arrives.
    ai_started: Arc<tokio::sync::Notify>,
    /// The sign-in each Editmamei AI request came with, and the version it named.
    pub(crate) ai_auth: Vec<String>,
    pub(crate) ai_app: Vec<String>,
    /// The route of each.
    pub(crate) ai_paths: Vec<String>,
    /// The model each request named; empty when it named none.
    pub(crate) ai_models: Vec<String>,
    /// What Editmamei AI refuses every request with.
    pub(crate) ai_refusal: Option<(u16, serde_json::Value)>,
    /// What it says that the plan has. None: it has no such address.
    pub(crate) included: Option<(u16, serde_json::Value)>,
    /// What it answers about the Pro license. None: it has no such address.
    pub(crate) pro: Option<(u16, serde_json::Value)>,
    /// The sign-in each question about it came with.
    pub(crate) pro_asked: Vec<String>,
    /// What each said after the `?`.
    pub(crate) pro_queries: Vec<String>,
    pub(crate) pro_delay_ms: u64,
    /// Signalled when such a question arrives.
    pub(crate) pro_started: Arc<tokio::sync::Notify>,
    /// How it answers a computer that is to be added. None: it has no such address.
    pub(crate) devices: Option<(u16, serde_json::Value)>,
    /// The sign-in each of those came with.
    pub(crate) devices_auth: Vec<String>,
    /// What each of them said.
    pub(crate) devices_said: Vec<serde_json::Value>,
    refuse_code: bool,
    /// Another person signs in to this app while its next request is here.
    changes_hands: Option<Arc<ConnectState>>,
}

pub(crate) struct Fake {
    pub(crate) base: String,
    pub(crate) state: Arc<Mutex<FakeState>>,
    task: tokio::task::JoinHandle<()>,
}

impl Fake {
    /// The sign-in in `store` has run out, and renewing it takes `ms`. The signal fires when the renewal arrives.
    pub(crate) fn slow_renewal(&self, store: &MemStore, ms: u64) -> Arc<tokio::sync::Notify> {
        store.0.lock().unwrap().as_mut().unwrap().expires_at = Some(0);
        let mut s = self.state.lock().unwrap();
        s.token_delay_ms = ms;
        // The sign-in also asked for a token; start from a fresh signal.
        s.token_started = Arc::default();
        s.token_started.clone()
    }

    /// The server takes no renewal of the sign-in any more.
    pub(crate) fn end_sign_in(&self) {
        self.state.lock().unwrap().reject_refresh = true;
    }

    /// Editmamei AI takes `ms` to answer. The signal fires when a request arrives.
    pub(crate) fn slow_answer(&self, ms: u64) -> Arc<tokio::sync::Notify> {
        let mut s = self.state.lock().unwrap();
        s.ai_delay_ms = ms;
        s.ai_started.clone()
    }
}

impl Drop for Fake {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn query_of(s: &str) -> HashMap<String, String> {
    Url::parse(&format!("http://x/?{s}"))
        .unwrap()
        .query_pairs()
        .into_owned()
        .collect()
}

fn handle(base: &str, st: &Mutex<FakeState>, r: Req) -> Resp {
    let (path, query) = r.target.split_once('?').unwrap_or((&r.target, ""));
    let mut s = st.lock().unwrap();
    if (path == "/mcp" || path.starts_with("/v1/") || path.starts_with("/desktop/"))
        && let Some(app) = s.changes_hands.take()
    {
        someone_else(&app, "theirs");
    }
    let issue = |s: &mut FakeState| {
        s.n += 1;
        s.access = format!("at{}", s.n);
        s.refresh = format!("rt{}", s.n);
        json_resp(
            200,
            serde_json::json!({"access_token": s.access, "token_type":"Bearer", "expires_in": s.expires_in, "refresh_token": s.refresh, "scope": ""}),
        )
    };
    match (r.method.as_str(), path) {
        ("GET", "/.well-known/oauth-protected-resource/mcp") => json_resp(
            200,
            serde_json::json!({"resource": format!("{base}/mcp"), "authorization_servers": [format!("{base}/")], "resource_name":"Fake"}),
        ),
        ("GET", "/.well-known/oauth-authorization-server") => json_resp(
            200,
            serde_json::json!({
                "issuer": format!("{base}/"),
                "authorization_endpoint": format!("{base}/authorize"),
                "token_endpoint": if s.evil_meta { "https://evil.example/token".to_string() } else { format!("{base}/token") },
                "revocation_endpoint": format!("{base}/revoke"),
                "response_types_supported": ["code"],
                "code_challenge_methods_supported": ["S256"],
                "token_endpoint_auth_methods_supported": ["client_secret_post", "none"],
                "grant_types_supported": ["authorization_code", "refresh_token"],
            }),
        ),
        ("GET", "/authorize") => {
            let q = query_of(query);
            if q.get("client_id").map(String::as_str) != Some(CLIENT_ID)
                || q.get("response_type").map(String::as_str) != Some("code")
                || q.get("code_challenge_method").map(String::as_str) != Some("S256")
            {
                return Resp {
                    status: 400,
                    headers: vec![],
                    body: b"bad authorize".to_vec(),
                };
            }
            s.challenge = q["code_challenge"].clone();
            s.redirect = q["redirect_uri"].clone();
            s.state = q["state"].clone();
            Resp {
                status: 302,
                headers: vec![(
                    "location".into(),
                    format!("{}?code=code1&state={}", s.redirect, s.state),
                )],
                body: vec![],
            }
        }
        ("POST", "/token") => {
            let f = query_of(&r.body);
            if f.get("client_id").map(String::as_str) != Some(CLIENT_ID) {
                return json_resp(400, serde_json::json!({"error":"invalid_client"}));
            }
            match f.get("grant_type").map(String::as_str) {
                Some("authorization_code") => {
                    let ok = !s.refuse_code
                        && f.get("code").map(String::as_str) == Some("code1")
                        && f.get("redirect_uri") == Some(&s.redirect)
                        && pkce_challenge(f.get("code_verifier").map(String::as_str).unwrap_or(""))
                            == s.challenge;
                    if !ok {
                        return json_resp(400, serde_json::json!({"error":"invalid_grant"}));
                    }
                    issue(&mut s)
                }
                Some("refresh_token") => {
                    s.refresh_calls += 1;
                    if s.reject_refresh || f.get("refresh_token") != Some(&s.refresh) {
                        return json_resp(400, serde_json::json!({"error":"invalid_grant"}));
                    }
                    issue(&mut s)
                }
                _ => json_resp(400, serde_json::json!({"error":"unsupported_grant_type"})),
            }
        }
        ("POST", "/revoke") => {
            let f = query_of(&r.body);
            s.revoked.push(f.get("token").cloned().unwrap_or_default());
            json_resp(200, serde_json::json!({}))
        }
        ("POST", "/mcp") => {
            let auth = r.headers.get("authorization").cloned().unwrap_or_default();
            s.mcp_auth.push(auth.clone());
            if let Some(to) = &s.redirect_to {
                return Resp {
                    status: 302,
                    headers: vec![("location".into(), format!("{to}/mcp"))],
                    body: vec![],
                };
            }
            if auth != format!("Bearer {}", s.access) {
                return Resp {
                    status: 401,
                    headers: vec![("content-type".into(), "application/json".into())],
                    body: br#"{"error":"invalid_token"}"#.to_vec(),
                };
            }
            let v: serde_json::Value = serde_json::from_str(&r.body).unwrap();
            let id = v["id"].clone();
            match v["method"].as_str() {
                Some("initialize") => Resp {
                    status: 200,
                    headers: vec![
                        ("content-type".into(), "application/json".into()),
                        ("mcp-session-id".into(), "sess-1".into()),
                    ],
                    body: serde_json::json!({"jsonrpc":"2.0","id":id,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"fake","version":"1"}}}).to_string().into_bytes(),
                },
                Some("tools/call") => {
                    let name = v["params"]["name"].as_str().unwrap_or("").to_string();
                    s.tool_calls.push(name);
                    let mut resp = json_resp(
                        200,
                        serde_json::json!({"jsonrpc":"2.0","id":id,"result":{"content":[{"type":"text","text":"1 photo"}],
                            "structuredContent":{"uploads":[],"downloads":[{"name":"edited.jpg","url":format!("{base}/files/{TOKEN}/edited.jpg"),"expires_at":"2026-12-01T00:00:00Z"}]}}}),
                    );
                    resp.headers.push(("set-cookie".into(), "sid=1".into()));
                    resp.headers.push(("www-authenticate".into(), "Bearer realm=x".into()));
                    resp.headers.push(("mcp-protocol-version".into(), "2025-06-18".into()));
                    resp
                }
                _ => Resp { status: 202, headers: vec![], body: vec![] },
            }
        }
        ("GET", "/v1/credits" | "/v1/models")
        | ("POST", "/v1/chat/completions" | "/v1/messages" | "/v1/responses") => {
            let auth = r.headers.get("authorization").cloned().unwrap_or_default();
            s.ai_auth.push(auth.clone());
            s.ai_paths.push(path.to_string());
            s.ai_models.push(
                r.headers
                    .get("x-editmamei-model")
                    .cloned()
                    .unwrap_or_default(),
            );
            s.ai_app.push(
                r.headers
                    .get("x-editmamei-app")
                    .cloned()
                    .unwrap_or_default(),
            );
            if auth != format!("Bearer {}", s.access) {
                return json_resp(401, serde_json::json!({"error": {"code": "signed_out"}}));
            }
            if let Some((status, body)) = &s.ai_refusal {
                return json_resp(*status, body.clone());
            }
            let mut resp = json_resp(200, serde_json::json!({"credits_left": 41.5}));
            resp.headers
                .push(("x-editmamei-credits-left".into(), "41.5".into()));
            resp
        }
        ("POST", "/desktop/devices") if s.devices.is_some() => {
            s.devices_auth
                .push(r.headers.get("authorization").cloned().unwrap_or_default());
            s.devices_said
                .push(serde_json::from_str(&r.body).unwrap_or_default());
            let (status, body) = s.devices.clone().unwrap();
            json_resp(status, body)
        }
        ("GET", "/desktop/included") if s.included.is_some() => {
            let (status, body) = s.included.clone().unwrap();
            match r.headers.get("authorization") {
                Some(a) if *a == format!("Bearer {}", s.access) => json_resp(status, body),
                _ => json_resp(401, serde_json::json!({"error": "invalid_token"})),
            }
        }
        ("POST", "/desktop/pro") if s.pro.is_some() => {
            let (status, body) = s.pro.clone().unwrap();
            let auth = r.headers.get("authorization").cloned().unwrap_or_default();
            s.pro_asked.push(auth.clone());
            s.pro_queries.push(query.to_string());
            if auth != format!("Bearer {}", s.access) {
                return json_resp(401, serde_json::json!({"error": "invalid_token"}));
            }
            json_resp(status, body)
        }
        ("GET", p) if p == format!("/files/{TOKEN}/edited.jpg") => {
            s.file_auth.push(r.headers.contains_key("authorization"));
            if let Some(to) = &s.redirect_to {
                return Resp {
                    status: 302,
                    headers: vec![("location".into(), format!("{to}/files/{TOKEN}/edited.jpg"))],
                    body: vec![],
                };
            }
            Resp {
                status: 200,
                headers: vec![("content-type".into(), "image/jpeg".into())],
                body: vec![7u8; s.file_size],
            }
        }
        _ => Resp {
            status: 404,
            headers: vec![],
            body: b"no".to_vec(),
        },
    }
}

async fn serve(mut sock: TcpStream, base: String, st: Arc<Mutex<FakeState>>) {
    let mut buf = Vec::new();
    let mut tmp = [0u8; 4096];
    let (head_end, len) = loop {
        let n = sock.read(&mut tmp).await.unwrap_or(0);
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&buf[..p]).to_ascii_lowercase();
            let len = head
                .lines()
                .find_map(|l| {
                    l.strip_prefix("content-length:")
                        .and_then(|v| v.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            break (p + 4, len);
        }
    };
    while buf.len() < head_end + len {
        let n = sock.read(&mut tmp).await.unwrap_or(0);
        if n == 0 {
            return;
        }
        buf.extend_from_slice(&tmp[..n]);
    }
    let head = String::from_utf8_lossy(&buf[..head_end]).into_owned();
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap().to_string();
    let mut parts = first.split(' ');
    let method = parts.next().unwrap().to_string();
    let target = parts.next().unwrap().to_string();
    let headers: HashMap<String, String> = lines
        .filter_map(|l| {
            l.split_once(':')
                .map(|(k, v)| (k.to_ascii_lowercase(), v.trim().to_string()))
        })
        .collect();
    let body = String::from_utf8_lossy(&buf[head_end..head_end + len]).into_owned();
    let delay = if target.starts_with("/token") {
        let s = st.lock().unwrap();
        s.token_started.notify_one();
        s.token_delay_ms
    } else if target.starts_with("/v1/") {
        let s = st.lock().unwrap();
        s.ai_started.notify_one();
        s.ai_delay_ms
    } else if target.starts_with("/desktop/pro") {
        let s = st.lock().unwrap();
        s.pro_started.notify_one();
        s.pro_delay_ms
    } else {
        0
    };
    if delay > 0 {
        tokio::time::sleep(Duration::from_millis(delay)).await;
    }
    let resp = handle(
        &base,
        &st,
        Req {
            method,
            target,
            headers,
            body,
        },
    );
    let mut out = format!(
        "HTTP/1.1 {} X\r\nContent-Length: {}\r\nConnection: close\r\n",
        resp.status,
        resp.body.len()
    );
    for (k, v) in &resp.headers {
        out.push_str(&format!("{k}: {v}\r\n"));
    }
    out.push_str("\r\n");
    let _ = sock.write_all(out.as_bytes()).await;
    let _ = sock.write_all(&resp.body).await;
    let _ = sock.shutdown().await;
}

pub(crate) async fn fake() -> Fake {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let state = Arc::new(Mutex::new(FakeState {
        expires_in: 3600,
        file_size: 2048,
        ..Default::default()
    }));
    let (b, st) = (base.clone(), state.clone());
    let task = tokio::spawn(async move {
        loop {
            let Ok((sock, _)) = listener.accept().await else {
                return;
            };
            tokio::spawn(serve(sock, b.clone(), st.clone()));
        }
    });
    Fake { base, state, task }
}

pub(crate) struct MemStore(Mutex<Option<Stored>>);
impl Store for MemStore {
    fn load(&self) -> Result<Option<Stored>, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn save(&self, v: &Stored) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(v.clone());
        Ok(())
    }
    fn delete(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

/// An app signed in to the same service. Each look at its keychain finds the next of these access tokens, the last one for good.
pub(crate) fn signed_in(service: &ConnectState, tokens: &[&str]) -> ConnectState {
    struct Turns(Mutex<Vec<String>>);
    impl Store for Turns {
        fn load(&self) -> Result<Option<Stored>, String> {
            let mut left = self.0.lock().unwrap();
            let token = if left.len() > 1 {
                Some(left.remove(0))
            } else {
                left.first().cloned()
            };
            Ok(token.map(|t| Stored {
                client_id: Some(CLIENT_ID.into()),
                access_token: Some(t),
                refresh_token: None,
                expires_at: Some(now_secs() + 3600),
            }))
        }
        fn save(&self, _: &Stored) -> Result<(), String> {
            Ok(())
        }
        fn delete(&self) -> Result<(), String> {
            Ok(())
        }
    }
    let tokens = tokens.iter().map(|t| t.to_string()).collect();
    let endpoints = Endpoints::new(&service.origin()).unwrap();
    ConnectState::new(endpoints, Arc::new(Turns(Mutex::new(tokens))))
}

/// An app that holds this token until `someone_else` signs in.
pub(crate) fn holding(service: &ConnectState, token: &str) -> ConnectState {
    let store = MemStore(Mutex::new(Some(with_token(token))));
    ConnectState::new(Endpoints::new(&service.origin()).unwrap(), Arc::new(store))
}

fn with_token(token: &str) -> Stored {
    Stored {
        client_id: Some(CLIENT_ID.into()),
        access_token: Some(token.into()),
        refresh_token: None,
        expires_at: Some(now_secs() + 3600),
    }
}

/// Another person signs in to this app, and gets this token.
pub(crate) fn someone_else(app: &ConnectState, token: &str) {
    let save = || app.store.save(&with_token(token));
    app.hand_over(save).unwrap();
}

/// An app that holds `mine`. Another person signs in to it, and gets `theirs`, while its first request is at this service,
/// which takes the token `takes` and no other.
pub(crate) fn changing_hands(service: &Fake, takes: &str) -> Arc<ConnectState> {
    let store = MemStore(Mutex::new(Some(with_token("mine"))));
    let endpoints = Endpoints::new(&service.base).unwrap();
    let app = Arc::new(ConnectState::new(endpoints, Arc::new(store)));
    let mut s = service.state.lock().unwrap();
    s.access = takes.into();
    s.changes_hands = Some(app.clone());
    app
}

/// An app whose sign-in has to be renewed now, which this service refuses.
pub(crate) fn signed_in_until_now(service: &Fake) -> ConnectState {
    let ended = Stored {
        client_id: Some(CLIENT_ID.into()),
        access_token: Some("ended".into()),
        refresh_token: Some("not good any more".into()),
        expires_at: Some(1),
    };
    let endpoints = Endpoints::new(&service.base).unwrap();
    ConnectState::new(endpoints, Arc::new(MemStore(Mutex::new(Some(ended)))))
}

/// An app whose keychain cannot be read.
pub(crate) fn unreadable(service: &Fake) -> ConnectState {
    struct Locked;
    impl Store for Locked {
        fn load(&self) -> Result<Option<Stored>, String> {
            Err("The keychain is locked.".into())
        }
        fn save(&self, _: &Stored) -> Result<(), String> {
            Err("The keychain is locked.".into())
        }
        fn delete(&self) -> Result<(), String> {
            Err("The keychain is locked.".into())
        }
    }
    ConnectState::new(Endpoints::new(&service.base).unwrap(), Arc::new(Locked))
}

/// The same sign-in in a keychain that refuses to delete it.
pub(crate) fn undeletable(fake: &Fake, signed_in: &MemStore) -> ConnectState {
    struct Undeletable(MemStore);
    impl Store for Undeletable {
        fn load(&self) -> Result<Option<Stored>, String> {
            self.0.load()
        }
        fn save(&self, v: &Stored) -> Result<(), String> {
            self.0.save(v)
        }
        fn delete(&self) -> Result<(), String> {
            Err("The keychain is locked.".into())
        }
    }
    let same = MemStore(Mutex::new(signed_in.load().unwrap()));
    ConnectState::new(
        Endpoints::new(&fake.base).unwrap(),
        Arc::new(Undeletable(same)),
    )
}

pub(crate) fn unlinked(fake: &Fake) -> (ConnectState, Arc<MemStore>) {
    let store = Arc::new(MemStore(Mutex::new(None)));
    (
        ConnectState::new(Endpoints::new(&fake.base).unwrap(), store.clone()),
        store,
    )
}

/// Plays the browser: opens the authorize URL, follows the redirect to the loopback listener. With
/// `noise`, first sends a callback with a wrong state and a stray favicon request.
fn browser(noise: bool) -> impl FnOnce(&str) -> Result<(), String> {
    browser_told(noise, |page| assert!(page == Page::Done.html()))
}

/// The same. `told` gets the page that the browser is left with.
fn browser_told(
    noise: bool,
    told: impl FnOnce(String) + Send + 'static,
) -> impl FnOnce(&str) -> Result<(), String> {
    move |url: &str| {
        let url = url.to_string();
        tokio::spawn(async move {
            let c = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap();
            let res = c.get(&url).send().await.unwrap();
            let loc = res
                .headers()
                .get("location")
                .unwrap()
                .to_str()
                .unwrap()
                .to_string();
            if noise {
                let cb: Url = loc.parse().unwrap();
                let base = format!("http://127.0.0.1:{}", cb.port().unwrap());
                assert_eq!(
                    c.get(format!("{base}/callback?code=evil&state=wrong"))
                        .send()
                        .await
                        .unwrap()
                        .status(),
                    400
                );
                assert_eq!(
                    c.get(format!("{base}/favicon.ico"))
                        .send()
                        .await
                        .unwrap()
                        .status(),
                    404
                );
            }
            let done = c.get(&loc).send().await.unwrap();
            assert_eq!(done.status(), 200);
            told(done.text().await.unwrap());
        });
        Ok(())
    }
}

pub(crate) async fn linked(f: &Fake) -> (ConnectState, Arc<MemStore>) {
    let (app, store) = unlinked(f);
    app.link(browser(false)).await.unwrap();
    (app, store)
}

// ---------------------------------------------------------------------------------------------
// The flow
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn the_link_flow_signs_in_as_this_app_and_stores_tokens_in_the_store() {
    let f = fake().await;
    let (app, store) = unlinked(&f);
    assert_eq!(
        app.status(),
        Status {
            linked: false,
            message: None,
            old: false
        }
    );
    let st = app.link(browser(true)).await.unwrap();
    assert!(st.linked);
    let saved = store.0.lock().unwrap().clone().unwrap();
    assert_eq!(saved.client_id.as_deref(), Some(CLIENT_ID));
    assert_eq!(saved.access_token.as_deref(), Some("at1"));
    assert_eq!(saved.refresh_token.as_deref(), Some("rt1"));
    assert!(saved.expires_at.unwrap() > now_secs() + 3000);
    // the status carries no secret
    let shown = serde_json::to_string(&st).unwrap();
    assert!(!shown.contains("at1") && !shown.contains("rt1") && !shown.contains("client.json"));
    // the callback is this computer, on the port of the moment
    let redirect: Url = f.state.lock().unwrap().redirect.parse().unwrap();
    assert_eq!(redirect.host_str(), Some("127.0.0.1"));
    assert_eq!((redirect.scheme(), redirect.path()), ("http", "/callback"));
    assert!(redirect.port().is_some());
    // signing in again replaces the tokens, and ends the work of the one before
    let before = app.sign_in();
    app.link(browser(false)).await.unwrap();
    assert!(before.is_over());
    assert!(before.access_token().await.is_err());
    assert_eq!(
        store
            .0
            .lock()
            .unwrap()
            .clone()
            .unwrap()
            .access_token
            .as_deref(),
        Some("at2")
    );
}

/// A browser that says which page it was left with.
fn telling() -> (
    impl FnOnce(&str) -> Result<(), String>,
    tokio::sync::oneshot::Receiver<String>,
) {
    let (tell, told) = tokio::sync::oneshot::channel();
    (browser_told(false, |page| drop(tell.send(page))), told)
}

struct FullStore;
impl Store for FullStore {
    fn load(&self) -> Result<Option<Stored>, String> {
        Ok(None)
    }
    fn save(&self, _: &Stored) -> Result<(), String> {
        Err("The keychain is locked.".into())
    }
    fn delete(&self) -> Result<(), String> {
        Ok(())
    }
}

#[tokio::test]
async fn the_browser_says_it_worked_only_once_the_app_has_the_sign_in() {
    let f = fake().await;
    let (app, store) = unlinked(&f);
    let kept = store.clone();
    let (tell, told) = tokio::sync::oneshot::channel();
    let open = browser_told(false, move |page| {
        drop(tell.send((page, kept.0.lock().unwrap().is_some())));
    });
    app.link(open).await.unwrap();
    let (page, was_kept) = told.await.unwrap();
    assert!(page == Page::Done.html() && was_kept);
    // The server does not take the code: the tab says so, and not that all is well.
    f.state.lock().unwrap().refuse_code = true;
    let (open, told) = telling();
    assert!(app.link(open).await.is_err());
    assert!(told.await.unwrap() == Page::Failed.html());
    // Nor does the computer keep it.
    f.state.lock().unwrap().refuse_code = false;
    let app = ConnectState::new(Endpoints::new(&f.base).unwrap(), Arc::new(FullStore));
    let (open, told) = telling();
    assert!(app.link(open).await.is_err());
    assert!(told.await.unwrap() == Page::Failed.html());
}

#[tokio::test]
async fn a_sign_in_for_one_address_ends_on_a_page_too() {
    let f = fake().await;
    let (app, _) = unlinked(&f);
    let (open, told) = telling();
    app.one_time_token("/desktop/devices", open).await.unwrap();
    assert!(told.await.unwrap() == Page::Done.html());
    f.state.lock().unwrap().refuse_code = true;
    let (open, told) = telling();
    assert!(app.one_time_token("/desktop/devices", open).await.is_err());
    assert!(told.await.unwrap() == Page::Failed.html());
}

#[tokio::test(start_paused = true)]
async fn a_browser_that_does_not_read_its_page_holds_nothing_up() {
    let (mut ours, _never_read) = tokio::io::duplex(64);
    let began = tokio::time::Instant::now();
    respond(&mut ours, 200, Page::Done).await;
    assert_eq!(began.elapsed().as_secs(), 3);
}

#[test]
fn the_pages_load_nothing_and_run_nothing() {
    for page in [Page::Done, Page::Denied, Page::Failed, Page::Bad] {
        let html = page.html();
        assert!(
            !html.contains("<script") && !html.contains("http"),
            "{page:?}"
        );
        // All its parts are filled in.
        for part in ["{title}", "{text}", "{icon}", "{head}", "{body}"] {
            assert!(!html.contains(part), "{page:?} {part}");
        }
    }
}

#[tokio::test]
async fn the_listener_closes_after_the_callback() {
    let f = fake().await;
    let (app, _) = unlinked(&f);
    app.link(browser(false)).await.unwrap();
    let port = Url::parse(&f.state.lock().unwrap().redirect)
        .unwrap()
        .port()
        .unwrap();
    assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
}

#[tokio::test]
async fn a_sign_in_that_never_finishes_times_out_and_keeps_the_last_one() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    let r = app.link_with(|_| Ok(()), Duration::from_millis(300)).await;
    assert!(r.unwrap_err().contains("5 minutes"));
    // the sign-in from before stays
    assert!(store.0.lock().unwrap().clone().unwrap().is_ours());
    assert!(app.status().linked);
    // and a second sign-in at the same time is refused while one is open
    let (opened_tx, opened_rx) = tokio::sync::oneshot::channel::<()>();
    let a = app.link_with(
        move |_| {
            let _ = opened_tx.send(());
            Ok(())
        },
        Duration::from_millis(400),
    );
    let b = async {
        opened_rx.await.unwrap();
        app.link(|_| Ok(())).await
    };
    let (_, second) = tokio::join!(a, b);
    assert!(second.unwrap_err().contains("already open"));
}

#[tokio::test]
async fn a_denied_sign_in_ends_with_a_message() {
    let f = fake().await;
    let (app, store) = unlinked(&f);
    let open = |url: &str| {
        let url = url.to_string();
        tokio::spawn(async move {
            let c = reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap();
            let loc = c
                .get(&url)
                .send()
                .await
                .unwrap()
                .headers()
                .get("location")
                .unwrap()
                .to_str()
                .unwrap()
                .to_string();
            let cb: Url = loc.parse().unwrap();
            let state = cb
                .query_pairs()
                .find(|(k, _)| k == "state")
                .unwrap()
                .1
                .into_owned();
            let _ = c
                .get(format!(
                    "http://127.0.0.1:{}/callback?error=access_denied&state={state}",
                    cb.port().unwrap()
                ))
                .send()
                .await;
        });
        Ok(())
    };
    let e = app.link(open).await.unwrap_err();
    assert!(e.contains("access_denied"));
    assert!(store.0.lock().unwrap().is_none());
    app.link(browser(false)).await.unwrap();
}

#[tokio::test]
async fn my_photos_goes_through_with_the_bearer_token_and_the_session_header() {
    let f = fake().await;
    let (app, _) = linked(&f).await;
    let mcp = app.endpoints.mcp();
    let init =
        serde_json::json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}).to_string();
    let h = vec![
        (
            "Accept".to_string(),
            "application/json, text/event-stream".to_string(),
        ),
        ("Content-Type".to_string(), "application/json".to_string()),
        ("Authorization".to_string(), "Bearer sneaky".to_string()),
        ("Cookie".to_string(), "x=1".to_string()),
    ];
    let out = app
        .proxy(None, "POST", mcp.as_str(), &h, Some(&init))
        .await
        .unwrap();
    assert_eq!(out.status, 200);
    assert!(
        out.headers
            .iter()
            .any(|(k, v)| k == "mcp-session-id" && v == "sess-1")
    );
    assert!(
        out.headers
            .iter()
            .all(|(k, _)| k != "set-cookie" && k != "www-authenticate")
    );
    let out = app
        .proxy(None, "POST", mcp.as_str(), &h, Some(&call("my_photos")))
        .await
        .unwrap();
    assert!(
        out.headers
            .iter()
            .all(|(k, _)| k != "set-cookie" && k != "www-authenticate")
    );
    assert!(out.headers.iter().any(|(k, _)| k == "mcp-protocol-version"));
    let v: serde_json::Value = serde_json::from_str(&out.body).unwrap();
    assert_eq!(
        v["result"]["structuredContent"]["downloads"][0]["name"],
        "edited.jpg"
    );
    let s = f.state.lock().unwrap();
    // the window's own Authorization header never reached the server
    assert!(s.mcp_auth.iter().all(|a| a == "Bearer at1"));
    assert_eq!(s.tool_calls, vec!["my_photos"]);
}

#[tokio::test]
async fn a_billable_tool_never_reaches_the_server() {
    let f = fake().await;
    let (app, _) = linked(&f).await;
    let mcp = app.endpoints.mcp();
    for t in ["export_photo", "open_photo"] {
        assert!(
            app.proxy(None, "POST", mcp.as_str(), &[], Some(&call(t)))
                .await
                .is_err()
        );
    }
    assert!(
        app.proxy(
            None,
            "POST",
            "https://evil.example/mcp",
            &[],
            Some(&call("my_photos"))
        )
        .await
        .is_err()
    );
    let s = f.state.lock().unwrap();
    assert!(s.tool_calls.is_empty());
    assert!(s.mcp_auth.is_empty());
}

#[tokio::test]
async fn an_expiring_token_is_refreshed_before_use_and_the_new_pair_is_kept() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    {
        let mut s = store.0.lock().unwrap();
        s.as_mut().unwrap().expires_at = Some(now_secs() + 10);
    }
    let mcp = app.endpoints.mcp();
    app.proxy(None, "POST", mcp.as_str(), &[], Some(&call("my_photos")))
        .await
        .unwrap();
    let s = store.0.lock().unwrap().clone().unwrap();
    assert_eq!(s.access_token.as_deref(), Some("at2"));
    assert_eq!(s.refresh_token.as_deref(), Some("rt2"));
    assert_eq!(f.state.lock().unwrap().refresh_calls, 1);
}

#[tokio::test]
async fn a_401_refreshes_once_and_retries_once() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    // the server forgets the access token; the stored one still looks fresh
    f.state.lock().unwrap().access = "elsewhere".into();
    let mcp = app.endpoints.mcp();
    let out = app
        .proxy(None, "POST", mcp.as_str(), &[], Some(&call("my_photos")))
        .await
        .unwrap();
    assert_eq!(out.status, 200);
    let st = f.state.lock().unwrap();
    assert_eq!(st.refresh_calls, 1);
    assert_eq!(st.mcp_auth, vec!["Bearer at1", "Bearer at2"]);
    assert_eq!(
        store
            .0
            .lock()
            .unwrap()
            .clone()
            .unwrap()
            .access_token
            .as_deref(),
        Some("at2")
    );
}

#[tokio::test]
async fn parallel_calls_share_one_refresh() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    store.0.lock().unwrap().as_mut().unwrap().expires_at = Some(0);
    let mcp = app.endpoints.mcp();
    let body = call("my_photos");
    let one = app.proxy(None, "POST", mcp.as_str(), &[], Some(&body));
    let two = app.proxy(None, "POST", mcp.as_str(), &[], Some(&body));
    let (a, b) = tokio::join!(one, two);
    assert!(a.is_ok() && b.is_ok());
    assert_eq!(f.state.lock().unwrap().refresh_calls, 1);
}

#[tokio::test]
async fn a_refused_refresh_signs_out_and_keeps_nothing() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    store.0.lock().unwrap().as_mut().unwrap().expires_at = Some(0);
    f.state.lock().unwrap().reject_refresh = true;
    let mcp = app.endpoints.mcp();
    let e = app
        .proxy(None, "POST", mcp.as_str(), &[], Some(&call("my_photos")))
        .await
        .unwrap_err();
    assert!(e.contains("sign-in has ended"));
    assert!(store.0.lock().unwrap().is_none());
    let st = app.status();
    assert!(!st.linked);
    assert!(st.message.unwrap().contains("sign-in has ended"));
    // and nothing more is sent until the person links again
    let before = f.state.lock().unwrap().mcp_auth.len();
    assert!(
        app.proxy(None, "POST", mcp.as_str(), &[], Some(&call("my_photos")))
            .await
            .is_err()
    );
    assert_eq!(f.state.lock().unwrap().mcp_auth.len(), before);
}

#[tokio::test]
async fn an_unreachable_server_does_not_sign_out() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    store.0.lock().unwrap().as_mut().unwrap().expires_at = Some(0);
    app.discovery.lock().unwrap().take();
    drop(f); // the server goes away
    let mcp = app.endpoints.mcp();
    assert!(
        app.proxy(None, "POST", mcp.as_str(), &[], Some(&call("my_photos")))
            .await
            .is_err()
    );
    assert!(app.status().linked);
}

#[tokio::test]
async fn unlinking_revokes_both_tokens_and_deletes_the_entry() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    let st = app.unlink().await.unwrap();
    assert!(!st.linked);
    assert!(store.0.lock().unwrap().is_none());
    let mut revoked = f.state.lock().unwrap().revoked.clone();
    revoked.sort();
    assert_eq!(revoked, vec!["at1", "rt1"]);
}

#[tokio::test]
async fn unlinking_works_offline() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    app.discovery.lock().unwrap().take();
    drop(f);
    let st = app.unlink().await.unwrap();
    assert!(!st.linked);
    assert!(store.0.lock().unwrap().is_none());
}

#[tokio::test]
async fn a_never_linked_app_is_told_so() {
    let f = fake().await;
    let (app, _) = unlinked(&f);
    let mcp = app.endpoints.mcp();
    let e = app
        .proxy(None, "POST", mcp.as_str(), &[], Some(&call("my_photos")))
        .await
        .unwrap_err();
    assert!(e.contains("not signed in"));
}

#[tokio::test]
async fn a_discovery_that_points_elsewhere_is_refused() {
    let f = fake().await;
    f.state.lock().unwrap().evil_meta = true;
    let (app, store) = unlinked(&f);
    let opened = Arc::new(AtomicBool::new(false));
    let o = opened.clone();
    let e = app
        .link(move |_| {
            o.store(true, Ordering::SeqCst);
            Ok(())
        })
        .await
        .unwrap_err();
    assert!(e.contains("not as expected"));
    assert!(!opened.load(Ordering::SeqCst));
    assert!(store.0.lock().unwrap().is_none());
}

fn temp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("editmamei-connect-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

#[tokio::test]
async fn a_download_is_streamed_without_credentials_and_never_overwrites() {
    let f = fake().await;
    let (app, _) = linked(&f).await;
    let dir = temp("dl");
    let url = format!("{}/files/{TOKEN}/edited.jpg", f.base);
    let a = app.download(None, &url, &dir, MAX_DOWNLOAD).await.unwrap();
    let b = app.download(None, &url, &dir, MAX_DOWNLOAD).await.unwrap();
    assert_eq!(a.file_name().unwrap(), "edited.jpg");
    assert_eq!(b.file_name().unwrap(), "edited-1.jpg");
    assert_eq!(std::fs::metadata(&a).unwrap().len(), 2048);
    assert_eq!(f.state.lock().unwrap().file_auth, vec![false, false]);
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn a_download_over_the_cap_is_refused_and_leaves_nothing() {
    let f = fake().await;
    let (app, _) = linked(&f).await;
    let dir = temp("cap");
    let url = format!("{}/files/{TOKEN}/edited.jpg", f.base);
    let e = app.download(None, &url, &dir, 1000).await.unwrap_err();
    assert!(e.contains("larger"));
    assert!(
        std::fs::read_dir(&dir)
            .map(|d| d.count() == 0)
            .unwrap_or(true)
    );
    // other origins, paths and queries never get a request
    for bad in [
        "https://evil.example/files/0123456789abcdef0123456789abcdef/edited.jpg".to_string(),
        format!("{}/files/{TOKEN}/edited.jpg?x=1", f.base),
        format!("{}/mcp", f.base),
    ] {
        assert!(app.download(None, &bad, &dir, MAX_DOWNLOAD).await.is_err());
    }
    let _ = std::fs::remove_dir_all(&dir);
}

/// A sign-in from before this app had an identity of its own: it was made under a client id the server handed out.
fn older_sign_in() -> Stored {
    Stored {
        client_id: Some("registered-client".into()),
        access_token: Some("old-access".into()),
        refresh_token: Some("old-refresh".into()),
        expires_at: Some(now_secs() + 3000),
    }
}

#[tokio::test]
async fn a_sign_in_under_another_client_id_is_not_used_and_says_why() {
    let f = fake().await;
    let (app, store) = unlinked(&f);
    *store.0.lock().unwrap() = Some(older_sign_in());
    let st = app.status();
    assert!(!st.linked);
    assert!(st.old);
    assert!(st.message.unwrap().contains("Sign in once more"));
    let mcp = app.endpoints.mcp();
    let e = app
        .proxy(None, "POST", mcp.as_str(), &[], Some(&call("my_photos")))
        .await
        .unwrap_err();
    assert!(e.contains("Sign in once more"));
    assert!(f.state.lock().unwrap().mcp_auth.is_empty());
}

#[tokio::test]
async fn an_older_sign_in_can_be_removed_without_signing_in_again() {
    let f = fake().await;
    let (app, store) = unlinked(&f);
    *store.0.lock().unwrap() = Some(older_sign_in());
    let st = app.unlink().await.unwrap();
    assert_eq!((st.linked, st.old, st.message), (false, false, None));
    assert!(store.0.lock().unwrap().is_none());
    let mut revoked = f.state.lock().unwrap().revoked.clone();
    revoked.sort();
    assert_eq!(revoked, vec!["old-access", "old-refresh"]);
}

#[tokio::test]
async fn signing_in_once_more_replaces_the_older_sign_in_and_revokes_it() {
    let f = fake().await;
    let (app, store) = unlinked(&f);
    *store.0.lock().unwrap() = Some(older_sign_in());
    let st = app.link(browser(false)).await.unwrap();
    assert_eq!((st.linked, st.message), (true, None));
    assert!(store.0.lock().unwrap().clone().unwrap().is_ours());
    let mut revoked = f.state.lock().unwrap().revoked.clone();
    revoked.sort();
    assert_eq!(revoked, vec!["old-access", "old-refresh"]);
    // a sign-in of this app is replaced without revoking anything
    app.link(browser(false)).await.unwrap();
    assert_eq!(f.state.lock().unwrap().revoked.len(), 2);
}

#[tokio::test]
async fn an_older_sign_in_can_be_signed_out_too() {
    let f = fake().await;
    let (app, store) = unlinked(&f);
    *store.0.lock().unwrap() = Some(older_sign_in());
    app.unlink().await.unwrap();
    assert!(store.0.lock().unwrap().is_none());
    assert_eq!(f.state.lock().unwrap().revoked.len(), 2);
    assert_eq!(app.status().message, None);
}

#[tokio::test]
async fn unlinking_during_a_refresh_stays_unlinked() {
    let f = fake().await;
    let (app, store) = linked(&f).await;
    let app = Arc::new(app);
    let token_started = f.slow_renewal(&store, 400);
    let mcp = app.endpoints.mcp();
    let body = call("my_photos");
    let a = app.clone();
    let refreshing = tokio::spawn(async move {
        a.proxy(None, "POST", mcp.as_str(), &[], Some(&body))
            .await
            .map(|o| o.status)
    });
    token_started.notified().await;
    let st = app.unlink().await.unwrap();
    assert!(!st.linked);
    let _ = refreshing.await.unwrap();
    // the refresh finished first and unlink then revoked what it had written
    assert!(!app.status().linked);
    assert!(store.0.lock().unwrap().is_none());
    let revoked = f.state.lock().unwrap().revoked.clone();
    assert!(revoked.contains(&"at2".to_string()) && revoked.contains(&"rt2".to_string()));
}

#[tokio::test]
async fn cancelling_a_sign_in_ends_it_and_frees_the_guard() {
    let f = fake().await;
    let (app, _) = unlinked(&f);
    let app = Arc::new(app);
    let a = app.clone();
    let (opened_tx, opened_rx) = tokio::sync::oneshot::channel::<()>();
    let waiting = tokio::spawn(async move {
        a.link_with(
            move |_| {
                let _ = opened_tx.send(());
                Ok(())
            },
            Duration::from_secs(60),
        )
        .await
    });
    opened_rx.await.unwrap();
    app.cancel_link();
    let e = waiting.await.unwrap().unwrap_err();
    assert!(e.contains("canceled"));
    // the listener is gone and a new sign-in can start
    let st = app.link(browser(false)).await.unwrap();
    assert!(st.linked);
}

#[tokio::test]
async fn a_redirect_from_the_server_is_not_followed() {
    let f = fake().await;
    let other = fake().await;
    let (app, _) = linked(&f).await;
    f.state.lock().unwrap().redirect_to = Some(other.base.clone());
    let mcp = app.endpoints.mcp();
    let out = app
        .proxy(None, "POST", mcp.as_str(), &[], Some(&call("my_photos")))
        .await
        .unwrap();
    assert_eq!(out.status, 302);
    assert!(out.headers.iter().all(|(k, _)| k != "location"));
    let dir = temp("redir");
    let url = format!("{}/files/{TOKEN}/edited.jpg", f.base);
    assert!(app.download(None, &url, &dir, MAX_DOWNLOAD).await.is_err());
    assert!(
        std::fs::read_dir(&dir)
            .map(|d| d.count() == 0)
            .unwrap_or(true)
    );
    let o = other.state.lock().unwrap();
    assert!(o.mcp_auth.is_empty());
    assert!(o.file_auth.is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn another_server_gets_its_own_keychain_entry() {
    let live =
        KeyringStore::for_endpoints(&Endpoints::new("https://connect.editmamei.com").unwrap());
    let fake = KeyringStore::for_endpoints(&Endpoints::new("http://127.0.0.1:9").unwrap());
    assert_eq!(live.account, KEY_ACCOUNT);
    assert_eq!(fake.account, "editmamei-connect@http://127.0.0.1:9");
}

#[tokio::test]
async fn a_request_that_is_refused_never_goes_again_with_the_sign_in_of_the_next_person() {
    let f = fake().await;
    let app = changing_hands(&f, "theirs");
    let url = format!("{}/mcp", f.base);
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#;
    let said = app.proxy(None, "POST", &url, &[], Some(body)).await;
    assert_eq!(said.err().as_deref(), Some(SIGNED_OUT));
    assert_eq!(f.state.lock().unwrap().mcp_auth, ["Bearer mine"]);
    // Their own goes with their own.
    let said = app
        .proxy(None, "POST", &url, &[], Some(body))
        .await
        .unwrap();
    assert_eq!(said.status, 200);
    assert_eq!(f.state.lock().unwrap().mcp_auth[1..], ["Bearer theirs"]);
}

#[tokio::test]
async fn a_request_for_a_sign_in_that_is_over_is_not_sent_at_all() {
    let f = fake().await;
    let (app, _) = linked(&f).await;
    let era = Some(app.sign_in().era());
    let url = format!("{}/mcp", f.base);
    let body = r#"{"jsonrpc":"2.0","id":1,"method":"initialize"}"#;
    let said = app.proxy(era, "POST", &url, &[], Some(body)).await;
    assert_eq!(said.unwrap().status, 200);
    let sent = f.state.lock().unwrap().mcp_auth.len();
    someone_else(&app, "theirs");
    let said = app.proxy(era, "POST", &url, &[], Some(body)).await;
    assert_eq!(said.err().as_deref(), Some(SIGNED_OUT));
    assert_eq!(f.state.lock().unwrap().mcp_auth.len(), sent);
    // Nor is an export fetched, though its link needs no token.
    let dir = std::env::temp_dir().join(format!("connect-over-{}", std::process::id()));
    let url = format!("{}/files/{TOKEN}/edited.jpg", f.base);
    let none = app.download(era, &url, &dir, MAX_DOWNLOAD).await;
    assert_eq!(none.err().as_deref(), Some(SIGNED_OUT));
    assert!(!dir.exists());
    assert!(app.download(None, &url, &dir, MAX_DOWNLOAD).await.is_ok());
    let _ = std::fs::remove_dir_all(&dir);
}

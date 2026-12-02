//! Saved chat providers that speak the OpenAI Chat Completions API (OpenAI, Gemini, OpenRouter, any other).
//!
//! The list lives in a JSON file in the app's config folder, written only by the commands here after they validate
//! it. The window names a provider by id; the address a request goes to is read from this file, never from a
//! request body. Each provider's API key is its own keychain entry: it is never written to the file, never returned
//! to the window and never put in an error.

use futures_util::future::Abortable;
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, Url};

use crate::ai::{AiState, client, keychain, pick, truncate, validate_key};
use crate::error::AppError;
use crate::util::{KEY_SERVICE, is_loopback_host};

const KIND: &str = "openai-compatible";
const STORE_FILE: &str = "providers.json";
const MAX_PROVIDERS: usize = 20;
const MAX_NAME: usize = 60;
const MAX_URL: usize = 300;
const MAX_MODEL: usize = 200;
const MAX_MODELS: usize = 1000;
const MAX_STORE_BYTES: u64 = 256 * 1024;
const MAX_MODELS_BYTES: usize = 4 * 1024 * 1024;
const MAX_CHAT_BYTES: usize = 4 * 1024 * 1024;
const MAX_TOKENS_CAP: u64 = 16_000;

/// Serializes read-modify-write of the provider file.
static STORE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub base_url: String,
    pub model: String,
    /// Whether images are sent to this model (off for a text-only model).
    pub sends_images: bool,
}

/// What the window sends to add or change a provider. `id` is absent for a new one.
#[derive(Debug, Deserialize)]
pub struct ProviderInput {
    pub id: Option<String>,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub sends_images: bool,
}

/// The base address when it is acceptable: `https://` any host, or `http://` only to this computer; no user name,
/// password, query or fragment. A path is kept; a trailing slash is dropped.
pub fn normalize_base(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.len() > MAX_URL {
        return Err("The address is too long.".into());
    }
    let url: Url = raw
        .parse()
        .map_err(|_| "The address is not a valid URL.".to_string())?;
    match url.scheme() {
        "https" => {}
        "http" if is_loopback_host(url.host_str()) => {}
        "http" => {
            return Err("http:// is only allowed for this computer (127.0.0.1, localhost or ::1). Use https://.".into());
        }
        _ => return Err("The address must start with https://.".into()),
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("The address needs a host.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The address must not contain a user name or password.".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("The address must not have a query or fragment.".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

fn validate_text(label: &str, v: &str, max: usize, required: bool) -> Result<String, String> {
    let v = v.trim();
    if required && v.is_empty() {
        return Err(format!("{label} is empty."));
    }
    if v.chars().count() > max || v.chars().any(char::is_control) {
        return Err(format!("{label} is not valid."));
    }
    Ok(v.to_string())
}

// --- the file -------------------------------------------------------------------------------

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|d| d.join(STORE_FILE))
        .map_err(|_| "The app's settings folder could not be found.".to_string())
}

/// The saved providers; a missing, oversized or unreadable file is an empty list. Each entry is checked on its
/// own and one that no longer validates is dropped, so a hand-edited file cannot point a request anywhere
/// unchecked, and one bad entry does not hide the others.
fn read_store(path: &Path) -> Vec<Provider> {
    let Ok(meta) = std::fs::metadata(path) else {
        return vec![];
    };
    if meta.len() > MAX_STORE_BYTES {
        return vec![];
    }
    let Ok(text) = std::fs::read_to_string(path) else {
        return vec![];
    };
    let raw: Vec<Value> = serde_json::from_str(&text).unwrap_or_default();
    raw.into_iter()
        .filter_map(|v| serde_json::from_value::<Provider>(v).ok())
        .filter(|p| {
            p.kind == KIND
                && is_valid_id(&p.id)
                && normalize_base(&p.base_url).is_ok_and(|b| b == p.base_url)
                && validate_text("name", &p.name, MAX_NAME, true).is_ok_and(|n| n == p.name)
                && validate_text("model", &p.model, MAX_MODEL, false).is_ok_and(|m| m == p.model)
        })
        .take(MAX_PROVIDERS)
        .collect()
}

fn write_store(path: &Path, list: &[Provider]) -> Result<(), String> {
    let err = || "The provider list could not be saved.".to_string();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|_| err())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(list).map_err(|_| err())?).map_err(|_| err())?;
    std::fs::rename(&tmp, path).map_err(|_| err())
}

fn is_valid_id(id: &str) -> bool {
    id.len() == 16 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn new_id() -> Result<String, String> {
    let mut buf = [0u8; 8];
    getrandom::fill(&mut buf).map_err(|_| "A random id could not be made.".to_string())?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

/// Applies a save to the list. Returns the stored provider and, when the address changed, the old address (its key
/// entry is then unreachable and only left to clean up).
fn apply_save(
    list: &mut Vec<Provider>,
    input: ProviderInput,
    make_id: impl FnOnce() -> Result<String, String>,
) -> Result<(Provider, Option<String>), String> {
    let name = validate_text("The name", &input.name, MAX_NAME, true)?;
    let model = validate_text("The model", &input.model, MAX_MODEL, false)?;
    let base_url = normalize_base(&input.base_url)?;
    match input.id {
        Some(id) => {
            let p = list
                .iter_mut()
                .find(|p| p.id == id)
                .ok_or("That provider no longer exists.")?;
            let moved = (p.base_url != base_url).then(|| p.base_url.clone());
            p.name = name;
            p.model = model;
            p.base_url = base_url;
            p.sends_images = input.sends_images;
            Ok((p.clone(), moved))
        }
        None => {
            if list.len() >= MAX_PROVIDERS {
                return Err("There are too many providers. Remove one first.".into());
            }
            let p = Provider {
                id: make_id()?,
                kind: KIND.to_string(),
                name,
                base_url,
                model,
                sends_images: input.sends_images,
            };
            list.push(p.clone());
            Ok((p, None))
        }
    }
}

fn find(app: &AppHandle, id: &str) -> Result<Provider, String> {
    read_store(&store_path(app)?)
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "That provider is not saved any more.".to_string())
}

// --- keys -----------------------------------------------------------------------------------

/// The keychain account for a provider's key. It names the address the key was entered for, so a key is only
/// ever found, and sent, for that address: after the address changes the old key is unreachable, whatever the
/// order of concurrent calls or a failed clean-up.
pub fn key_account(id: &str, base_url: &str) -> String {
    format!("provider:{id}:{base_url}")
}

fn entry(id: &str, base_url: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEY_SERVICE, &key_account(id, base_url))
        .map_err(|_| "The system keychain is not available.".to_string())
}

/// The saved key for this provider at its current address, or `None` when there is none.
async fn read_key(p: &Provider) -> Result<Option<String>, String> {
    let (id, base) = (p.id.clone(), p.base_url.clone());
    keychain(move || match entry(&id, &base)?.get_password() {
        Ok(k) => Ok(Some(k)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("The key could not be read from the system keychain.".to_string()),
    })
    .await
}

async fn delete_key(id: &str, base_url: &str) -> Result<(), String> {
    let (id, base) = (id.to_string(), base_url.to_string());
    keychain(move || match entry(&id, &base)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("The key could not be removed from the system keychain.".into()),
    })
    .await
}

// --- the network seam -----------------------------------------------------------------------

pub struct Req {
    pub post: bool,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub max_response: usize,
}

pub struct Res {
    pub status: u16,
    pub body: String,
}

trait Http {
    async fn send(&self, req: Req) -> Result<Res, String>;
}

/// Reads a body in pieces and fails once it passes `max` bytes, so a hostile or broken host cannot fill memory.
async fn collect_capped<S, B, E>(mut stream: S, max: usize) -> Result<Vec<u8>, String>
where
    S: Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    let mut out: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "The connection broke.".to_string())?;
        if out.len() + chunk.as_ref().len() > max {
            return Err("The answer was larger than this app accepts.".into());
        }
        out.extend_from_slice(chunk.as_ref());
    }
    Ok(out)
}

/// The client for one request. A provider on this computer bypasses any system or environment proxy, so a key
/// sent over plain http never leaves the machine.
fn http_client(url: &str) -> Result<reqwest::Client, String> {
    if !is_loopback_host(Url::parse(url).ok().as_ref().and_then(Url::host_str)) {
        return client(10, Some(300));
    }
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .timeout(std::time::Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .map_err(|e| format!("Could not set up the network client ({e})."))
}

struct ReqwestHttp;

impl Http for ReqwestHttp {
    async fn send(&self, req: Req) -> Result<Res, String> {
        let c = http_client(&req.url)?;
        let mut r = if req.post {
            c.post(&req.url).body(req.body)
        } else {
            c.get(&req.url)
        };
        for (k, v) in &req.headers {
            r = r.header(k, v);
        }
        let res = r
            .send()
            .await
            .map_err(|_| "The request could not be sent.".to_string())?;
        let status = res.status().as_u16();
        let bytes = collect_capped(res.bytes_stream(), req.max_response).await?;
        Ok(Res {
            status,
            body: String::from_utf8_lossy(&bytes).into_owned(),
        })
    }
}

// --- requests -------------------------------------------------------------------------------

fn endpoint(p: &Provider, path: &str) -> String {
    format!("{}/{path}", p.base_url)
}

fn auth_headers(key: Option<&str>, post: bool) -> Vec<(String, String)> {
    let mut h = vec![];
    if let Some(k) = key {
        h.push(("authorization".to_string(), format!("Bearer {k}")));
    }
    if post {
        h.push(("content-type".to_string(), "application/json".to_string()));
    }
    h
}

/// The Chat Completions body from the window's: known fields only, no streaming. The address and key come from
/// the stored provider, not from the body.
pub fn build_chat_request(p: &Provider, key: Option<&str>, body: &Value) -> Result<Req, String> {
    let mut out = pick(
        body,
        &[
            "model",
            "messages",
            "tools",
            "tool_choice",
            "max_tokens",
            "max_completion_tokens",
            "temperature",
        ],
    );
    if !out.get("model").is_some_and(Value::is_string)
        || !out.get("messages").is_some_and(Value::is_array)
    {
        return Err("The chat request needs a model and messages.".into());
    }
    for k in ["max_tokens", "max_completion_tokens"] {
        if let Some(n) = out.get(k).and_then(Value::as_u64) {
            out.insert(k.into(), json!(n.clamp(1, MAX_TOKENS_CAP)));
        } else {
            out.remove(k);
        }
    }
    if !out.get("temperature").is_none_or(Value::is_number) {
        out.remove("temperature");
    }
    out.insert("stream".into(), Value::Bool(false));
    Ok(Req {
        post: true,
        url: endpoint(p, "chat/completions"),
        headers: auth_headers(key, true),
        body: serde_json::to_vec(&Value::Object(out))
            .map_err(|_| "The request could not be encoded.".to_string())?,
        max_response: MAX_CHAT_BYTES,
    })
}

/// One sentence naming the provider, the status and the provider's own message, with the key scrubbed.
fn failure(name: &str, key: Option<&str>, res: &Res) -> String {
    let v = serde_json::from_str::<Value>(&res.body).ok();
    let msg = v
        .as_ref()
        .and_then(|v| {
            v.pointer("/error/message")
                .or_else(|| v.pointer("/0/error/message"))
                .and_then(Value::as_str)
        })
        .unwrap_or_default();
    let msg = scrub(msg, key);
    let msg = truncate(msg.trim(), 300);
    match res.status {
        401 | 403 => format!(
            "{name} did not accept the API key (status {}). {msg}",
            res.status
        ),
        429 => format!("{name} says the rate limit was reached (status 429). {msg}"),
        s => format!("{name} answered with status {s}. {msg}"),
    }
    .trim()
    .to_string()
}

fn scrub(s: &str, key: Option<&str>) -> String {
    match key {
        Some(k) if !k.is_empty() => s.replace(k, "***"),
        _ => s.to_string(),
    }
}

async fn chat_call<T: Http>(
    t: &T,
    p: &Provider,
    key: Option<&str>,
    body: &Value,
) -> Result<Value, String> {
    let req = build_chat_request(p, key, body)?;
    let res = t
        .send(req)
        .await
        .map_err(|e| format!("{}: {}", p.name, scrub(&e, key)))?;
    if res.status != 200 {
        return Err(failure(&p.name, key, &res));
    }
    serde_json::from_str(&res.body).map_err(|_| format!("{} sent an unreadable answer.", p.name))
}

async fn models_call<T: Http>(
    t: &T,
    p: &Provider,
    key: Option<&str>,
) -> Result<Vec<String>, String> {
    let res = t
        .send(Req {
            post: false,
            url: endpoint(p, "models"),
            headers: auth_headers(key, false),
            body: vec![],
            max_response: MAX_MODELS_BYTES,
        })
        .await
        .map_err(|e| format!("{}: {}", p.name, scrub(&e, key)))?;
    if res.status != 200 {
        return Err(failure(&p.name, key, &res));
    }
    let v: Value = serde_json::from_str(&res.body)
        .map_err(|_| format!("{} sent an unreadable model list.", p.name))?;
    let mut ids: Vec<String> = v
        .get("data")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| m.get("id").and_then(Value::as_str))
                // Gemini lists `models/<id>`; its chat endpoint takes the bare id.
                .map(|id| id.strip_prefix("models/").unwrap_or(id))
                .filter(|id| !id.is_empty() && id.chars().count() <= MAX_MODEL)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    ids.sort();
    ids.dedup();
    ids.truncate(MAX_MODELS);
    Ok(ids)
}

/// The key to send. A provider on this computer may need none; any other host must have one.
async fn key_for(p: &Provider) -> Result<Option<String>, String> {
    let key = read_key(p).await?;
    if key.is_none()
        && !is_loopback_host(
            Url::parse(&p.base_url)
                .ok()
                .as_ref()
                .and_then(Url::host_str),
        )
    {
        return Err(format!(
            "Add your {} key in Settings \u{2192} AI models.",
            p.name
        ));
    }
    Ok(key)
}

// --- commands -------------------------------------------------------------------------------

#[tauri::command]
pub fn providers_list(app: AppHandle) -> Result<Vec<Provider>, AppError> {
    Ok(read_store(&store_path(&app)?))
}

/// Adds a provider (no `id`) or changes one. A key is stored per address (`key_account`), so after an address
/// change the old key can't be sent anywhere; its entry is then only removed as clean-up.
#[tauri::command]
pub async fn provider_save(app: AppHandle, input: ProviderInput) -> Result<Provider, AppError> {
    let path = store_path(&app)?;
    let (p, old_base) = {
        let _g = STORE_LOCK
            .lock()
            .map_err(|_| "The provider list is busy.".to_string())?;
        let mut list = read_store(&path);
        let out = apply_save(&mut list, input, new_id)?;
        write_store(&path, &list)?;
        out
    };
    if let Some(old) = old_base
        && let Err(e) = delete_key(&p.id, &old).await
    {
        eprintln!("provider {}: {e}", p.id);
    }
    Ok(p)
}

#[tauri::command]
pub async fn provider_remove(app: AppHandle, id: String) -> Result<(), AppError> {
    let path = store_path(&app)?;
    let removed = {
        let _g = STORE_LOCK
            .lock()
            .map_err(|_| "The provider list is busy.".to_string())?;
        let mut list = read_store(&path);
        let Some(pos) = list.iter().position(|p| p.id == id) else {
            return Ok(());
        };
        let removed = list.remove(pos);
        write_store(&path, &list)?;
        removed
    };
    delete_key(&removed.id, &removed.base_url)
        .await
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn provider_key_set(app: AppHandle, id: String, key: String) -> Result<(), AppError> {
    let key = validate_key(&key)?;
    let p = find(&app, &id)?;
    keychain(move || {
        entry(&p.id, &p.base_url)?
            .set_password(&key)
            .map_err(|_| "The key could not be saved to the system keychain.".to_string())
    })
    .await
    .map_err(AppError::from)
}

#[tauri::command]
pub async fn provider_key_clear(app: AppHandle, id: String) -> Result<(), AppError> {
    let p = find(&app, &id)?;
    delete_key(&p.id, &p.base_url).await.map_err(AppError::from)
}

#[tauri::command]
pub async fn provider_key_is_set(app: AppHandle, id: String) -> bool {
    let Ok(p) = find(&app, &id) else {
        return false;
    };
    // An attribute lookup: it answers whether the credential exists without handing its secret to this code.
    keychain(move || {
        entry(&p.id, &p.base_url)
            .and_then(|e| e.inner.get_attributes().map_err(|_| String::new()))
            .map(|_| ())
    })
    .await
    .is_ok()
}

/// The model ids a provider lists at `GET {base}/models`.
#[tauri::command]
pub async fn provider_models(app: AppHandle, id: String) -> Result<Vec<String>, AppError> {
    let p = find(&app, &id)?;
    let key = key_for(&p).await?;
    models_call(&ReqwestHttp, &p, key.as_deref())
        .await
        .map_err(AppError::from)
}

/// One Chat Completions call to a saved provider. Returns the response JSON.
#[tauri::command]
pub async fn openai_chat(
    app: AppHandle,
    state: State<'_, AiState>,
    id: String,
    provider_id: String,
    body: Value,
) -> Result<Value, AppError> {
    let p = find(&app, &provider_id)?;
    // Registered before the keychain read, so Stop works from the first moment.
    let reg = state.register(&id)?;
    let call = async {
        let key = key_for(&p).await?;
        chat_call(&ReqwestHttp, &p, key.as_deref(), &body).await
    };
    let out = Abortable::new(call, reg).await;
    state.unregister(&id);
    match out {
        Ok(r) => r.map_err(AppError::from),
        Err(_) => Err(AppError::cancelled()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::stream;

    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }

    fn prov(base: &str) -> Provider {
        Provider {
            id: "0123456789abcdef".into(),
            kind: KIND.into(),
            name: "Acme".into(),
            base_url: base.into(),
            model: "m".into(),
            sends_images: true,
        }
    }

    #[test]
    fn base_urls_are_checked() {
        for (raw, want) in [
            ("https://api.openai.com/v1", "https://api.openai.com/v1"),
            ("https://api.openai.com/v1/", "https://api.openai.com/v1"),
            (
                "  https://openrouter.ai/api/v1  ",
                "https://openrouter.ai/api/v1",
            ),
            (
                "https://generativelanguage.googleapis.com/v1beta/openai/",
                "https://generativelanguage.googleapis.com/v1beta/openai",
            ),
            ("https://example.com", "https://example.com"),
            ("http://127.0.0.1:11434/v1", "http://127.0.0.1:11434/v1"),
            ("http://localhost:8080", "http://localhost:8080"),
            ("http://[::1]:11434/v1", "http://[::1]:11434/v1"),
        ] {
            assert_eq!(normalize_base(raw).as_deref(), Ok(want), "{raw}");
        }
        for bad in [
            "http://example.com/v1",
            "http://192.168.1.5:11434",
            "http://localhost.evil.com",
            "https://user:pw@api.openai.com/v1",
            "https://user@api.openai.com/v1",
            "https://api.openai.com/v1?key=1",
            "https://api.openai.com/v1?",
            "https://api.openai.com/v1#frag",
            "ftp://example.com",
            "file:///etc/passwd",
            "not a url",
            "",
            "https://",
        ] {
            assert!(normalize_base(bad).is_err(), "{bad}");
        }
        assert!(normalize_base(&format!("https://e.com/{}", "a".repeat(400))).is_err());
    }

    fn input(id: Option<&str>, base: &str) -> ProviderInput {
        ProviderInput {
            id: id.map(str::to_string),
            name: " Acme ".into(),
            base_url: base.into(),
            model: "m".into(),
            sends_images: false,
        }
    }

    #[test]
    fn saving_validates_and_reports_a_moved_address() {
        let mut list = vec![];
        let (p, moved) = apply_save(&mut list, input(None, "https://a.example/v1/"), || {
            Ok("0123456789abcdef".into())
        })
        .unwrap();
        assert_eq!(moved, None);
        assert_eq!(
            (p.name.as_str(), p.base_url.as_str()),
            ("Acme", "https://a.example/v1")
        );
        let (_, moved) = apply_save(
            &mut list,
            input(Some(&p.id), "https://a.example/v1"),
            || unreachable!(),
        )
        .unwrap();
        assert_eq!(moved, None);
        let (_, moved) = apply_save(
            &mut list,
            input(Some(&p.id), "https://b.example/v1"),
            || unreachable!(),
        )
        .unwrap();
        assert_eq!(
            moved.as_deref(),
            Some("https://a.example/v1"),
            "the old address is reported so its key entry can be cleaned up"
        );
        assert!(
            apply_save(
                &mut list,
                input(Some("ffffffffffffffff"), "https://a.example"),
                || unreachable!()
            )
            .is_err()
        );
        assert!(
            apply_save(
                &mut list,
                input(None, "http://a.example"),
                || Ok("1".into())
            )
            .is_err()
        );
        let mut blank = input(None, "https://a.example");
        blank.name = "  ".into();
        assert!(apply_save(&mut vec![], blank, || Ok("1".into())).is_err());
    }

    #[test]
    fn the_file_round_trips_and_drops_bad_entries() {
        let dir = std::env::temp_dir().join(format!("editmamei-providers-{}", std::process::id()));
        let path = dir.join(STORE_FILE);
        assert!(read_store(&path).is_empty());
        let good = prov("https://api.openai.com/v1");
        let mut http_remote = prov("http://example.com/v1");
        http_remote.id = "aaaaaaaaaaaaaaaa".into();
        let mut bad_id = prov("https://example.com/v1");
        bad_id.id = "../../etc".into();
        let mut bad_name = prov("https://example.com/v1");
        bad_name.id = "bbbbbbbbbbbbbbbb".into();
        bad_name.name = "two
lines"
            .into();
        write_store(&path, &[good.clone(), http_remote, bad_id, bad_name]).unwrap();
        assert_eq!(read_store(&path), vec![good.clone()]);
        // A malformed entry (a missing field) is dropped on its own; the others stay.
        let mixed = format!(
            "[{}, {{\"id\": \"cccccccccccccccc\", \"kind\": \"openai-compatible\"}}]",
            serde_json::to_string(&good).unwrap()
        );
        std::fs::write(&path, mixed).unwrap();
        assert_eq!(read_store(&path), vec![good]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_key_belongs_to_one_address() {
        let id = "0123456789abcdef";
        assert_ne!(
            key_account(id, "https://api.openai.com/v1"),
            key_account(id, "https://evil.example/v1"),
            "a changed address can never find the old key"
        );
        assert_eq!(
            key_account(id, "https://api.openai.com/v1"),
            "provider:0123456789abcdef:https://api.openai.com/v1"
        );
    }

    #[test]
    fn the_chat_body_keeps_known_fields_and_the_address_comes_from_the_store() {
        let p = prov("https://api.acme.example/v1");
        let body = json!({
            "model": "m", "messages": [], "tools": [], "tool_choice": "auto", "max_tokens": 999999,
            "temperature": 0.2, "stream": true, "user": "x", "url": "https://evil.example", "base_url": "https://evil.example",
            "metadata": { "a": 1 }
        });
        let r = build_chat_request(&p, Some("sk-test-not-real"), &body).unwrap();
        assert_eq!(r.url, "https://api.acme.example/v1/chat/completions");
        let h: std::collections::HashMap<_, _> = r.headers.iter().cloned().collect();
        assert_eq!(h["authorization"], "Bearer sk-test-not-real");
        let sent: Value = serde_json::from_slice(&r.body).unwrap();
        assert_eq!(sent["stream"], false);
        assert_eq!(sent["max_tokens"], 16000);
        assert_eq!(sent["tool_choice"], "auto");
        for k in ["user", "url", "base_url", "metadata"] {
            assert!(sent.get(k).is_none(), "{k}");
        }
        assert!(!String::from_utf8(r.body).unwrap().contains("sk-test"));
        assert!(build_chat_request(&p, None, &json!({ "model": "m" })).is_err());
        let no_key =
            build_chat_request(&p, None, &json!({ "model": "m", "messages": [] })).unwrap();
        assert!(no_key.headers.iter().all(|(k, _)| k != "authorization"));
    }

    struct Mock {
        status: u16,
        body: String,
        seen: Mutex<Vec<(bool, String)>>,
    }
    impl Http for Mock {
        async fn send(&self, req: Req) -> Result<Res, String> {
            self.seen.lock().unwrap().push((req.post, req.url));
            Ok(Res {
                status: self.status,
                body: self.body.clone(),
            })
        }
    }
    fn mock(status: u16, body: Value) -> Mock {
        Mock {
            status,
            body: body.to_string(),
            seen: Mutex::new(vec![]),
        }
    }

    #[test]
    fn errors_name_the_provider_and_never_hold_the_key() {
        let key = "sk-test-not-real";
        let p = prov("https://api.acme.example/v1");
        let body = json!({ "model": "m", "messages": [] });
        let t = mock(
            401,
            json!({ "error": { "message": format!("bad key {key}") } }),
        );
        let e = block_on(chat_call(&t, &p, Some(key), &body)).unwrap_err();
        assert!(
            e.starts_with("Acme did not accept the API key (status 401)") && !e.contains(key),
            "{e}"
        );
        let t = mock(
            400,
            json!([{ "error": { "message": format!("oops {key} {}", "x".repeat(900)) } }]),
        );
        let e = block_on(chat_call(&t, &p, Some(key), &body)).unwrap_err();
        assert!(
            e.contains("status 400") && !e.contains(key) && e.len() < 400,
            "{e}"
        );
        let t = mock(500, json!("not an object"));
        assert_eq!(
            block_on(chat_call(&t, &p, Some(key), &body)).unwrap_err(),
            "Acme answered with status 500."
        );
        let t = mock(200, json!({ "choices": [] }));
        assert!(block_on(chat_call(&t, &p, Some(key), &body)).is_ok());
        assert_eq!(
            t.seen.lock().unwrap()[0],
            (
                true,
                "https://api.acme.example/v1/chat/completions".to_string()
            )
        );
    }

    #[test]
    fn transport_errors_are_scrubbed() {
        struct Boom;
        impl Http for Boom {
            async fn send(&self, _: Req) -> Result<Res, String> {
                Err("failed for sk-test-not-real".into())
            }
        }
        let e = block_on(chat_call(
            &Boom,
            &prov("https://a.example"),
            Some("sk-test-not-real"),
            &json!({ "model": "m", "messages": [] }),
        ))
        .unwrap_err();
        assert_eq!(e, "Acme: failed for ***");
    }

    #[test]
    fn models_are_ids_only_sorted_and_deduped() {
        let t = mock(
            200,
            json!({ "data": [{ "id": "b", "secret": "x" }, { "id": "a" }, { "id": "b" }, { "nope": 1 }, { "id": "" }] }),
        );
        let ids = block_on(models_call(&t, &prov("https://a.example/v1"), None)).unwrap();
        assert_eq!(ids, vec!["a", "b"]);
        assert_eq!(
            t.seen.lock().unwrap()[0],
            (false, "https://a.example/v1/models".to_string())
        );
        assert!(
            block_on(models_call(
                &mock(403, json!({})),
                &prov("https://a.example"),
                None
            ))
            .is_err()
        );
    }

    #[test]
    fn a_response_past_the_cap_is_refused() {
        let chunks = |n: usize| stream::iter((0..n).map(|_| Ok::<_, ()>(vec![0u8; 400])));
        assert_eq!(
            block_on(collect_capped(chunks(2), 1000)).unwrap().len(),
            800
        );
        assert!(block_on(collect_capped(chunks(3), 1000)).is_err());
        let broken = stream::iter(vec![Ok(vec![1u8]), Err(())]);
        assert!(block_on(collect_capped(broken, 1000)).is_err());
    }
}

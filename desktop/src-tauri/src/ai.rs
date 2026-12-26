//! Model providers for the chat. All HTTP happens here, never in the webview.
//!
//! - Ollama: loopback only unless the user allows another host. Requests are rebuilt from an allowlist of
//!   fields, the reply streams to the main window line by line as `ai://chunk` events.
//! - Anthropic: the API key lives in the OS keychain (Windows Credential Manager). Commands set, clear and
//!   report whether a key exists; none returns it. The endpoint is fixed in this file and the key is only
//!   ever put in the `x-api-key` header of a request to it.

use futures_util::StreamExt;
use futures_util::future::{AbortHandle, Abortable};
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State, Url};

use crate::error::AppError;
use crate::providers::{ModelInfo, ModelListing, hidden_char};
use crate::util::is_loopback_host;

const KEY_ACCOUNT: &str = "anthropic";
const ANTHROPIC_URL: &str = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_MODELS_URL: &str = "https://api.anthropic.com/v1/models?limit=1000";
const ANTHROPIC_VERSION: &str = "2023-06-01";
const MAX_KEY_LEN: usize = 512;
const MAX_LINE: usize = 4_000_000;
const DEFAULT_MAX_TOKENS: u64 = 4096;
const MAX_MAX_TOKENS: u64 = 16_000;
/// The only beta features a chat request may ask for (as `betas` in the window's body; sent as the `anthropic-beta`
/// header): readable notes between tool calls, keeping a request when an earlier turn changed, and the fallback model
/// for a declined request. Anything else is dropped.
const ANTHROPIC_BETAS: &[&str] = &[
    "thinking-display-updates-2026-08-18",
    "thinking-binding-controls-2026-08-01",
    "server-side-fallback-2026-07-01",
];

/// How many stops without a request are remembered.
const MAX_EARLY_STOPS: usize = 32;

/// In-flight requests by id (so `ai_cancel` can stop one) and the "allow another host" choice.
/// The choice lives here, set by its own command from Settings; a chat call cannot carry its own.
#[derive(Default)]
pub struct AiState {
    inflight: Mutex<HashMap<String, AbortHandle>>,
    /// Stops that came before their request was registered (a large body takes a moment to read), newest last.
    early: Mutex<VecDeque<String>>,
    allow_remote: AtomicBool,
}

impl AiState {
    fn remote(&self) -> bool {
        self.allow_remote.load(Ordering::SeqCst)
    }

    /// Registers a cancellable request under `id`; `ai_cancel` aborts it, also one that came just before this.
    pub(crate) fn register(
        &self,
        id: &str,
    ) -> Result<futures_util::future::AbortRegistration, String> {
        let busy = "The chat is busy. Try again in a moment.";
        let (handle, reg) = AbortHandle::new_pair();
        // Held together with `early`, so a stop finds the request in one of the two.
        let mut inflight = self.inflight.lock().map_err(|_| busy.to_string())?;
        let mut early = self.early.lock().map_err(|_| busy.to_string())?;
        if let Some(i) = early.iter().position(|e| e == id) {
            early.remove(i);
            handle.abort();
        } else {
            inflight.insert(id.to_string(), handle);
        }
        Ok(reg)
    }

    /// Stops the request with this id, or remembers to when it is not registered yet.
    pub(crate) fn cancel(&self, id: &str) {
        let Ok(mut inflight) = self.inflight.lock() else {
            return;
        };
        if let Some(h) = inflight.remove(id) {
            h.abort();
        } else if let Ok(mut early) = self.early.lock() {
            // A stop for a request that is already done stays here unused: only the newest few are kept.
            if early.len() >= MAX_EARLY_STOPS {
                early.pop_front();
            }
            early.push_back(truncate(id, 64));
        }
    }

    pub(crate) fn unregister(&self, id: &str) {
        if let Ok(mut m) = self.inflight.lock() {
            m.remove(id);
        }
    }
}

#[tauri::command]
pub fn ai_set_allow_remote(state: State<'_, AiState>, allow: bool) {
    state.allow_remote.store(allow, Ordering::SeqCst);
}

// ---------------------------------------------------------------------------------------------
// Ollama
// ---------------------------------------------------------------------------------------------

/// The base URL when it is acceptable: http(s), no credentials, and loopback unless `allow_remote`.
pub fn check_ollama_base(base: &str, allow_remote: bool) -> Result<Url, String> {
    let url: Url = base
        .trim()
        .parse()
        .map_err(|_| "The Ollama address is not a valid URL.".to_string())?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("The Ollama address must start with http:// or https://.".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("The Ollama address must not contain a user name or password.".into());
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("The Ollama address must not have a query or fragment.".into());
    }
    let loopback = is_loopback_host(url.host_str());
    if !loopback && !allow_remote {
        return Err(
            "Only this computer (127.0.0.1, localhost or ::1) is allowed unless you turn on \"Allow another host\"."
                .into(),
        );
    }
    Ok(url)
}

fn ollama_endpoint(base: &Url, path: &str) -> Result<Url, String> {
    let mut b = base.clone();
    let p = b.path().trim_end_matches('/').to_string();
    b.set_path(&format!("{p}/{path}"));
    Ok(b)
}

/// The client for one request to `url`. An address on this computer bypasses any system or environment proxy, so what is
/// sent to it (a conversation, a key over plain http) never leaves the machine.
pub(crate) fn client(
    url: &str,
    connect_secs: u64,
    total_secs: Option<u64>,
) -> Result<reqwest::Client, String> {
    let mut b = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(connect_secs))
        .redirect(reqwest::redirect::Policy::none());
    if is_loopback_host(Url::parse(url).ok().as_ref().and_then(Url::host_str)) {
        b = b.no_proxy();
    }
    if let Some(t) = total_secs {
        b = b.timeout(Duration::from_secs(t));
    }
    b.build()
        .map_err(|e| format!("Could not set up the network client ({e})."))
}

pub(crate) fn pick(body: &Value, keys: &[&str]) -> Map<String, Value> {
    let mut out = Map::new();
    if let Some(obj) = body.as_object() {
        for k in keys {
            if let Some(v) = obj.get(*k) {
                out.insert((*k).to_string(), v.clone());
            }
        }
    }
    out
}

/// The `/api/chat` body: only known fields, `stream` forced on, `options` limited to two numbers.
pub fn ollama_chat_body(body: &Value) -> Result<Value, String> {
    let mut out = pick(body, &["model", "messages", "tools", "think"]);
    if !out.get("model").is_some_and(Value::is_string)
        || !out.get("messages").is_some_and(Value::is_array)
    {
        return Err("The chat request needs a model and messages.".into());
    }
    if let Some(opts) = body.get("options").and_then(Value::as_object) {
        let mut o = Map::new();
        for k in ["num_ctx", "temperature"] {
            if let Some(v) = opts.get(k).filter(|v| v.is_number()) {
                o.insert(k.to_string(), v.clone());
            }
        }
        out.insert("options".into(), Value::Object(o));
    }
    out.insert("stream".into(), Value::Bool(true));
    Ok(Value::Object(out))
}

#[derive(Serialize)]
pub struct OllamaModel {
    name: String,
    size: u64,
}

#[tauri::command]
pub async fn ollama_list(
    state: State<'_, AiState>,
    base_url: String,
) -> Result<Vec<OllamaModel>, AppError> {
    let url = ollama_endpoint(&check_ollama_base(&base_url, state.remote())?, "api/tags")?;
    let res = client(url.as_str(), 4, Some(15))?
        .get(url)
        .send()
        .await
        .map_err(|_| "Ollama did not answer. Is it running?".to_string())?;
    if !res.status().is_success() {
        return Err(format!("Ollama answered with status {}.", res.status().as_u16()).into());
    }
    let v: Value = res
        .json()
        .await
        .map_err(|_| "Ollama sent an unreadable list.".to_string())?;
    Ok(v.get("models")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    let name = m.get("name")?.as_str()?;
                    if !is_chat_model(name) {
                        return None;
                    }
                    Some(OllamaModel {
                        name: name.to_string(),
                        size: m.get("size").and_then(Value::as_u64).unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default())
}

/// Embedding models (`nomic-embed-text`, `qwen3-embedding`, `embeddinggemma`, ...) can't chat, so the model list
/// leaves them out. Every one in Ollama's library carries "embed" in its name.
fn is_chat_model(name: &str) -> bool {
    !name.to_ascii_lowercase().contains("embed")
}

/// The capabilities Ollama reports for a model (`completion`, `tools`, `vision`, ...).
#[tauri::command]
pub async fn ollama_show(
    state: State<'_, AiState>,
    base_url: String,
    model: String,
) -> Result<OllamaModelDetails, AppError> {
    let url = ollama_endpoint(&check_ollama_base(&base_url, state.remote())?, "api/show")?;
    let res = client(url.as_str(), 4, Some(20))?
        .post(url)
        .json(&json!({ "model": model }))
        .send()
        .await
        .map_err(|_| "Ollama did not answer. Is it running?".to_string())?;
    if !res.status().is_success() {
        return Err(format!("Ollama answered with status {}.", res.status().as_u16()).into());
    }
    let v: Value = res
        .json()
        .await
        .map_err(|_| "Ollama sent an unreadable answer.".to_string())?;
    Ok(ollama_details(&v))
}

/// What `/api/show` says about a model: its capabilities ("tools", "vision", "thinking"...) and the longest
/// context it was trained for, when the model info names one.
#[derive(Debug, PartialEq, Serialize)]
pub struct OllamaModelDetails {
    pub capabilities: Vec<String>,
    pub context_length: Option<u64>,
}

fn ollama_details(v: &Value) -> OllamaModelDetails {
    let capabilities = v
        .get("capabilities")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|c| c.as_str().map(|s| truncate(s, 40)))
                .take(32)
                .collect()
        })
        .unwrap_or_default();
    // The key is "<architecture>.context_length", e.g. "llama.context_length".
    let context_length = v
        .get("model_info")
        .and_then(Value::as_object)
        .and_then(|o| {
            o.iter()
                .find(|(k, _)| k.ends_with(".context_length"))
                .and_then(|(_, n)| n.as_u64())
        })
        .filter(|n| (1..=100_000_000).contains(n));
    OllamaModelDetails {
        capabilities,
        context_length,
    }
}

/// Streams `/api/chat`: each complete NDJSON line is emitted as `ai://chunk` `{ id, line }`.
/// Resolves when the stream ends; a cancelled request fails with the code `cancelled`.
#[tauri::command]
pub async fn ollama_chat(
    app: AppHandle,
    state: State<'_, AiState>,
    id: String,
    base_url: String,
    body: Value,
) -> Result<(), AppError> {
    let url = ollama_endpoint(&check_ollama_base(&base_url, state.remote())?, "api/chat")?;
    let payload = ollama_chat_body(&body)?;
    let (handle, reg) = AbortHandle::new_pair();
    state
        .inflight
        .lock()
        .map_err(|_| "The chat is busy. Try again in a moment.".to_string())?
        .insert(id.clone(), handle);
    let run = async {
        let res = client(url.as_str(), 4, None)?
            .post(url)
            .json(&payload)
            .send()
            .await
            .map_err(|_| "Ollama did not answer. Is it running?".to_string())?;
        if !res.status().is_success() {
            let status = res.status().as_u16();
            let text = res.text().await.unwrap_or_default();
            let detail = serde_json::from_str::<Value>(&text)
                .ok()
                .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            return Err(format!(
                "Ollama answered with status {status}. {}",
                truncate(&detail, 300)
            ));
        }
        let mut stream = res.bytes_stream();
        let mut buf: Vec<u8> = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| "The connection to Ollama broke.".to_string())?;
            buf.extend_from_slice(&chunk);
            while let Some(nl) = buf.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = buf.drain(..=nl).collect();
                let text = String::from_utf8_lossy(&line[..line.len() - 1])
                    .trim()
                    .to_string();
                if !text.is_empty() {
                    let _ = app.emit_to("main", "ai://chunk", json!({ "id": id, "line": text }));
                }
            }
            if buf.len() > MAX_LINE {
                return Err("Ollama sent a line that is too long.".into());
            }
        }
        let tail = String::from_utf8_lossy(&buf).trim().to_string();
        if !tail.is_empty() {
            let _ = app.emit_to("main", "ai://chunk", json!({ "id": id, "line": tail }));
        }
        // The window waits for this: the last lines are in before it reads the reply.
        let _ = app.emit_to("main", "ai://end", json!({ "id": id }));
        Ok(())
    };
    let out = Abortable::new(run, reg).await;
    if let Ok(mut m) = state.inflight.lock() {
        m.remove(&id);
    }
    match out {
        Ok(r) => r.map_err(AppError::from),
        Err(_) => Err(AppError::cancelled()),
    }
}

#[tauri::command]
pub fn ai_cancel(state: State<'_, AiState>, id: String) {
    state.cancel(&id);
}

pub(crate) fn truncate(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

// ---------------------------------------------------------------------------------------------
// Anthropic
// ---------------------------------------------------------------------------------------------

/// A key that can be stored: trimmed, non-empty, printable ASCII without spaces, not absurdly long.
pub fn validate_key(raw: &str) -> Result<String, String> {
    let key = raw.trim();
    if key.is_empty() {
        return Err("The key is empty.".into());
    }
    if key.len() > MAX_KEY_LEN || !key.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("That does not look like an API key.".into());
    }
    Ok(key.to_string())
}

/// Keychain calls can block (a locked or slow store), so they run off the async runtime's threads.
pub(crate) async fn keychain<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "The system keychain did not answer.".to_string())?
}

#[tauri::command]
pub async fn anthropic_key_set(key: String) -> Result<(), AppError> {
    let key = validate_key(&key)?;
    keychain(move || {
        crate::keystore::store()
            .write(KEY_ACCOUNT, &key)
            .map_err(|_| "The key could not be saved to the system keychain.".to_string())
    })
    .await
    .map_err(AppError::from)
}

#[tauri::command]
pub async fn anthropic_key_clear() -> Result<(), AppError> {
    keychain(|| {
        crate::keystore::store()
            .delete(KEY_ACCOUNT)
            .map_err(|_| "The key could not be removed from the system keychain.".to_string())
    })
    .await
    .map_err(AppError::from)
}

#[tauri::command]
pub async fn anthropic_key_is_set() -> bool {
    // From the saved-key list when it knows; the keychain is opened only for a key it has not seen.
    keychain(|| Ok(crate::keystore::store().is_set(KEY_ACCOUNT)))
        .await
        .unwrap_or(false)
}

pub struct HttpRequest {
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

/// The one seam to the network for Anthropic, so tests can stand in for it.
trait Transport {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String>;
}

struct ReqwestTransport;

impl Transport for ReqwestTransport {
    async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
        let mut r = client(&req.url, 10, Some(300))?.post(&req.url);
        for (k, v) in &req.headers {
            r = r.header(k, v);
        }
        let res = r
            .body(req.body)
            .send()
            .await
            .map_err(|_| "The request to Anthropic could not be sent.".to_string())?;
        let status = res.status().as_u16();
        let body = res
            .text()
            .await
            .map_err(|_| "Anthropic sent an unreadable answer.".to_string())?;
        Ok(HttpResponse { status, body })
    }
}

/// The Messages API body from the window's (known fields only, no streaming), and the `anthropic-beta` header it asks for.
pub(crate) fn anthropic_body(body: &Value) -> Result<(Map<String, Value>, Option<String>), String> {
    let mut out = pick(
        body,
        &[
            "model",
            "max_tokens",
            "system",
            "messages",
            "tools",
            "temperature",
            "thinking",
            "output_config",
            "fallbacks",
        ],
    );
    if !out.get("model").is_some_and(Value::is_string)
        || !out.get("messages").is_some_and(Value::is_array)
    {
        return Err("The chat request needs a model and messages.".into());
    }
    let max = out
        .get("max_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_MAX_TOKENS)
        .clamp(1, MAX_MAX_TOKENS);
    out.insert("max_tokens".into(), json!(max));
    out.insert("stream".into(), Value::Bool(false));
    // Only names from the fixed list reach the header, each once, in the list's order.
    let asked: Vec<&str> = body
        .get("betas")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let betas: Vec<&str> = ANTHROPIC_BETAS
        .iter()
        .copied()
        .filter(|b| asked.contains(b))
        .collect();
    Ok((out, (!betas.is_empty()).then(|| betas.join(","))))
}

/// The Messages API request for a body from the window, with the person's own Anthropic key.
pub fn build_anthropic_request(key: &str, body: &Value) -> Result<HttpRequest, String> {
    let (out, betas) = anthropic_body(body)?;
    let mut headers = vec![
        ("x-api-key".into(), key.to_string()),
        ("anthropic-version".into(), ANTHROPIC_VERSION.into()),
        ("content-type".into(), "application/json".into()),
    ];
    if let Some(betas) = betas {
        headers.push(("anthropic-beta".into(), betas));
    }
    Ok(HttpRequest {
        url: ANTHROPIC_URL.to_string(),
        headers,
        body: serde_json::to_vec(&Value::Object(out))
            .map_err(|_| "The request could not be encoded.".to_string())?,
    })
}

/// Sends one Messages request. Failures are one sentence with the API's own message; the key is scrubbed.
async fn anthropic_call<T: Transport>(t: &T, key: &str, body: &Value) -> Result<Value, String> {
    let req = build_anthropic_request(key, body)?;
    let res = t.send(req).await.map_err(|e| e.replace(key, "***"))?;
    if res.status != 200 {
        let msg = serde_json::from_str::<Value>(&res.body)
            .ok()
            .and_then(|v| {
                v.pointer("/error/message")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .unwrap_or_default();
        let msg = truncate(&msg.replace(key, "***"), 300);
        return Err(match res.status {
            401 | 403 => "Anthropic did not accept the API key.".to_string(),
            429 => format!("Anthropic says the rate limit was reached. {msg}"),
            s => format!("Anthropic answered with status {s}. {msg}"),
        });
    }
    serde_json::from_str(&res.body).map_err(|_| "Anthropic sent an unreadable answer.".to_string())
}

/// The models the stored Anthropic key can use, from `GET /v1/models`.
#[tauri::command]
pub async fn anthropic_models() -> Result<Vec<ModelListing>, AppError> {
    let key = keychain(|| {
        crate::keystore::store()
            .read(KEY_ACCOUNT)
            .ok()
            .flatten()
            .ok_or_else(|| "No Anthropic API key is saved. Add one in Settings.".to_string())
    })
    .await?;
    let res = client(ANTHROPIC_MODELS_URL, 10, Some(30))?
        .get(ANTHROPIC_MODELS_URL)
        .header("x-api-key", &key)
        .header("anthropic-version", ANTHROPIC_VERSION)
        .send()
        .await
        .map_err(|_| "Anthropic did not answer.".to_string())?;
    let status = res.status().as_u16();
    if status == 401 || status == 403 {
        return Err("Anthropic did not accept the API key.".to_string().into());
    }
    if status != 200 {
        return Err(format!("Anthropic answered with status {status}.").into());
    }
    let body = res
        .bytes()
        .await
        .map_err(|_| "Anthropic sent an unreadable model list.".to_string())?;
    if body.len() > MAX_ANTHROPIC_MODELS_BYTES {
        return Err("Anthropic sent a model list that is too large."
            .to_string()
            .into());
    }
    let v: Value = serde_json::from_slice(&body)
        .map_err(|_| "Anthropic sent an unreadable model list.".to_string())?;
    Ok(anthropic_listings(&v))
}

const MAX_ANTHROPIC_MODELS_BYTES: usize = 1024 * 1024;

/// Anthropic's model list. Every listed model takes tools and images; a context or output size is kept when the
/// list reports one.
fn anthropic_listings(v: &Value) -> Vec<ModelListing> {
    let size = |m: &Value, k: &str| {
        m.get(k)
            .and_then(Value::as_u64)
            .filter(|n| (1..=100_000_000).contains(n))
    };
    let mut out: Vec<ModelListing> = v
        .get("data")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    let id = m.get("id").and_then(Value::as_str)?;
                    let id = id.trim();
                    if id.is_empty() || id.len() > 200 || id.chars().any(hidden_char) {
                        return None;
                    }
                    Some(ModelListing {
                        id: id.to_string(),
                        name: m
                            .get("display_name")
                            .and_then(Value::as_str)
                            .filter(|n| !n.chars().any(hidden_char))
                            .map(|n| truncate(n, 120)),
                        info: ModelInfo {
                            context_window: size(m, "max_input_tokens"),
                            max_output: size(m, "max_tokens"),
                            tools: Some(true),
                            images: Some(true),
                            reasoning: None,
                        },
                    })
                })
                .take(1000)
                .collect()
        })
        .unwrap_or_default();
    // Anthropic lists newest first; a repeat anywhere in the list is dropped, keeping that order.
    let mut seen = std::collections::HashSet::new();
    out.retain(|m| seen.insert(m.id.clone()));
    out
}

/// One Messages API call with the stored key. Returns the response JSON.
#[tauri::command]
pub async fn anthropic_chat(
    state: State<'_, AiState>,
    id: String,
    body: Value,
) -> Result<Value, AppError> {
    let key = keychain(|| {
        crate::keystore::store()
            .read(KEY_ACCOUNT)
            .ok()
            .flatten()
            .ok_or_else(|| "No Anthropic API key is saved. Add one in Settings.".to_string())
    })
    .await?;
    let (handle, reg) = AbortHandle::new_pair();
    state
        .inflight
        .lock()
        .map_err(|_| "The chat is busy. Try again in a moment.".to_string())?
        .insert(id.clone(), handle);
    let out = Abortable::new(anthropic_call(&ReqwestTransport, &key, &body), reg).await;
    if let Ok(mut m) = state.inflight.lock() {
        m.remove(&id);
    }
    match out {
        Ok(r) => r.map_err(AppError::from),
        Err(_) => Err(AppError::cancelled()),
    }
}

#[cfg(test)]
mod tests {

    #[test]
    fn embedding_models_are_not_chat_models() {
        for name in [
            "nomic-embed-text:latest",
            "qwen3-embedding:0.6b",
            "embeddinggemma:latest",
        ] {
            assert!(!is_chat_model(name), "{name}");
        }
        for name in ["qwen3-vl:4b-instruct", "gemma4:e4b", "granite4.2:8b"] {
            assert!(is_chat_model(name), "{name}");
        }
    }
    use super::*;
    use std::sync::Mutex;

    /// Answers every request on a free port of this computer with `word`.
    fn answers(word: &'static str) -> u16 {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let _ = stream.read(&mut [0; 4096]);
                let n = word.len();
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\ncontent-length: {n}\r\nconnection: close\r\n\r\n{word}"
                );
            }
        });
        port
    }

    /// Run by the test below in a process of its own: the proxy is set in the environment, which all tests share.
    #[test]
    #[ignore = "a part of nothing_for_this_computer_goes_to_a_proxy"]
    fn asks_with_a_proxy_set() {
        let asked = std::env::var("TEST_ASK_URL").unwrap();
        let word = tauri::async_runtime::block_on(async {
            let c = client(&asked, 4, Some(10)).unwrap();
            c.get(&asked).send().await.unwrap().text().await.unwrap()
        });
        println!("answered by: {word}.");
    }

    #[test]
    fn nothing_for_this_computer_goes_to_a_proxy() {
        let (proxy, ollama) = (answers("proxy"), answers("ollama"));
        let ask = |url: String| {
            let mut c = std::process::Command::new(std::env::current_exe().unwrap());
            for name in [
                "NO_PROXY",
                "no_proxy",
                "HTTP_PROXY",
                "ALL_PROXY",
                "all_proxy",
            ] {
                c.env_remove(name);
            }
            let out = c
                .args(["--exact", "ai::tests::asks_with_a_proxy_set"])
                .args(["--ignored", "--nocapture"])
                .env("http_proxy", format!("http://127.0.0.1:{proxy}"))
                .env("TEST_ASK_URL", url)
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        for host in ["127.0.0.1", "localhost"] {
            let said = ask(format!("http://{host}:{ollama}/api/tags"));
            assert!(said.contains("answered by: ollama."), "{host}: {said}");
        }
        // The proxy is really in use: an address on another computer goes through it.
        let said = ask("http://ollama.invalid:11434/api/tags".into());
        assert!(said.contains("answered by: proxy."), "{said}");
    }

    #[test]
    fn ollama_base_is_loopback_unless_allowed() {
        for ok in [
            "http://127.0.0.1:11434",
            "http://localhost:11434/",
            "http://[::1]:11434",
        ] {
            assert!(check_ollama_base(ok, false).is_ok(), "{ok}");
        }
        for bad in [
            "http://192.168.1.5:11434",
            "https://example.com",
            "http://localhost.evil.com",
        ] {
            assert!(check_ollama_base(bad, false).is_err(), "{bad}");
            assert!(check_ollama_base(bad, true).is_ok(), "{bad} allowed");
        }
        for never in [
            "ftp://127.0.0.1",
            "file:///etc/passwd",
            "http://user:pw@127.0.0.1:11434",
            "http://127.0.0.1:11434/?x=1",
            "not a url",
        ] {
            assert!(check_ollama_base(never, true).is_err(), "{never}");
        }
    }

    #[test]
    fn ollama_endpoint_keeps_a_path_prefix() {
        let base = check_ollama_base("http://127.0.0.1:11434/", false).unwrap();
        assert_eq!(
            ollama_endpoint(&base, "api/tags").unwrap().as_str(),
            "http://127.0.0.1:11434/api/tags"
        );
        let base = check_ollama_base("http://127.0.0.1:8080/ollama", false).unwrap();
        assert_eq!(
            ollama_endpoint(&base, "api/chat").unwrap().path(),
            "/ollama/api/chat"
        );
    }

    #[test]
    fn ollama_body_is_rebuilt_from_known_fields() {
        let b = ollama_chat_body(&json!({
            "model": "m", "messages": [], "tools": [], "stream": false,
            "options": { "num_ctx": 4096, "temperature": 0.2, "evil": 1 }, "keep_alive": -1, "host": "x"
        }))
        .unwrap();
        assert_eq!(b["stream"], true);
        assert_eq!(b["options"], json!({ "num_ctx": 4096, "temperature": 0.2 }));
        assert!(b.get("keep_alive").is_none() && b.get("host").is_none());
        assert!(ollama_chat_body(&json!({ "messages": [] })).is_err());
    }

    #[test]
    fn keys_are_checked_before_storing() {
        assert_eq!(
            validate_key("  sk-ant-test-not-real \n").unwrap(),
            "sk-ant-test-not-real"
        );
        for bad in [
            "",
            "   ",
            "has space inside",
            "tab\there",
            "caf\u{e9}",
            &"k".repeat(600),
        ] {
            assert!(validate_key(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn anthropic_model_list_keeps_ids_names_and_sizes() {
        let v = json!({ "data": [
            { "id": "claude-a", "display_name": "Claude A", "max_input_tokens": 1000000, "max_tokens": 64000 },
            { "id": "claude-b" },
            { "id": "" },
            { "nope": 1 }
        ] });
        let l = anthropic_listings(&v);
        assert_eq!(l.len(), 2);
        assert_eq!(l[0].name.as_deref(), Some("Claude A"));
        assert_eq!(
            (l[0].info.context_window, l[0].info.max_output),
            (Some(1000000), Some(64000))
        );
        assert_eq!(
            (l[1].info.context_window, l[1].info.tools, l[1].info.images),
            (None, Some(true), Some(true))
        );
    }

    #[test]
    fn ollama_details_read_capabilities_and_the_context_length() {
        let v = json!({ "capabilities": ["completion", "tools", "vision"],
                        "model_info": { "general.architecture": "llama", "llama.context_length": 131072 } });
        assert_eq!(
            ollama_details(&v),
            OllamaModelDetails {
                capabilities: vec!["completion".into(), "tools".into(), "vision".into()],
                context_length: Some(131072)
            }
        );
        assert_eq!(
            ollama_details(&json!({})),
            OllamaModelDetails {
                capabilities: vec![],
                context_length: None
            }
        );
    }

    #[test]
    fn anthropic_request_shape() {
        let body = json!({
            "model": "some-model", "max_tokens": 999999, "system": "s", "messages": [{ "role": "user", "content": "hi" }],
            "tools": [], "stream": true, "metadata": { "user_id": "x" }, "url": "https://evil.example"
        });
        let r = build_anthropic_request("sk-ant-test-not-real", &body).unwrap();
        assert_eq!(r.url, "https://api.anthropic.com/v1/messages");
        let h: HashMap<_, _> = r.headers.iter().cloned().collect();
        assert_eq!(h["x-api-key"], "sk-ant-test-not-real");
        assert_eq!(h["anthropic-version"], "2023-06-01");
        let sent: Value = serde_json::from_slice(&r.body).unwrap();
        assert_eq!(sent["stream"], false);
        assert_eq!(sent["max_tokens"], 16000);
        assert!(sent.get("metadata").is_none() && sent.get("url").is_none());
        assert!(
            !String::from_utf8(r.body).unwrap().contains("sk-ant-test"),
            "the key never goes in the body"
        );
        assert!(build_anthropic_request("k", &json!({ "model": "m" })).is_err());
    }

    #[test]
    fn anthropic_request_keeps_the_cache_marks_inside_the_known_fields() {
        let mark = json!({ "type": "ephemeral" });
        let body = json!({
            "model": "m",
            "system": [{ "type": "text", "text": "s", "cache_control": mark }],
            "messages": [{ "role": "user", "content": [{ "type": "text", "text": "hi", "cache_control": mark }] }],
            "tools": [{ "name": "t", "input_schema": { "type": "object" }, "cache_control": mark }]
        });
        let r = build_anthropic_request("k", &body).unwrap();
        let sent: Value = serde_json::from_slice(&r.body).unwrap();
        assert_eq!(sent["system"][0]["cache_control"], mark);
        assert_eq!(sent["messages"][0]["content"][0]["cache_control"], mark);
        assert_eq!(sent["tools"][0]["cache_control"], mark);
    }

    #[test]
    fn anthropic_request_carries_thinking_effort_fallbacks_and_only_known_betas() {
        let body = json!({
            "model": "m",
            "messages": [],
            "thinking": { "type": "adaptive", "display": "updates" },
            "output_config": { "effort": "medium" },
            "fallbacks": "default",
            "betas": ["server-side-fallback-2026-07-01", "evil\r\nx-api-key: stolen", "thinking-display-updates-2026-08-18", 7, "server-side-fallback-2026-07-01"]
        });
        let r = build_anthropic_request("k", &body).unwrap();
        let sent: Value = serde_json::from_slice(&r.body).unwrap();
        assert_eq!(sent["thinking"]["display"], "updates");
        assert_eq!(sent["output_config"]["effort"], "medium");
        assert_eq!(sent["fallbacks"], "default");
        assert!(
            sent.get("betas").is_none(),
            "betas travel as a header, not in the body"
        );
        let h: std::collections::HashMap<_, _> = r.headers.iter().cloned().collect();
        assert_eq!(
            h["anthropic-beta"],
            "thinking-display-updates-2026-08-18,server-side-fallback-2026-07-01"
        );
        let plain = build_anthropic_request(
            "k",
            &json!({ "model": "m", "messages": [], "betas": ["nope"] }),
        )
        .unwrap();
        assert!(!plain.headers.iter().any(|(k, _)| k == "anthropic-beta"));
    }

    struct Mock {
        status: u16,
        body: String,
        seen: Mutex<Vec<HttpRequest>>,
    }
    impl Transport for Mock {
        async fn send(&self, req: HttpRequest) -> Result<HttpResponse, String> {
            self.seen.lock().unwrap().push(req);
            Ok(HttpResponse {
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
    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tauri::async_runtime::block_on(f)
    }
    const BODY: &str = r#"{"model":"m","messages":[{"role":"user","content":"hi"}]}"#;

    #[test]
    fn anthropic_success_goes_through_the_mock_only() {
        let t = mock(
            200,
            json!({ "content": [{ "type": "text", "text": "hello" }], "stop_reason": "end_turn" }),
        );
        let out = block_on(anthropic_call(
            &t,
            "sk-ant-test-not-real",
            &serde_json::from_str(BODY).unwrap(),
        ))
        .unwrap();
        assert_eq!(out["content"][0]["text"], "hello");
        let seen = t.seen.lock().unwrap();
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].url, "https://api.anthropic.com/v1/messages");
    }

    #[test]
    fn anthropic_errors_are_one_sentence_without_the_key() {
        let key = "sk-ant-test-not-real";
        let t = mock(
            401,
            json!({ "error": { "message": format!("invalid x-api-key {key}") } }),
        );
        let e = block_on(anthropic_call(
            &t,
            key,
            &serde_json::from_str(BODY).unwrap(),
        ))
        .unwrap_err();
        assert_eq!(e, "Anthropic did not accept the API key.");
        let t = mock(
            400,
            json!({ "error": { "message": format!("bad request near {key}") } }),
        );
        let e = block_on(anthropic_call(
            &t,
            key,
            &serde_json::from_str(BODY).unwrap(),
        ))
        .unwrap_err();
        assert!(e.contains("status 400") && !e.contains(key), "{e}");
        let t = mock(200, json!("not an object"));
        assert!(
            block_on(anthropic_call(
                &t,
                key,
                &serde_json::from_str(BODY).unwrap()
            ))
            .is_ok()
        );
    }
}

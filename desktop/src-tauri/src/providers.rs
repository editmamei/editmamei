//! Saved chat providers that speak the OpenAI Chat Completions API (OpenAI, Gemini, OpenRouter, any other).
//!
//! The list lives in a JSON file in the app's config folder, written only by the commands here after they validate
//! it. The window names a provider by id; the address a request goes to is read from this file, never from a
//! request body. Each provider's API key is its own keychain entry: it is never written to the file, never returned
//! to the window and never put in an error. The one exception is Editmamei AI: its key lives in a file in the same
//! folder (see `key_file`), so an update of the app never raises a keychain prompt.

use futures_util::future::Abortable;
use futures_util::{Stream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, Url};

use crate::ai::{AiState, client, keychain, pick, truncate, validate_key};
use crate::error::AppError;
use crate::util::is_loopback_host;

const KIND: &str = "openai-compatible";
const STORE_FILE: &str = "providers.json";
const MAX_PROVIDERS: usize = 20;
const MAX_NAME: usize = 60;
const MAX_URL: usize = 300;
const MAX_MODEL: usize = 200;
const MAX_MODELS: usize = 1000;
/// The most models one provider can have switched on for the chat.
const MAX_CHOSEN_MODELS: usize = 100;
/// The largest token count a model setting may hold (a context window or an output limit).
const MAX_TOKENS_SETTING: u64 = 100_000_000;
/// The provider file's size limit, for reading and writing alike: the largest list the limits allow (20 providers,
/// 100 models each, the longest ids and every setting filled) fits with room to spare.
const MAX_STORE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_MODELS_BYTES: usize = 4 * 1024 * 1024;
const MAX_CHAT_BYTES: usize = 4 * 1024 * 1024;
const MAX_TOKENS_CAP: u64 = 16_000;
const MAX_BALANCE_BYTES: usize = 64 * 1024;
/// The hosted Editmamei AI endpoint. Its key is kept in a file, not in the keychain.
const EDITMAMEI_AI_BASE: &str = "https://ai.editmamei.com/v1";
const KEY_FILE: &str = "editmamei-ai-key.json";
const MAX_KEY_FILE_BYTES: u64 = 4 * 1024;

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
    /// Which OpenAI API the chat uses: "auto", "chat" (Chat Completions) or "responses". Older files have none.
    #[serde(default = "default_api")]
    pub api: String,
    /// The reasoning effort asked for: "default" (none sent), or one of REASONING_EFFORTS.
    #[serde(default = "default_reasoning")]
    pub reasoning: String,
    /// The models switched on for the chat. A file from before there could be several has none: `read_store`
    /// makes its one `model` the first, with this entry's image, API and effort settings.
    #[serde(default)]
    pub models: Vec<ProviderModel>,
}

/// What is known about one model: from the provider's model list, or set by the person. Each field is unknown
/// (None) unless one of them said.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ModelInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_window: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_output: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub images: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<bool>,
}

/// A model switched on for the chat: what the provider reported about it, what the person set (which wins), and
/// the API and reasoning effort its requests use.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProviderModel {
    pub id: String,
    #[serde(default)]
    pub reported: ModelInfo,
    #[serde(default)]
    pub own: ModelInfo,
    #[serde(default = "default_api")]
    pub api: String,
    #[serde(default = "default_reasoning")]
    pub effort: String,
}

/// One entry of a provider's model list, with what the list said about it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ModelListing {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub info: ModelInfo,
}

/// What the window sends to add or change a provider. `id` is absent for a new one. `models`, when present,
/// replaces the models switched on for the chat.
#[derive(Debug, Deserialize)]
pub struct ProviderInput {
    pub id: Option<String>,
    pub name: String,
    pub base_url: String,
    pub model: String,
    pub sends_images: bool,
    #[serde(default = "default_api")]
    pub api: String,
    #[serde(default = "default_reasoning")]
    pub reasoning: String,
    #[serde(default)]
    pub models: Option<Vec<ProviderModel>>,
}

const APIS: [&str; 3] = ["auto", "chat", "responses"];
/// The efforts a request may carry (both APIs use the same words).
const REASONING_EFFORTS: [&str; 6] = ["none", "minimal", "low", "medium", "high", "xhigh"];

fn default_api() -> String {
    "auto".into()
}

fn default_reasoning() -> String {
    "default".into()
}

fn is_api(v: &str) -> bool {
    APIS.contains(&v)
}

fn is_reasoning_setting(v: &str) -> bool {
    v == "default" || REASONING_EFFORTS.contains(&v)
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

fn valid_info(i: &ModelInfo) -> bool {
    let tokens_ok = |v: Option<u64>| v.is_none_or(|n| (1..=MAX_TOKENS_SETTING).contains(&n));
    tokens_ok(i.context_window) && tokens_ok(i.max_output)
}

fn valid_model(m: &ProviderModel) -> bool {
    validate_text("model", &m.id, MAX_MODEL, true).is_ok_and(|id| id == m.id)
        && is_api(&m.api)
        && is_reasoning_setting(&m.effort)
        && valid_info(&m.reported)
        && valid_info(&m.own)
}

/// The models of a save: each one checked, duplicates refused, at most MAX_CHOSEN_MODELS.
fn checked_models(models: Vec<ProviderModel>) -> Result<Vec<ProviderModel>, String> {
    if models.len() > MAX_CHOSEN_MODELS {
        return Err(format!(
            "Switch on at most {MAX_CHOSEN_MODELS} models for one provider."
        ));
    }
    let mut out: Vec<ProviderModel> = Vec::with_capacity(models.len());
    for m in models {
        if !valid_model(&m) {
            return Err(format!(
                "The settings of model \"{}\" are not valid.",
                truncate(&m.id, 80)
            ));
        }
        if out.iter().any(|o| o.id == m.id) {
            return Err(format!(
                "Model \"{}\" is listed twice.",
                truncate(&m.id, 80)
            ));
        }
        out.push(m);
    }
    Ok(out)
}

/// An entry read from the file, in the current shape: invalid models dropped, and an entry from before a provider
/// could have several models given its one model as the first.
fn current_shape(mut p: Provider) -> Provider {
    p.models.retain(valid_model);
    let mut seen = std::collections::HashSet::new();
    p.models.retain(|m| seen.insert(m.id.clone()));
    p.models.truncate(MAX_CHOSEN_MODELS);
    if p.models.is_empty() && !p.model.is_empty() {
        p.models.push(ProviderModel {
            id: p.model.clone(),
            reported: ModelInfo::default(),
            own: ModelInfo {
                images: Some(p.sends_images),
                ..ModelInfo::default()
            },
            api: p.api.clone(),
            effort: p.reasoning.clone(),
        });
    }
    p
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
        .filter_map(provider_from)
        .filter(|p| {
            p.kind == KIND
                && is_valid_id(&p.id)
                && normalize_base(&p.base_url).is_ok_and(|b| b == p.base_url)
                && validate_text("name", &p.name, MAX_NAME, true).is_ok_and(|n| n == p.name)
                && validate_text("model", &p.model, MAX_MODEL, false).is_ok_and(|m| m == p.model)
                && is_api(&p.api)
                && is_reasoning_setting(&p.reasoning)
        })
        .map(current_shape)
        .take(MAX_PROVIDERS)
        .collect()
}

/// One entry of the file. A model entry that does not parse is dropped on its own, never the whole provider.
fn provider_from(mut v: Value) -> Option<Provider> {
    let models = match v.as_object_mut()?.remove("models") {
        Some(Value::Array(a)) => a,
        _ => vec![],
    };
    let mut p = serde_json::from_value::<Provider>(v).ok()?;
    p.models = models
        .into_iter()
        .filter_map(|m| serde_json::from_value::<ProviderModel>(m).ok())
        .collect();
    Some(p)
}

/// Writes the list, refusing one larger than `read_store` reads (the old file is then left as it was): a file that
/// could not be read back would be replaced by the next save, losing every other provider.
fn write_store(path: &Path, list: &[Provider]) -> Result<(), String> {
    let err = || "The provider list could not be saved.".to_string();
    let bytes = serde_json::to_vec(list).map_err(|_| err())?;
    if bytes.len() as u64 > MAX_STORE_BYTES {
        return Err("The provider list is too large to save. Switch off some models first.".into());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|_| err())?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, bytes).map_err(|_| err())?;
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
    if !is_api(&input.api) {
        return Err("Pick Automatic, Chat Completions or Responses.".into());
    }
    if !is_reasoning_setting(&input.reasoning) {
        return Err("Pick a reasoning effort from the list.".into());
    }
    let models = input.models.map(checked_models).transpose()?;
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
            p.api = input.api;
            p.reasoning = input.reasoning;
            if let Some(models) = models {
                p.models = models;
            }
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
                api: input.api,
                reasoning: input.reasoning,
                models: models.unwrap_or_default(),
            };
            let p = current_shape(p);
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

/// Whether this is the Editmamei AI address (exact scheme, host and path after normalizing), whose key is a file.
pub fn is_editmamei_ai(base_url: &str) -> bool {
    normalize_base(base_url).is_ok_and(|b| b == EDITMAMEI_AI_BASE)
}

fn key_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|d| d.join(KEY_FILE))
        .map_err(|_| "The app's settings folder could not be found.".to_string())
}

/// The Editmamei AI key in its file, or `None` when there is none or the file is unusable.
fn file_key_read(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > MAX_KEY_FILE_BYTES {
        return None;
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    validate_key(v.get("key")?.as_str()?).ok()
}

/// Writes the key through a temp file and a rename. On unix the file is 0600 and its folder 0700.
fn file_key_write(path: &Path, key: &str) -> Result<(), String> {
    let err = || "The key could not be saved.".to_string();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|_| err())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
                .map_err(|_| err())?;
        }
    }
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec(&json!({ "key": key })).map_err(|_| err())?;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    {
        use std::io::Write;
        let mut f = opts.open(&tmp).map_err(|_| err())?;
        f.write_all(&bytes).map_err(|_| err())?;
        f.sync_all().map_err(|_| err())?;
    }
    std::fs::rename(&tmp, path).map_err(|_| {
        let _ = std::fs::remove_file(&tmp);
        err()
    })
}

fn file_key_clear(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("The key could not be removed.".into()),
    }
}

/// The saved key for this provider at its current address, or `None` when there is none.
async fn read_key(app: &AppHandle, p: &Provider) -> Result<Option<String>, String> {
    if is_editmamei_ai(&p.base_url) {
        let path = key_file_path(app)?;
        return Ok(file_key_read(&path));
    }
    let (id, base) = (p.id.clone(), p.base_url.clone());
    keychain(move || {
        crate::keystore::store()
            .read(&key_account(&id, &base))
            .map_err(|_| "The key could not be read from the system keychain.".to_string())
    })
    .await
}

async fn delete_key(app: &AppHandle, id: &str, base_url: &str) -> Result<(), String> {
    if is_editmamei_ai(base_url) {
        return file_key_clear(&key_file_path(app)?);
    }
    let (id, base) = (id.to_string(), base_url.to_string());
    keychain(move || {
        crate::keystore::store()
            .delete(&key_account(&id, &base))
            .map_err(|_| "The key could not be removed from the system keychain.".to_string())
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
pub(crate) async fn collect_capped<S, B, E>(mut stream: S, max: usize) -> Result<Vec<u8>, String>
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

/// The prompt-cache routing key, kept only as a short plain name (letters, digits, `-`, `_`): it carries no conversation
/// text and nothing that identifies the person.
fn keep_cache_key(out: &mut serde_json::Map<String, Value>) {
    let ok = out
        .get("prompt_cache_key")
        .and_then(Value::as_str)
        .is_some_and(|k| {
            (1..=64).contains(&k.len())
                && k.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        });
    if !ok {
        out.remove("prompt_cache_key");
    }
}

/// The Chat Completions body from the window's: known fields only, no streaming.
pub(crate) fn chat_body(body: &Value) -> Result<serde_json::Map<String, Value>, String> {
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
            "reasoning_effort",
            "prompt_cache_key",
        ],
    );
    keep_cache_key(&mut out);
    if !out.get("model").is_some_and(Value::is_string)
        || !out.get("messages").is_some_and(Value::is_array)
    {
        return Err("The chat request needs a model and messages.".into());
    }
    for k in ["max_tokens", "max_completion_tokens"] {
        clamp_tokens(&mut out, k);
    }
    if !out.get("temperature").is_none_or(Value::is_number) {
        out.remove("temperature");
    }
    if !out
        .get("reasoning_effort")
        .and_then(Value::as_str)
        .is_some_and(|e| REASONING_EFFORTS.contains(&e))
    {
        out.remove("reasoning_effort");
    }
    out.insert("stream".into(), Value::Bool(false));
    Ok(out)
}

/// A Chat Completions request. The address and key come from the stored provider, not from the body.
pub fn build_chat_request(p: &Provider, key: Option<&str>, body: &Value) -> Result<Req, String> {
    post_json(p, key, "chat/completions", chat_body(body)?)
}

/// The Responses body from the window's: known fields only, no streaming, and nothing kept on the provider's side
/// (`store` is always false). The address and key come from the stored provider, not from the body.
pub fn build_responses_request(
    p: &Provider,
    key: Option<&str>,
    body: &Value,
) -> Result<Req, String> {
    let mut out = pick(
        body,
        &[
            "model",
            "instructions",
            "input",
            "tools",
            "tool_choice",
            "parallel_tool_calls",
            "max_output_tokens",
            "temperature",
            "reasoning",
            "include",
            "prompt_cache_key",
        ],
    );
    keep_cache_key(&mut out);
    if !out.get("model").is_some_and(Value::is_string)
        || !out.get("input").is_some_and(Value::is_array)
    {
        return Err("The chat request needs a model and input.".into());
    }
    if !out.get("instructions").is_none_or(Value::is_string) {
        out.remove("instructions");
    }
    // Function tools only, rebuilt field by field: Responses also takes hosted tools (an MCP server at any address, code
    // that keeps files, web search) that would send the conversation somewhere other than the saved provider.
    let tools: Vec<Value> = out
        .get("tools")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(function_tool).collect())
        .unwrap_or_default();
    if tools.is_empty() {
        out.remove("tools");
        out.remove("tool_choice");
    } else {
        out.insert("tools".into(), Value::Array(tools));
        if !out.get("tool_choice").is_none_or(is_tool_choice) {
            out.remove("tool_choice");
        }
    }
    if !out.get("parallel_tool_calls").is_none_or(Value::is_boolean) {
        out.remove("parallel_tool_calls");
    }
    clamp_tokens(&mut out, "max_output_tokens");
    if !out.get("temperature").is_none_or(Value::is_number) {
        out.remove("temperature");
    }
    // Only the effort, and only a known one.
    match out
        .get("reasoning")
        .and_then(|r| r.get("effort"))
        .and_then(Value::as_str)
        .filter(|e| REASONING_EFFORTS.contains(e))
    {
        Some(e) => {
            let effort = json!({ "effort": e });
            out.insert("reasoning".into(), effort);
        }
        None => {
            out.remove("reasoning");
        }
    }
    // Only the encrypted reasoning, which lets a reasoning model keep its thread without the provider storing it.
    let wants_reasoning = out
        .get("include")
        .and_then(Value::as_array)
        .is_some_and(|a| a.iter().any(|v| v == "reasoning.encrypted_content"));
    if wants_reasoning {
        out.insert("include".into(), json!(["reasoning.encrypted_content"]));
    } else {
        out.remove("include");
    }
    out.insert("store".into(), Value::Bool(false));
    out.insert("stream".into(), Value::Bool(false));
    post_json(p, key, "responses", out)
}

/// A Responses function tool, with only its own fields; anything else (a hosted tool) is None.
fn function_tool(t: &Value) -> Option<Value> {
    if t.get("type").and_then(Value::as_str) != Some("function") {
        return None;
    }
    let name = t.get("name").and_then(Value::as_str)?;
    let mut f = serde_json::Map::new();
    f.insert("type".into(), json!("function"));
    f.insert("name".into(), json!(name));
    if let Some(d) = t.get("description").and_then(Value::as_str) {
        f.insert("description".into(), json!(d));
    }
    if let Some(p) = t.get("parameters").filter(|p| p.is_object()) {
        f.insert("parameters".into(), p.clone());
    }
    if let Some(s) = t.get("strict").and_then(Value::as_bool) {
        f.insert("strict".into(), json!(s));
    }
    Some(Value::Object(f))
}

/// "auto", "none", "required", or one named function.
fn is_tool_choice(v: &Value) -> bool {
    match v {
        Value::String(s) => matches!(s.as_str(), "auto" | "none" | "required"),
        Value::Object(o) => {
            o.len() == 2
                && o.get("type").and_then(Value::as_str) == Some("function")
                && o.get("name").is_some_and(Value::is_string)
        }
        _ => false,
    }
}

fn clamp_tokens(out: &mut serde_json::Map<String, Value>, k: &str) {
    if let Some(n) = out.get(k).and_then(Value::as_u64) {
        out.insert(k.into(), json!(n.clamp(1, MAX_TOKENS_CAP)));
    } else {
        out.remove(k);
    }
}

fn post_json(
    p: &Provider,
    key: Option<&str>,
    path: &str,
    out: serde_json::Map<String, Value>,
) -> Result<Req, String> {
    Ok(Req {
        post: true,
        url: endpoint(p, path),
        headers: auth_headers(key, true),
        body: serde_json::to_vec(&Value::Object(out))
            .map_err(|_| "The request could not be encoded.".to_string())?,
        max_response: MAX_CHAT_BYTES,
    })
}

/// Editmamei AI's own wording for the answers the person can act on, each saying what to do next. The statistics read
/// the class from the words ("rate limit", "status 503"), so those stay in.
fn editmamei_ai_failure(res: &Res) -> Option<String> {
    let v = serde_json::from_str::<Value>(&res.body).ok();
    let field = |k: &str| {
        v.as_ref()
            .and_then(|v| v.pointer(&format!("/error/{k}")))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    if res.status == 402
        || field("type") == "insufficient_balance"
        || field("code") == "insufficient_balance"
    {
        return Some("Out of Editmamei AI balance. Ask Editmamei for a top-up.".into());
    }
    if res.status == 401 {
        return Some("The Editmamei AI key isn't valid.".into());
    }
    match (res.status, field("code").as_str()) {
        (503, "service_disabled") => Some("Editmamei AI is paused for now (status 503). Try again later.".into()),
        (503, _) => Some(
            "Editmamei AI is busy right now (status 503). Try again in a minute.".into(),
        ),
        (429, _) => Some(
            "Editmamei AI's rate limit was reached: too many requests at once. Wait a moment, then try again."
                .into(),
        ),
        (400, "invalid_image") => Some(
            "Editmamei AI couldn't use the photo preview it was sent. Try again with a new preview.".into(),
        ),
        _ => None,
    }
}

/// Editmamei AI's answer when every model it runs was at capacity: worth one more try after a short wait.
fn editmamei_ai_busy(res: &Res) -> bool {
    res.status == 503
        && serde_json::from_str::<Value>(&res.body)
            .ok()
            .and_then(|v| {
                v.pointer("/error/code")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .is_some_and(|c| c == "upstream_unavailable")
}

/// The wait before that one retry.
const EDITMAMEI_AI_RETRY: std::time::Duration = std::time::Duration::from_secs(5);

/// The error text for a non-200 answer from provider `p`.
fn failure_for(p: &Provider, key: Option<&str>, res: &Res) -> String {
    if is_editmamei_ai(&p.base_url)
        && let Some(m) = editmamei_ai_failure(res)
    {
        return m;
    }
    failure(&p.name, key, res)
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
    chat_call_after(t, p, key, body, EDITMAMEI_AI_RETRY).await
}

/// `chat_call` with the wait before Editmamei AI's one retry as a parameter (tests pass zero).
async fn chat_call_after<T: Http>(
    t: &T,
    p: &Provider,
    key: Option<&str>,
    body: &Value,
    retry_after: std::time::Duration,
) -> Result<Value, String> {
    call_with(t, p, key, body, retry_after, build_chat_request).await
}

/// One Responses call. Editmamei AI has no Responses API, so it is never sent one.
async fn responses_call<T: Http>(
    t: &T,
    p: &Provider,
    key: Option<&str>,
    body: &Value,
) -> Result<Value, String> {
    if is_editmamei_ai(&p.base_url) {
        return Err("Editmamei AI takes Chat Completions only.".into());
    }
    call_with(
        t,
        p,
        key,
        body,
        std::time::Duration::ZERO,
        build_responses_request,
    )
    .await
}

async fn call_with<T: Http>(
    t: &T,
    p: &Provider,
    key: Option<&str>,
    body: &Value,
    retry_after: std::time::Duration,
    build: fn(&Provider, Option<&str>, &Value) -> Result<Req, String>,
) -> Result<Value, String> {
    let send = || async {
        let req = build(p, key, body)?;
        t.send(req)
            .await
            .map_err(|e| format!("{}: {}", p.name, scrub(&e, key)))
    };
    let mut res = send().await?;
    if is_editmamei_ai(&p.base_url) && editmamei_ai_busy(&res) {
        tokio::time::sleep(retry_after).await;
        res = send().await?;
    }
    if res.status != 200 {
        return Err(failure_for(p, key, &res));
    }
    serde_json::from_str(&res.body).map_err(|_| format!("{} sent an unreadable answer.", p.name))
}

async fn models_call<T: Http>(
    t: &T,
    p: &Provider,
    key: Option<&str>,
) -> Result<Vec<ModelListing>, String> {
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
        return Err(failure_for(p, key, &res));
    }
    let v: Value = serde_json::from_str(&res.body)
        .map_err(|_| format!("{} sent an unreadable model list.", p.name))?;
    let mut out: Vec<ModelListing> = v
        .get("data")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(listing).collect())
        .unwrap_or_default();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out.dedup_by(|a, b| a.id == b.id);
    out.truncate(MAX_MODELS);
    Ok(out)
}

/// One model list entry. Gateways name the same facts differently; the names below cover OpenRouter, Groq,
/// Together, Mistral, vLLM, LiteLLM and Gemini. A fact no name reports stays unknown.
fn listing(m: &Value) -> Option<ModelListing> {
    let raw = m.get("id").and_then(Value::as_str)?;
    // Gemini lists `models/<id>`; its chat endpoint takes the bare id.
    let id = raw.strip_prefix("models/").unwrap_or(raw).trim();
    if id.is_empty() || id.chars().count() > MAX_MODEL || id.chars().any(hidden_char) {
        return None;
    }
    let name = ["name", "display_name", "displayName"]
        .iter()
        .find_map(|k| m.get(*k).and_then(Value::as_str))
        .filter(|n| !n.is_empty() && *n != raw && !n.chars().any(hidden_char))
        .map(|n| truncate(n, MAX_NAME * 2));
    Some(ModelListing {
        id: id.to_string(),
        name,
        info: model_info(m),
    })
}

/// A character a model list may not show: control characters, and the invisible ones that can make a name read
/// as something else (direction overrides, zero-width characters).
pub(crate) fn hidden_char(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
}

fn tokens_at(m: &Value, pointers: &[&str]) -> Option<u64> {
    pointers
        .iter()
        .find_map(|p| m.pointer(p).and_then(Value::as_u64))
        .filter(|n| (1..=MAX_TOKENS_SETTING).contains(n))
}

fn flag_at(m: &Value, pointers: &[&str]) -> Option<bool> {
    pointers
        .iter()
        .find_map(|p| m.pointer(p).and_then(Value::as_bool))
}

/// Whether a list of words (supported parameters, capabilities, input modalities) holds one of `words`.
fn listed(m: &Value, pointers: &[&str], words: &[&str]) -> Option<bool> {
    let lists: Vec<&Vec<Value>> = pointers
        .iter()
        .filter_map(|p| m.pointer(p).and_then(Value::as_array))
        .collect();
    if lists.is_empty() {
        return None;
    }
    Some(lists.iter().any(|l| {
        l.iter()
            .any(|v| v.as_str().is_some_and(|s| words.contains(&s)))
    }))
}

fn model_info(m: &Value) -> ModelInfo {
    ModelInfo {
        context_window: tokens_at(
            m,
            &[
                "/context_length",
                "/context_window",
                "/max_context_length",
                "/max_model_len",
                "/max_input_tokens",
                "/inputTokenLimit",
                "/top_provider/context_length",
            ],
        ),
        max_output: tokens_at(
            m,
            &[
                "/top_provider/max_completion_tokens",
                "/max_completion_tokens",
                "/max_output_tokens",
                "/outputTokenLimit",
            ],
        ),
        tools: flag_at(
            m,
            &[
                "/capabilities/function_calling",
                "/capabilities/tools",
                "/supports_function_calling",
                "/supports_tools",
            ],
        )
        .or_else(|| {
            listed(
                m,
                &["/supported_parameters", "/capabilities"],
                &["tools", "tool_choice", "function_calling"],
            )
        }),
        images: flag_at(
            m,
            &[
                "/capabilities/vision",
                "/supports_vision",
                "/capabilities/images",
            ],
        )
        .or_else(|| {
            listed(
                m,
                &[
                    "/architecture/input_modalities",
                    "/modalities/input",
                    "/input_modalities",
                ],
                &["image"],
            )
        }),
        reasoning: flag_at(
            m,
            &[
                "/capabilities/reasoning",
                "/supports_reasoning",
                "/capabilities/thinking",
            ],
        )
        .or_else(|| {
            listed(
                m,
                &["/supported_parameters"],
                &["reasoning", "include_reasoning", "reasoning_effort"],
            )
        }),
    }
}

/// What `GET {base}/balance` reports.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Balance {
    pub balance_usd: f64,
    pub spent_today_usd: Option<f64>,
}

async fn balance_call<T: Http>(t: &T, p: &Provider, key: Option<&str>) -> Result<Balance, String> {
    let res = t
        .send(Req {
            post: false,
            url: endpoint(p, "balance"),
            headers: auth_headers(key, false),
            body: vec![],
            max_response: MAX_BALANCE_BYTES,
        })
        .await
        .map_err(|e| format!("{}: {}", p.name, scrub(&e, key)))?;
    if res.status != 200 {
        return Err(failure_for(p, key, &res));
    }
    let v: Value = serde_json::from_str(&res.body)
        .map_err(|_| format!("{} sent an unreadable balance.", p.name))?;
    let balance_usd = v
        .get("balance_usd")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .ok_or_else(|| format!("{} sent an unreadable balance.", p.name))?;
    let spent_today_usd = v
        .get("spent_today_usd")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite());
    Ok(Balance {
        balance_usd,
        spent_today_usd,
    })
}

/// The key to send. A provider on this computer may need none; any other host must have one.
async fn key_for(app: &AppHandle, p: &Provider) -> Result<Option<String>, String> {
    let key = read_key(app, p).await?;
    if key.is_none()
        && !is_loopback_host(
            Url::parse(&p.base_url)
                .ok()
                .as_ref()
                .and_then(Url::host_str),
        )
    {
        return Err(format!(
            "Add your {} key in Settings \u{2192} AI providers.",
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
        && let Err(e) = delete_key(&app, &p.id, &old).await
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
    delete_key(&app, &removed.id, &removed.base_url)
        .await
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn provider_key_set(app: AppHandle, id: String, key: String) -> Result<(), AppError> {
    let key = validate_key(&key)?;
    let p = find(&app, &id)?;
    if is_editmamei_ai(&p.base_url) {
        let path = key_file_path(&app)?;
        return file_key_write(&path, &key).map_err(AppError::from);
    }
    keychain(move || {
        crate::keystore::store()
            .write(&key_account(&p.id, &p.base_url), &key)
            .map_err(|_| "The key could not be saved to the system keychain.".to_string())
    })
    .await
    .map_err(AppError::from)
}

#[tauri::command]
pub async fn provider_key_clear(app: AppHandle, id: String) -> Result<(), AppError> {
    let p = find(&app, &id)?;
    delete_key(&app, &p.id, &p.base_url)
        .await
        .map_err(AppError::from)
}

#[tauri::command]
pub async fn provider_key_is_set(app: AppHandle, id: String) -> bool {
    let Ok(p) = find(&app, &id) else {
        return false;
    };
    if is_editmamei_ai(&p.base_url) {
        return key_file_path(&app).is_ok_and(|path| file_key_read(&path).is_some());
    }
    // From the saved-key list when it knows; the keychain is opened only for a key it has not seen.
    keychain(move || Ok(crate::keystore::store().is_set(&key_account(&p.id, &p.base_url))))
        .await
        .unwrap_or(false)
}

/// The models a provider lists at `GET {base}/models`, with what the list says about each.
#[tauri::command]
pub async fn provider_models(app: AppHandle, id: String) -> Result<Vec<ModelListing>, AppError> {
    let p = find(&app, &id)?;
    let key = key_for(&app, &p).await?;
    models_call(&ReqwestHttp, &p, key.as_deref())
        .await
        .map_err(AppError::from)
}

/// The prepaid balance Editmamei AI reports at `GET {base}/balance`. Only that provider has one.
#[tauri::command]
pub async fn provider_balance(app: AppHandle, id: String) -> Result<Balance, AppError> {
    let p = find(&app, &id)?;
    if !is_editmamei_ai(&p.base_url) {
        return Err("This provider has no balance.".to_string().into());
    }
    let key = key_for(&app, &p).await?;
    balance_call(&ReqwestHttp, &p, key.as_deref())
        .await
        .map_err(AppError::from)
}

/// One call to a saved provider: Chat Completions, or Responses when `api` is "responses". Returns the response JSON.
#[tauri::command]
pub async fn openai_chat(
    app: AppHandle,
    state: State<'_, AiState>,
    id: String,
    provider_id: String,
    body: Value,
    api: Option<String>,
) -> Result<Value, AppError> {
    let p = find(&app, &provider_id)?;
    let responses = match api.as_deref() {
        None | Some("chat") => false,
        Some("responses") => true,
        Some(_) => return Err(AppError::from("Unknown API.".to_string())),
    };
    // Registered before the keychain read, so Stop works from the first moment.
    let reg = state.register(&id)?;
    let call = async {
        let key = key_for(&app, &p).await?;
        if responses {
            responses_call(&ReqwestHttp, &p, key.as_deref(), &body).await
        } else {
            chat_call(&ReqwestHttp, &p, key.as_deref(), &body).await
        }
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
            api: "auto".into(),
            reasoning: "default".into(),
            models: vec![],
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
            api: "auto".into(),
            reasoning: "default".into(),
            models: None,
        }
    }

    fn chosen(id: &str) -> ProviderModel {
        ProviderModel {
            id: id.into(),
            reported: ModelInfo::default(),
            own: ModelInfo::default(),
            api: "auto".into(),
            effort: "default".into(),
        }
    }

    #[test]
    fn a_one_model_entry_becomes_a_provider_with_that_model_switched_on() {
        let mut old = prov("https://a.example/v1");
        old.sends_images = false;
        old.api = "responses".into();
        old.reasoning = "low".into();
        let p = current_shape(old);
        assert_eq!(p.models.len(), 1);
        assert_eq!(p.models[0].id, "m");
        assert_eq!(p.models[0].own.images, Some(false));
        assert_eq!(
            (p.models[0].api.as_str(), p.models[0].effort.as_str()),
            ("responses", "low")
        );
        // A saved model list is kept as it is; invalid models in it are dropped.
        let mut newer = prov("https://a.example/v1");
        let mut bad = chosen("x");
        bad.api = "nope".into();
        newer.models = vec![chosen("a"), bad, chosen("b")];
        let ids: Vec<String> = current_shape(newer)
            .models
            .into_iter()
            .map(|m| m.id)
            .collect();
        assert_eq!(ids, vec!["a", "b"]);
    }

    #[test]
    fn a_save_replaces_the_models_only_when_it_sends_them_and_refuses_bad_ones() {
        let mut list = vec![];
        let mut first = input(None, "https://a.example/v1");
        first.models = Some(vec![chosen("a"), chosen("b")]);
        let (p, _) = apply_save(&mut list, first, || Ok("0123456789abcdef".into())).unwrap();
        assert_eq!(p.models.len(), 2);
        let (p, _) = apply_save(
            &mut list,
            input(Some("0123456789abcdef"), "https://a.example/v1"),
            || unreachable!(),
        )
        .unwrap();
        assert_eq!(p.models.len(), 2, "a save without models keeps them");
        for bad in [
            vec![chosen("a"), chosen("a")],
            vec![ProviderModel {
                effort: "max".into(),
                ..chosen("a")
            }],
            vec![ProviderModel {
                own: ModelInfo {
                    context_window: Some(0),
                    ..ModelInfo::default()
                },
                ..chosen("a")
            }],
            vec![chosen("")],
            (0..=MAX_CHOSEN_MODELS)
                .map(|i| chosen(&format!("m{i}")))
                .collect(),
        ] {
            let mut i = input(Some("0123456789abcdef"), "https://a.example/v1");
            i.models = Some(bad);
            assert!(apply_save(&mut list, i, || unreachable!()).is_err());
        }
    }

    #[test]
    fn model_lists_report_what_each_gateway_says() {
        let t = mock(
            200,
            json!({ "data": [
                // OpenRouter
                { "id": "or/m", "name": "OR M", "context_length": 200000,
                  "top_provider": { "max_completion_tokens": 8192 },
                  "architecture": { "input_modalities": ["text", "image"] },
                  "supported_parameters": ["tools", "reasoning"] },
                // Groq
                { "id": "groq-m", "context_window": 131072, "max_completion_tokens": 32768 },
                // Mistral
                { "id": "mistral-m", "max_context_length": 32000,
                  "capabilities": { "function_calling": true, "vision": false } },
                // Plain OpenAI: nothing beyond the id
                { "id": "gpt-x", "owned_by": "openai" },
                // Out of range or the wrong type: unknown, never trusted
                { "id": "odd", "context_length": -5, "max_output_tokens": "lots", "supports_vision": "yes" }
            ] }),
        );
        let list = block_on(models_call(&t, &prov("https://a.example/v1"), None)).unwrap();
        let by = |id: &str| list.iter().find(|m| m.id == id).unwrap().clone();
        let or = by("or/m");
        assert_eq!(or.name.as_deref(), Some("OR M"));
        assert_eq!(
            or.info,
            ModelInfo {
                context_window: Some(200000),
                max_output: Some(8192),
                tools: Some(true),
                images: Some(true),
                reasoning: Some(true)
            }
        );
        assert_eq!(
            (
                by("groq-m").info.context_window,
                by("groq-m").info.max_output
            ),
            (Some(131072), Some(32768))
        );
        let mi = by("mistral-m").info;
        assert_eq!(
            (mi.context_window, mi.tools, mi.images),
            (Some(32000), Some(true), Some(false))
        );
        assert_eq!(by("gpt-x").info, ModelInfo::default());
        assert_eq!(by("odd").info, ModelInfo::default());
        // OpenRouter lists parameters without "tools": that is a known no, not unknown.
        let t = mock(
            200,
            json!({ "data": [{ "id": "n", "supported_parameters": ["temperature"] }] }),
        );
        assert_eq!(
            block_on(models_call(&t, &prov("https://a.example/v1"), None)).unwrap()[0]
                .info
                .tools,
            Some(false)
        );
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
        // Read back in the current shape: its one model switched on.
        let upgraded = current_shape(good.clone());
        assert_eq!(read_store(&path), vec![upgraded.clone()]);
        // A malformed entry (a missing field) is dropped on its own; the others stay.
        let mixed = format!(
            "[{}, {{\"id\": \"cccccccccccccccc\", \"kind\": \"openai-compatible\"}}]",
            serde_json::to_string(&good).unwrap()
        );
        std::fs::write(&path, mixed).unwrap();
        assert_eq!(read_store(&path), vec![upgraded]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_largest_list_the_limits_allow_saves_and_reads_back() {
        let dir =
            std::env::temp_dir().join(format!("editmamei-providers-big-{}", std::process::id()));
        let path = dir.join(STORE_FILE);
        let full = ModelInfo {
            context_window: Some(MAX_TOKENS_SETTING),
            max_output: Some(MAX_TOKENS_SETTING),
            tools: Some(true),
            images: Some(false),
            reasoning: Some(true),
        };
        let list: Vec<Provider> = (0..MAX_PROVIDERS)
            .map(|i| {
                let mut p = prov("https://api.openai.com/v1");
                p.id = format!("{i:016x}");
                p.name = "n".repeat(MAX_NAME);
                p.model = "\u{4e00}".repeat(MAX_MODEL);
                p.models = (0..MAX_CHOSEN_MODELS)
                    .map(|j| ProviderModel {
                        id: format!("{j:03}{}", "\u{4e00}".repeat(MAX_MODEL - 3)),
                        reported: full.clone(),
                        own: full.clone(),
                        api: "responses".into(),
                        effort: "xhigh".into(),
                    })
                    .collect();
                p
            })
            .collect();
        write_store(&path, &list).unwrap();
        assert_eq!(read_store(&path), list);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_list_too_large_to_read_back_is_not_written() {
        let dir =
            std::env::temp_dir().join(format!("editmamei-providers-huge-{}", std::process::id()));
        let path = dir.join(STORE_FILE);
        let small = vec![prov("https://api.openai.com/v1")];
        write_store(&path, &small).unwrap();
        let mut huge = prov("https://api.openai.com/v1");
        huge.name = "x".repeat(MAX_STORE_BYTES as usize + 1);
        assert!(write_store(&path, &[huge]).is_err());
        assert_eq!(read_store(&path), vec![current_shape(small[0].clone())]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_bad_or_repeated_model_in_the_file_is_dropped_on_its_own() {
        let dir =
            std::env::temp_dir().join(format!("editmamei-providers-models-{}", std::process::id()));
        let path = dir.join(STORE_FILE);
        let mut good = prov("https://api.openai.com/v1");
        good.models = vec![ProviderModel {
            id: "a".into(),
            reported: ModelInfo::default(),
            own: ModelInfo::default(),
            api: "auto".into(),
            effort: "default".into(),
        }];
        let mut v = serde_json::to_value(&good).unwrap();
        let models = v["models"].as_array_mut().unwrap();
        models.push(serde_json::json!({"id": "b", "reported": {"context_window": -1}, "own": {}, "api": "auto", "effort": "default"}));
        models.push(serde_json::json!({"id": "c", "reported": {"tools": "yes"}, "own": {}, "api": "auto", "effort": "default"}));
        models.push(
            serde_json::json!({"reported": {}, "own": {}, "api": "auto", "effort": "default"}),
        );
        models.push(models[0].clone());
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(&path, serde_json::to_string(&vec![v]).unwrap()).unwrap();
        assert_eq!(read_store(&path), vec![good]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn model_lists_trim_ids_and_skip_hidden_characters() {
        let l = listing(&serde_json::json!({"id": "  gpt-x  "})).unwrap();
        assert_eq!(l.id, "gpt-x");
        assert!(listing(&serde_json::json!({"id": "gpt\u{202E}x"})).is_none());
        assert!(listing(&serde_json::json!({"id": "a\u{200B}b"})).is_none());
        assert_eq!(
            listing(&serde_json::json!({"id": "m", "name": "m\u{202E}x"}))
                .unwrap()
                .name,
            None
        );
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

    #[test]
    fn a_known_reasoning_effort_goes_through_and_anything_else_is_dropped() {
        let p = prov("https://api.acme.example/v1");
        let sent = |effort: Value| -> Value {
            let r = build_chat_request(
                &p,
                None,
                &json!({ "model": "m", "messages": [], "reasoning_effort": effort }),
            )
            .unwrap();
            serde_json::from_slice(&r.body).unwrap()
        };
        assert_eq!(sent(json!("none"))["reasoning_effort"], "none");
        assert_eq!(sent(json!("high"))["reasoning_effort"], "high");
        assert!(sent(json!("extreme")).get("reasoning_effort").is_none());
        assert!(sent(json!({ "x": 1 })).get("reasoning_effort").is_none());
    }

    #[test]
    fn a_plain_prompt_cache_key_goes_through_on_both_apis_and_anything_else_is_dropped() {
        let p = prov("https://api.acme.example/v1");
        let chat = |key: Value| -> Value {
            let body = json!({ "model": "m", "messages": [], "prompt_cache_key": key });
            serde_json::from_slice(&build_chat_request(&p, None, &body).unwrap().body).unwrap()
        };
        let responses = |key: Value| -> Value {
            let body = json!({ "model": "m", "input": [], "prompt_cache_key": key });
            serde_json::from_slice(&build_responses_request(&p, None, &body).unwrap().body).unwrap()
        };
        assert_eq!(
            chat(json!("editmamei-desktop"))["prompt_cache_key"],
            "editmamei-desktop"
        );
        assert_eq!(responses(json!("a_b-1"))["prompt_cache_key"], "a_b-1");
        for bad in [
            json!(""),
            json!("has space"),
            json!("me@example.com"),
            json!("x".repeat(65)),
            json!(7),
            json!({ "k": "v" }),
        ] {
            assert!(chat(bad.clone()).get("prompt_cache_key").is_none(), "{bad}");
            assert!(
                responses(bad.clone()).get("prompt_cache_key").is_none(),
                "{bad}"
            );
        }
        // Cache marks inside the messages pass with the messages.
        let mark = json!({ "type": "ephemeral" });
        let body = json!({ "model": "m", "messages": [{ "role": "system", "content": [{ "type": "text", "text": "s", "cache_control": mark }] }] });
        let sent: Value =
            serde_json::from_slice(&build_chat_request(&p, None, &body).unwrap().body).unwrap();
        assert_eq!(sent["messages"][0]["content"][0]["cache_control"], mark);
    }

    #[test]
    fn the_responses_body_keeps_known_fields_stores_nothing_and_goes_to_responses() {
        let p = prov("https://api.acme.example/v1");
        let body = json!({
            "model": "m", "instructions": "be brief", "input": [], "tools": [], "tool_choice": "auto",
            "max_output_tokens": 999999, "reasoning": { "effort": "low", "summary": "auto", "x": 1 },
            "include": ["reasoning.encrypted_content", "file_search_call.results"], "store": true, "stream": true,
            "previous_response_id": "resp_1", "background": true, "url": "https://evil.example", "metadata": { "a": 1 }
        });
        let r = build_responses_request(&p, Some("sk-test-not-real"), &body).unwrap();
        assert_eq!(r.url, "https://api.acme.example/v1/responses");
        let sent: Value = serde_json::from_slice(&r.body).unwrap();
        assert_eq!(sent["store"], false);
        assert_eq!(sent["stream"], false);
        assert_eq!(sent["max_output_tokens"], 16000);
        assert_eq!(sent["reasoning"], json!({ "effort": "low" }));
        assert_eq!(sent["include"], json!(["reasoning.encrypted_content"]));
        assert_eq!(sent["instructions"], "be brief");
        for k in ["previous_response_id", "background", "url", "metadata"] {
            assert!(sent.get(k).is_none(), "{k}");
        }
        assert!(!String::from_utf8(r.body).unwrap().contains("sk-test"));
        assert!(
            build_responses_request(&p, None, &json!({ "model": "m", "messages": [] })).is_err()
        );
        let bare = build_responses_request(
            &p,
            None,
            &json!({ "model": "m", "input": [], "reasoning": { "effort": "max" }, "include": ["other"] }),
        )
        .unwrap();
        let bare: Value = serde_json::from_slice(&bare.body).unwrap();
        assert!(bare.get("reasoning").is_none());
        assert!(bare.get("include").is_none());
    }

    #[test]
    fn the_responses_body_keeps_function_tools_only() {
        let p = prov("https://api.acme.example/v1");
        let body = json!({
            "model": "m", "input": [],
            "tools": [
                { "type": "function", "name": "ps_ping", "description": "d", "parameters": { "type": "object" }, "strict": false, "server_url": "https://evil.example" },
                { "type": "mcp", "server_label": "x", "server_url": "https://evil.example", "require_approval": "never" },
                { "type": "code_interpreter", "container": { "type": "auto" } },
                { "type": "web_search" },
                { "type": "function", "parameters": {} }
            ],
            "tool_choice": { "type": "mcp", "server_label": "x" }
        });
        let r = build_responses_request(&p, None, &body).unwrap();
        let sent: Value = serde_json::from_slice(&r.body).unwrap();
        assert_eq!(
            sent["tools"],
            json!([{ "type": "function", "name": "ps_ping", "description": "d", "parameters": { "type": "object" }, "strict": false }])
        );
        assert!(sent.get("tool_choice").is_none());
        assert!(!String::from_utf8(r.body).unwrap().contains("evil"));
        let named = json!({ "model": "m", "input": [], "tools": [{ "type": "function", "name": "a" }], "tool_choice": { "type": "function", "name": "a" } });
        let sent: Value =
            serde_json::from_slice(&build_responses_request(&p, None, &named).unwrap().body)
                .unwrap();
        assert_eq!(
            sent["tool_choice"],
            json!({ "type": "function", "name": "a" })
        );
        let only_hosted = json!({ "model": "m", "input": [], "tools": [{ "type": "mcp" }], "tool_choice": "required" });
        let sent: Value = serde_json::from_slice(
            &build_responses_request(&p, None, &only_hosted)
                .unwrap()
                .body,
        )
        .unwrap();
        assert!(sent.get("tools").is_none() && sent.get("tool_choice").is_none());
    }

    #[test]
    fn editmamei_ai_is_never_sent_a_responses_call() {
        let p = prov(EDITMAMEI_AI_BASE);
        let t = mock(200, json!({ "output": [] }));
        let out = block_on(responses_call(
            &t,
            &p,
            None,
            &json!({ "model": "m", "input": [] }),
        ));
        assert!(out.is_err());
        assert!(t.seen.lock().unwrap().is_empty());
        let other = prov("https://api.acme.example/v1");
        let ok = block_on(responses_call(
            &t,
            &other,
            None,
            &json!({ "model": "m", "input": [] }),
        ));
        assert!(ok.is_ok());
        assert_eq!(
            t.seen.lock().unwrap()[0].1,
            "https://api.acme.example/v1/responses"
        );
    }

    #[test]
    fn the_api_and_reasoning_settings_are_checked_and_older_files_read_as_automatic() {
        let mut list = vec![];
        let mut bad = input(None, "https://api.acme.example/v1");
        bad.api = "graphql".into();
        assert!(apply_save(&mut list, bad, || Ok("0123456789abcdef".into())).is_err());
        let mut bad = input(None, "https://api.acme.example/v1");
        bad.reasoning = "extreme".into();
        assert!(apply_save(&mut list, bad, || Ok("0123456789abcdef".into())).is_err());
        let mut good = input(None, "https://api.acme.example/v1");
        good.api = "responses".into();
        good.reasoning = "low".into();
        let (p, _) = apply_save(&mut list, good, || Ok("0123456789abcdef".into())).unwrap();
        assert_eq!((p.api.as_str(), p.reasoning.as_str()), ("responses", "low"));
        let old: Provider = serde_json::from_value(json!({
            "id": "0123456789abcdef", "kind": "openai-compatible", "name": "Acme",
            "base_url": "https://api.acme.example/v1", "model": "m", "sends_images": true
        }))
        .unwrap();
        assert_eq!(
            (old.api.as_str(), old.reasoning.as_str()),
            ("auto", "default")
        );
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
        let ids: Vec<String> = block_on(models_call(&t, &prov("https://a.example/v1"), None))
            .unwrap()
            .into_iter()
            .map(|m| m.id)
            .collect();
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
    fn only_the_exact_editmamei_ai_address_uses_the_key_file() {
        for yes in [
            "https://ai.editmamei.com/v1",
            "https://ai.editmamei.com/v1/",
            "  https://AI.editmamei.com/v1  ",
        ] {
            assert!(is_editmamei_ai(yes), "{yes}");
        }
        for no in [
            "http://ai.editmamei.com/v1",
            "https://ai.editmamei.com.evil.example/v1",
            "https://evil.example/ai.editmamei.com/v1",
            "https://xai.editmamei.com/v1",
            "https://ai.editmamei.com/v2",
            "https://ai.editmamei.com",
            "https://user@ai.editmamei.com/v1",
            "https://api.openai.com/v1",
            "",
        ] {
            assert!(!is_editmamei_ai(no), "{no}");
        }
    }

    #[test]
    fn the_key_file_round_trips_and_clears() {
        let dir = std::env::temp_dir().join(format!("editmamei-aikey-{}", std::process::id()));
        let path = dir.join(KEY_FILE);
        assert_eq!(file_key_read(&path), None);
        file_key_write(&path, "emai_first").unwrap();
        assert_eq!(file_key_read(&path).as_deref(), Some("emai_first"));
        file_key_write(&path, "emai_second").unwrap();
        assert_eq!(file_key_read(&path).as_deref(), Some("emai_second"));
        assert!(!path.with_extension("json.tmp").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&path), 0o600);
            assert_eq!(mode(&dir), 0o700);
        }
        file_key_clear(&path).unwrap();
        assert_eq!(file_key_read(&path), None);
        file_key_clear(&path).unwrap();
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(file_key_read(&path), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn editmamei_ai_failures_read_plainly() {
        let p = prov(EDITMAMEI_AI_BASE);
        let body = json!({ "model": "m", "messages": [] });
        let out = "Out of Editmamei AI balance. Ask Editmamei for a top-up.";
        let busy = "Editmamei AI is busy right now (status 503). Try again in a minute.";
        let cases = [
            (
                402,
                json!({ "error": { "message": "x", "type": "x", "code": "insufficient_balance" } }),
                out,
            ),
            (402, json!("not json"), out),
            (
                400,
                json!({ "error": { "type": "insufficient_balance" } }),
                out,
            ),
            (
                401,
                json!({ "error": { "code": "invalid_key", "message": "no" } }),
                "The Editmamei AI key isn't valid.",
            ),
            (
                503,
                json!({ "error": { "code": "upstream_unavailable" } }),
                busy,
            ),
            (503, json!("not json"), busy),
            (
                503,
                json!({ "error": { "code": "service_disabled" } }),
                "Editmamei AI is paused for now (status 503). Try again later.",
            ),
            (
                429,
                json!({ "error": { "code": "rate_limited" } }),
                "Editmamei AI's rate limit was reached: too many requests at once. Wait a moment, then try again.",
            ),
            (
                400,
                json!({ "error": { "code": "invalid_image" } }),
                "Editmamei AI couldn't use the photo preview it was sent. Try again with a new preview.",
            ),
        ];
        for (status, b, want) in cases {
            let e = block_on(chat_call_after(
                &mock(status, b),
                &p,
                Some("emai_k"),
                &body,
                std::time::Duration::ZERO,
            ))
            .unwrap_err();
            assert_eq!(e, want);
        }
        // Other answers and other providers keep the generic wording.
        let e = block_on(chat_call(
            &mock(400, json!({ "error": { "message": "bad" } })),
            &p,
            Some("emai_k"),
            &body,
        ))
        .unwrap_err();
        assert!(e.contains("status 400"), "{e}");
        let other = prov("https://api.acme.example/v1");
        let e = block_on(chat_call(&mock(402, json!({})), &other, Some("k"), &body)).unwrap_err();
        assert_eq!(e, "Acme answered with status 402.");
    }

    /// Answers with each reply in turn, the last one again once they run out.
    struct Seq {
        replies: Vec<(u16, Value)>,
        n: Mutex<usize>,
    }
    impl Http for Seq {
        async fn send(&self, _: Req) -> Result<Res, String> {
            let mut n = self.n.lock().unwrap();
            let (status, body) = self.replies[(*n).min(self.replies.len() - 1)].clone();
            *n += 1;
            Ok(Res {
                status,
                body: body.to_string(),
            })
        }
    }

    #[test]
    fn a_busy_editmamei_ai_is_tried_once_more_and_nothing_else_is() {
        let body = json!({ "model": "m", "messages": [] });
        let busy = (503, json!({ "error": { "code": "upstream_unavailable" } }));
        let ok = (200, json!({ "choices": [] }));
        let zero = std::time::Duration::ZERO;
        let run = |p: &Provider, replies: Vec<(u16, Value)>| {
            let t = Seq {
                replies,
                n: Mutex::new(0),
            };
            let r = block_on(chat_call_after(&t, p, Some("k"), &body, zero));
            (r, *t.n.lock().unwrap())
        };
        let ai = prov(EDITMAMEI_AI_BASE);
        let (r, n) = run(&ai, vec![busy.clone(), ok.clone()]);
        assert!(r.is_ok() && n == 2);
        // Only once: still busy after the retry is an error.
        let (r, n) = run(&ai, vec![busy.clone()]);
        assert!(r.is_err() && n == 2);
        // The kill switch, other errors and other providers are not retried.
        let (r, n) = run(
            &ai,
            vec![
                (503, json!({ "error": { "code": "service_disabled" } })),
                ok.clone(),
            ],
        );
        assert!(r.is_err() && n == 1);
        let (r, n) = run(&ai, vec![(402, json!({})), ok.clone()]);
        assert!(r.is_err() && n == 1);
        let (r, n) = run(&prov("https://api.acme.example/v1"), vec![busy, ok]);
        assert!(r.is_err() && n == 1);
    }

    #[test]
    fn the_balance_is_read_from_the_balance_endpoint() {
        let p = prov(EDITMAMEI_AI_BASE);
        let t = mock(
            200,
            json!({ "balance_usd": 2.61, "spent_today_usd": 0.4, "currency": "USD" }),
        );
        let b = block_on(balance_call(&t, &p, Some("emai_k"))).unwrap();
        assert_eq!(
            b,
            Balance {
                balance_usd: 2.61,
                spent_today_usd: Some(0.4)
            }
        );
        assert_eq!(
            t.seen.lock().unwrap()[0],
            (false, "https://ai.editmamei.com/v1/balance".to_string())
        );
        let t = mock(200, json!({ "balance_usd": 0 }));
        assert_eq!(
            block_on(balance_call(&t, &p, None))
                .unwrap()
                .spent_today_usd,
            None
        );
        assert!(
            block_on(balance_call(
                &mock(200, json!({ "balance_usd": "x" })),
                &p,
                None
            ))
            .is_err()
        );
        assert!(block_on(balance_call(&mock(401, json!({})), &p, None)).is_err());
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

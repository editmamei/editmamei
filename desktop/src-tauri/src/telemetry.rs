//! The app's own usage events: what leaves this machine, and the only code that sends it.
//!
//! The window reports raw facts through three commands; this module maps them onto fixed lists and drops anything
//! else, so a free-text value (a chat message, a path, a model someone named themselves) cannot reach the wire. The
//! events are listed in docs/privacy.md before they are sent, and they follow the same Usage statistics setting as
//! the engine: every record and every send reads `~/.editmamei/settings.json` first.
//!
//! Nothing is sent from debug builds or tests. The install id belongs to the engine; the app never mints one.

use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

use crate::util::{is_loopback_host, now_secs};

pub const DEFAULT_ENDPOINT: &str =
    "https://editmamei-telemetry-server.editmamei.workers.dev/v1/telemetry";
const STATE_FILE: &str = "desktop-telemetry.json";
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Matches the server's batch ceiling.
const MAX_BATCH: usize = 100;
/// Events kept for a later launch; the oldest are dropped past this.
const MAX_PENDING: usize = 500;
/// Distinct (day, dimension, kind, key) rows held before they are written out as events.
const MAX_COUNT_ROWS: usize = 400;
/// The server's per-counter and per-count ceilings.
const COUNTER_MAX: u64 = 100_000;
const COUNT_EVENT_MAX: u64 = 1_000;
const MODELS_MAX: u64 = 50;
const OPEN_S_MAX: u64 = 86_400;

const WRITE_EVERY: Duration = Duration::from_secs(3);
const SEND_TIMEOUT: Duration = Duration::from_secs(10);
const EXIT_TIMEOUT: Duration = Duration::from_secs(2);
const UNINSTALL_TIMEOUT: Duration = Duration::from_secs(3);

// --- the fixed lists ------------------------------------------------------------------------

const KINDS: [&str; 6] = [
    "anthropic",
    "openai",
    "gemini",
    "openrouter",
    "ollama",
    "other",
];
const SCREENS: [&str; 5] = ["home", "chat", "mindsets", "connect", "settings"];
const MODEL_DIMS: [&str; 5] = [
    "model_runs",
    "model_steps",
    "model_errors",
    "model_added",
    "chat_model",
];
const ERROR_CLASSES: [&str; 5] = ["auth", "rate_limit", "network", "refused", "other"];
const APPS: [&str; 4] = ["claude_desktop", "claude_code", "cursor", "codex"];
/// Every `app_session` counter other than `open_s`, in the order the event lists them.
const COUNTERS: [&str; 19] = [
    "screen_home",
    "screen_chat",
    "screen_mindsets",
    "screen_connect",
    "screen_settings",
    "chat_runs",
    "chat_steps",
    "chat_tool_calls",
    "runs_plan",
    "runs_edit",
    "go_ahead",
    "end_done",
    "end_user_stopped",
    "end_step_limit",
    "end_stuck",
    "end_error",
    "provider_errors",
    "panels_shown",
    "engine_exits",
];

/// Public model families an Ollama or other local model may be named after.
const FAMILIES: [&str; 26] = [
    "llama",
    "qwen",
    "gemma",
    "mistral",
    "mixtral",
    "deepseek",
    "phi",
    "granite",
    "codellama",
    "llava",
    "minicpm",
    "olmo",
    "smollm",
    "gpt-oss",
    "nemotron",
    "falcon",
    "starcoder",
    "glm",
    "magistral",
    "devstral",
    "ministral",
    "pixtral",
    "command-r",
    "hermes",
    "dolphin",
    "tinyllama",
];
const SUFFIXES: [&str; 19] = [
    "instruct", "it", "chat", "vl", "vision", "coder", "code", "text", "base", "mini", "small",
    "medium", "large", "nemo", "r1", "distill", "math", "moe", "thinking",
];
const QUANTS: [&str; 24] = [
    "q2_k", "q3_k_s", "q3_k_m", "q3_k_l", "q4_0", "q4_1", "q4_k_s", "q4_k_m", "q5_0", "q5_1",
    "q5_k_s", "q5_k_m", "q6_k", "q8_0", "fp16", "bf16", "fp32", "f16", "f32", "int4", "int8",
    "q4_k", "q5_k", "q8",
];

// --- the model-name rule --------------------------------------------------------------------

/// `^[a-z0-9][a-z0-9._:/-]{0,79}$`, the shape the server checks too.
fn catalog_shape(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    name.len() <= 80
        && (first.is_ascii_lowercase() || first.is_ascii_digit())
        && chars.all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '_' | ':' | '/' | '-')
        })
}

fn is_digits_dots(s: &str) -> bool {
    s.chars().all(|c| c.is_ascii_digit() || c == '.')
}

/// `<family><version digits/dots>` then zero or more `-<suffix>`.
fn local_base_ok(base: &str) -> bool {
    FAMILIES.iter().any(|family| {
        let Some(rest) = base.strip_prefix(family) else {
            return false;
        };
        let version_len = rest
            .find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(rest.len());
        let tail = &rest[version_len..];
        if tail.is_empty() {
            return true;
        }
        let Some(tokens) = tail.strip_prefix('-') else {
            return false;
        };
        tokens.split('-').all(|t| SUFFIXES.contains(&t))
    })
}

/// A size such as `4b`, `0.5b`, `8x7b` or `270m`.
fn is_size(token: &str) -> bool {
    let Some(unit) = token.chars().last() else {
        return false;
    };
    if unit != 'b' && unit != 'm' {
        return false;
    }
    let body = &token[..token.len() - 1];
    let mut parts = body.split('x');
    let valid = |p: &str| {
        !p.is_empty()
            && is_digits_dots(p)
            && !p.starts_with('.')
            && !p.ends_with('.')
            && p.matches('.').count() <= 1
    };
    let first = parts.next().unwrap_or("");
    match (valid(first), parts.next(), parts.next()) {
        (true, None, _) => true,
        (true, Some(second), None) => valid(second),
        _ => false,
    }
}

/// `a3b`: the active size of a mixture-of-experts model.
fn is_active_size(token: &str) -> bool {
    token
        .strip_prefix('a')
        .and_then(|t| t.strip_suffix('b'))
        .is_some_and(|d| !d.is_empty() && d.chars().all(|c| c.is_ascii_digit()))
}

/// The tag after the `:`: `latest`, or a size followed by suffixes, quantization tokens and a release number.
/// Returns the tag with quantization tokens in lowercase.
fn local_tag(tag: &str) -> Option<String> {
    if tag == "latest" {
        return Some(tag.to_string());
    }
    let mut tokens = tag.split('-');
    let size = tokens.next()?;
    if !is_size(size) {
        return None;
    }
    let mut out = vec![size.to_string()];
    for token in tokens {
        let lower = token.to_ascii_lowercase();
        if QUANTS.contains(&lower.as_str()) {
            out.push(lower);
        } else if SUFFIXES.contains(&token)
            || is_active_size(token)
            || (token.len() == 4 && token.chars().all(|c| c.is_ascii_digit()))
        {
            out.push(token.to_string());
        } else {
            return None;
        }
    }
    Some(out.join("-"))
}

fn local_name(name: &str) -> Option<String> {
    let (base, tag) = match name.split_once(':') {
        Some((base, tag)) => (base, Some(tag)),
        None => (name, None),
    };
    if !local_base_ok(base) {
        return None;
    }
    let result = match tag {
        None => base.to_string(),
        Some(tag) => format!("{base}:{}", local_tag(tag)?),
    };
    catalog_shape(&result).then_some(result)
}

/// What a model name becomes on the wire: the name itself under the rule for its provider kind, else `custom`.
/// Hosted providers' ids pass on shape alone (no lowercasing); a local or other model must be a public family,
/// version, suffix and tag, so a name someone chose themselves never leaves the machine.
pub fn model_key(kind: &str, name: &str) -> String {
    let allowed = match kind {
        "anthropic" | "openai" | "gemini" | "openrouter" => {
            catalog_shape(name).then(|| name.to_string())
        }
        _ => local_name(name),
    };
    allowed.unwrap_or_else(|| "custom".to_string())
}

fn kind_of(raw: &str) -> &'static str {
    KINDS
        .iter()
        .find(|k| **k == raw)
        .copied()
        .unwrap_or("other")
}

/// The wire token for the host OS, the engine's (`process.platform`).
fn platform() -> &'static str {
    if cfg!(windows) {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

fn arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => "other",
    }
}

/// `engine_ms` as the server's start-time bucket.
fn engine_time(ms: u64) -> &'static str {
    match ms {
        0..2_000 => "lt2s",
        2_000..5_000 => "lt5s",
        5_000..15_000 => "lt15s",
        15_000..60_000 => "lt60s",
        _ => "gte60s",
    }
}

// --- days -----------------------------------------------------------------------------------

/// The UTC day of a Unix time, `YYYY-MM-DD`.
fn day_bucket(secs: u64) -> String {
    let z = (secs / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}

// --- the setting and the endpoint -----------------------------------------------------------

#[derive(Debug, PartialEq)]
enum Gate {
    /// Usage statistics are off (or the settings file is unreadable): record and send nothing.
    Off,
    /// On, but the engine has not minted an install id yet: keep what is queued, send nothing.
    NoId,
    Id(String),
}

fn is_install_id(s: &str) -> bool {
    s.len() == 32
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn read_gate(home: &Path) -> Gate {
    let bytes = match std::fs::read(home.join(".editmamei").join("settings.json")) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Gate::NoId,
        Err(_) => return Gate::Off,
    };
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return Gate::Off;
    };
    if v.pointer("/telemetry/usage") != Some(&Value::Bool(true)) {
        return Gate::Off;
    }
    match v
        .pointer("/telemetry/install_id")
        .and_then(Value::as_str)
        .filter(|s| is_install_id(s))
    {
        Some(id) => Gate::Id(id.to_string()),
        None => Gate::NoId,
    }
}

/// The ingest address: `EDITMAMEI_TELEMETRY_URL` when it is https (or http to this machine), else the default.
/// An override that is neither gives `None`: nothing is sent, rather than quietly sending to the default.
fn resolve_endpoint(override_url: Option<String>) -> Option<String> {
    let Some(raw) = override_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    else {
        return Some(DEFAULT_ENDPOINT.to_string());
    };
    let url = reqwest::Url::parse(&raw).ok()?;
    match url.scheme() {
        "https" => Some(raw),
        "http" if is_loopback_host(url.host_str()) => Some(raw),
        _ => None,
    }
}

fn home_from_env() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var)
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

// --- persisted state ------------------------------------------------------------------------

#[derive(Clone, Debug, Default, PartialEq)]
struct Session {
    day: String,
    started: u64,
    last_seen: u64,
    counters: BTreeMap<String, u64>,
}

#[derive(Clone, Debug, Default, PartialEq)]
struct CountRow {
    day: String,
    dim: String,
    kind: String,
    key: String,
    count: u64,
}

#[derive(Clone, Debug, Default, PartialEq)]
struct Saved {
    launched_before: bool,
    last_version: Option<String>,
    update_failed: bool,
    session: Option<Session>,
    counts: Vec<CountRow>,
    /// Events built but not yet sent, without the install id (added when they are sent).
    pending: Vec<Value>,
}

impl Saved {
    fn to_json(&self) -> Value {
        json!({
            "v": 1,
            "launched_before": self.launched_before,
            "last_version": self.last_version,
            "update_failed": self.update_failed,
            "session": self.session.as_ref().map(|s| json!({
                "day": s.day, "started": s.started, "last_seen": s.last_seen, "counters": s.counters,
            })),
            "counts": self.counts.iter().map(|c| json!({
                "day": c.day, "dim": c.dim, "kind": c.kind, "key": c.key, "count": c.count,
            })).collect::<Vec<_>>(),
            "pending": self.pending,
        })
    }

    /// Reads a state file's text; anything unreadable is an empty state, never an error.
    fn from_text(text: &str) -> Saved {
        let Ok(v) = serde_json::from_str::<Value>(text) else {
            return Saved::default();
        };
        let str_of =
            |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let u64_of = |v: &Value, k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0);
        let session = v.get("session").filter(|s| s.is_object()).map(|s| Session {
            day: str_of(s, "day"),
            started: u64_of(s, "started"),
            last_seen: u64_of(s, "last_seen"),
            counters: s
                .get("counters")
                .and_then(Value::as_object)
                .map(|o| {
                    o.iter()
                        .filter(|(k, _)| COUNTERS.contains(&k.as_str()))
                        .filter_map(|(k, n)| n.as_u64().map(|n| (k.clone(), n.min(COUNTER_MAX))))
                        .collect()
                })
                .unwrap_or_default(),
        });
        let counts = v
            .get("counts")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|c| CountRow {
                        day: str_of(c, "day"),
                        dim: str_of(c, "dim"),
                        kind: str_of(c, "kind"),
                        key: str_of(c, "key"),
                        count: u64_of(c, "count"),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let pending = v
            .get("pending")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Saved {
            launched_before: v
                .get("launched_before")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            last_version: v
                .get("last_version")
                .and_then(Value::as_str)
                .map(str::to_string),
            update_failed: v
                .get("update_failed")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            session: session.filter(|s| !s.day.is_empty()),
            counts,
            pending,
        }
    }

    fn push_event(&mut self, event: Value) {
        self.pending.push(event);
        if self.pending.len() > MAX_PENDING {
            let extra = self.pending.len() - MAX_PENDING;
            self.pending.drain(..extra);
        }
    }

    fn add_count(&mut self, day: &str, dim: &str, kind: &str, key: &str, n: u64) {
        let n = n.min(COUNT_EVENT_MAX * 100);
        if let Some(row) = self
            .counts
            .iter_mut()
            .find(|c| c.day == day && c.dim == dim && c.kind == kind && c.key == key)
        {
            row.count = row.count.saturating_add(n);
            return;
        }
        if self.counts.len() >= MAX_COUNT_ROWS {
            self.flush_counts(|_| true);
        }
        self.counts.push(CountRow {
            day: day.to_string(),
            dim: dim.to_string(),
            kind: kind.to_string(),
            key: key.to_string(),
            count: n,
        });
    }

    /// Turns the count rows picked by `which` into `app_count` events.
    fn flush_counts(&mut self, which: impl Fn(&CountRow) -> bool) {
        let (moving, keep): (Vec<_>, Vec<_>) = std::mem::take(&mut self.counts)
            .into_iter()
            .partition(|c| which(c));
        self.counts = keep;
        for row in moving {
            let mut left = row.count;
            while left > 0 {
                let part = left.min(COUNT_EVENT_MAX);
                left -= part;
                self.push_event(json!({
                    "v": 2, "type": "app_count", "ts_bucket": row.day, "app_version": VERSION,
                    "platform": platform(), "dim": row.dim, "kind": row.kind, "key": row.key,
                    "count": part,
                }));
            }
        }
    }

    /// Ends the open session: its `app_session` event, and the count rows that belong to it, are queued.
    /// `until` is when it ended (a crashed session ends when it was last written).
    fn close_session(&mut self, until: u64) {
        let Some(s) = self.session.take() else {
            return;
        };
        let day_end = day_start(&s.day).map(|d| d + 86_400).unwrap_or(u64::MAX);
        let end = until.min(day_end);
        let open_s = end.saturating_sub(s.started).min(OPEN_S_MAX);
        let mut event = Map::new();
        for (k, v) in [
            ("v", json!(2)),
            ("type", json!("app_session")),
            ("ts_bucket", json!(s.day)),
            ("app_version", json!(VERSION)),
            ("platform", json!(platform())),
            ("open_s", json!(open_s)),
        ] {
            event.insert(k.to_string(), v);
        }
        for c in COUNTERS {
            let n = s.counters.get(c).copied().unwrap_or(0).min(COUNTER_MAX);
            event.insert(c.to_string(), json!(n));
        }
        self.push_event(Value::Object(event));
        let day = s.day.clone();
        self.flush_counts(|c| c.day <= day);
    }

    fn start_session(&mut self, now: u64) {
        self.session = Some(Session {
            day: day_bucket(now),
            started: now,
            last_seen: now,
            counters: BTreeMap::new(),
        });
    }

    /// Closes a session that crossed midnight and starts the new day's.
    fn roll(&mut self, now: u64) {
        let today = day_bucket(now);
        match &self.session {
            Some(s) if s.day == today => {}
            Some(s) => {
                let end = day_start(&s.day).map(|d| d + 86_400).unwrap_or(now);
                self.close_session(end);
                self.start_session(now);
            }
            None => self.start_session(now),
        }
    }
}

/// The Unix time of the first second of a `YYYY-MM-DD` day.
fn day_start(day: &str) -> Option<u64> {
    let mut parts = day.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (parts.next()??, parts.next()??, parts.next()??);
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    u64::try_from(days).ok().map(|d| d * 86_400)
}

// --- the store ------------------------------------------------------------------------------

struct Inner {
    home: Option<PathBuf>,
    state: Saved,
    dirty: bool,
    /// `update` and `first_run` for this launch, worked out at start and used by the launch snapshot.
    update: &'static str,
    first_run: bool,
}

/// Tauri-managed. Inert unless built enabled (release builds only).
pub struct Telemetry {
    enabled: bool,
    inner: Mutex<Inner>,
}

impl Default for Telemetry {
    fn default() -> Self {
        Self::with_enabled(!cfg!(debug_assertions) && !cfg!(test))
    }
}

/// A saved model as the window reports it: its provider kind and the name as typed or picked.
#[derive(Deserialize, Default, Clone)]
pub struct ModelInfo {
    kind: String,
    model: String,
}

/// What the window knows when the engine's start-up outcome is known.
#[derive(Deserialize)]
pub struct LaunchInfo {
    engine: String,
    engine_ms: Option<u64>,
    photoshop: bool,
    gimp: bool,
    models: Vec<ModelInfo>,
    chat: Option<ModelInfo>,
    /// Ids of the AI apps switched to this app's engine.
    apps: Vec<String>,
    license: bool,
    approvals: String,
}

impl Telemetry {
    pub fn with_enabled(enabled: bool) -> Self {
        Self {
            enabled,
            inner: Mutex::new(Inner {
                home: None,
                state: Saved::default(),
                dirty: false,
                update: "none",
                first_run: false,
            }),
        }
    }

    fn state_path(home: &Path) -> PathBuf {
        home.join(".editmamei").join(STATE_FILE)
    }

    fn write(inner: &mut Inner) {
        let Some(home) = &inner.home else {
            return;
        };
        let path = Self::state_path(home);
        let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
        let ok = std::fs::create_dir_all(home.join(".editmamei")).is_ok()
            && std::fs::write(&tmp, inner.state.to_json().to_string()).is_ok()
            && std::fs::rename(&tmp, &path).is_ok();
        if ok {
            inner.dirty = false;
        } else {
            let _ = std::fs::remove_file(&tmp);
        }
    }

    /// Usage statistics off: nothing is kept, and the file goes.
    fn clear(inner: &mut Inner) {
        inner.state = Saved::default();
        inner.dirty = false;
        if let Some(home) = &inner.home {
            let _ = std::fs::remove_file(Self::state_path(home));
        }
    }

    /// Reads the setting and applies the off rule; `None` when nothing may be recorded.
    fn gate(inner: &mut Inner) -> Option<Gate> {
        let home = inner.home.clone()?;
        match read_gate(&home) {
            Gate::Off => {
                Self::clear(inner);
                None
            }
            g => Some(g),
        }
    }

    /// At launch: loads the saved state, queues the session an earlier run left open, and opens this run's.
    pub fn init(&self, home: PathBuf, now: u64) {
        if !self.enabled {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        inner.home = Some(home.clone());
        if Self::gate(&mut inner).is_none() {
            return;
        }
        let text = std::fs::read_to_string(Self::state_path(&home)).unwrap_or_default();
        inner.state = Saved::from_text(&text);
        if let Some(s) = inner.state.session.clone() {
            // An unclosed session ended when the state was last written.
            inner.state.close_session(s.last_seen.max(s.started));
        }
        let version_changed = inner
            .state
            .last_version
            .as_deref()
            .is_some_and(|v| v != VERSION);
        inner.update = if inner.state.update_failed {
            "failed"
        } else if version_changed {
            "installed"
        } else {
            "none"
        };
        inner.first_run = !inner.state.launched_before;
        inner.state.start_session(now);
        inner.dirty = true;
        Self::write(&mut inner);
    }

    /// Runs `f` on the state when recording is allowed. The session rolls over at midnight first.
    fn record(&self, now: u64, f: impl FnOnce(&mut Saved, &str)) {
        if !self.enabled {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if Self::gate(&mut inner).is_none() {
            return;
        }
        inner.state.roll(now);
        if let Some(s) = inner.state.session.as_mut() {
            s.last_seen = now;
        }
        let day = day_bucket(now);
        f(&mut inner.state, &day);
        inner.dirty = true;
    }

    pub fn bump(&self, now: u64, name: &str, kind: Option<&str>, key: Option<&str>, n: u64) {
        let n = n.clamp(1, COUNTER_MAX);
        if COUNTERS.contains(&name) {
            self.record(now, |st, _| {
                if let Some(s) = st.session.as_mut() {
                    let c = s.counters.entry(name.to_string()).or_insert(0);
                    *c = (*c + n).min(COUNTER_MAX);
                }
            });
        } else if MODEL_DIMS.contains(&name) {
            let kind = kind_of(kind.unwrap_or(""));
            let key = model_key(kind, key.unwrap_or(""));
            let dim = MODEL_DIMS
                .iter()
                .find(|d| **d == name)
                .copied()
                .unwrap_or(name);
            self.record(now, |st, day| st.add_count(day, dim, kind, &key, n));
        } else if name == "provider_error" {
            let kind = kind_of(kind.unwrap_or(""));
            let class = ERROR_CLASSES
                .iter()
                .find(|c| Some(**c) == key)
                .copied()
                .unwrap_or("other");
            self.record(now, |st, day| {
                st.add_count(day, "provider_error", kind, class, n);
                if let Some(s) = st.session.as_mut() {
                    let c = s.counters.entry("provider_errors".into()).or_insert(0);
                    *c = (*c + n).min(COUNTER_MAX);
                }
            });
        }
    }

    pub fn screen(&self, now: u64, id: &str) {
        if let Some(screen) = SCREENS.iter().find(|s| **s == id) {
            self.bump(now, &format!("screen_{screen}"), None, None, 1);
        }
    }

    /// An update that did not install: the next launch reports `update: failed`.
    pub fn update_failed(&self, now: u64) {
        self.record(now, |st, _| st.update_failed = true);
    }

    /// Queues this launch's `app_start` and the per-model counts that go with it.
    pub fn launch(&self, now: u64, info: &LaunchInfo) {
        let engine = match info.engine.as_str() {
            "ready" => "ready",
            "timed_out" => "timed_out",
            _ => "failed",
        };
        if !self.enabled {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if Self::gate(&mut inner).is_none() {
            return;
        }
        inner.state.roll(now);
        let day = day_bucket(now);
        let (update, first_run) = (inner.update, inner.first_run);

        let mut event = Map::new();
        let mut put = |k: &str, v: Value| {
            event.insert(k.to_string(), v);
        };
        put("v", json!(2));
        put("type", json!("app_start"));
        put("ts_bucket", json!(day));
        put("app_version", json!(VERSION));
        put("platform", json!(platform()));
        put("arch", json!(arch()));
        put("engine", json!(engine));
        if engine == "ready"
            && let Some(ms) = info.engine_ms
        {
            put("engine_time", json!(engine_time(ms)));
        }
        put("update", json!(update));
        put("photoshop", json!(info.photoshop));
        put("gimp", json!(info.gimp));
        put("first_run", json!(first_run));
        let mut per_kind = [0u64; 6];
        for m in &info.models {
            let kind = kind_of(&m.kind);
            if let Some(i) = KINDS.iter().position(|k| *k == kind) {
                per_kind[i] += 1;
            }
        }
        for (i, kind) in KINDS.iter().enumerate() {
            put(
                &format!("models_{kind}"),
                json!(per_kind[i].min(MODELS_MAX)),
            );
        }
        let chat_kind = info
            .chat
            .as_ref()
            .map(|c| kind_of(&c.kind))
            .unwrap_or("none");
        put("chat_kind", json!(chat_kind));
        for app in APPS {
            put(
                &format!("app_{app}"),
                json!(info.apps.iter().any(|a| a == app)),
            );
        }
        put("license", json!(info.license));
        put(
            "approvals",
            json!(if info.approvals == "risky" {
                "risky"
            } else {
                "all"
            }),
        );
        inner.state.push_event(Value::Object(event));
        for m in &info.models {
            let kind = kind_of(&m.kind);
            let key = model_key(kind, &m.model);
            inner.state.add_count(&day, "model_added", kind, &key, 1);
        }
        if let Some(c) = &info.chat {
            let kind = kind_of(&c.kind);
            let key = model_key(kind, &c.model);
            inner.state.add_count(&day, "chat_model", kind, &key, 1);
        }
        inner.state.launched_before = true;
        inner.state.last_version = Some(VERSION.to_string());
        inner.state.update_failed = false;
        inner.dirty = true;
        Self::write(&mut inner);
    }

    /// Writes the state when counters changed since the last write (the debounce); also refreshes `last_seen`.
    pub fn write_if_dirty(&self, now: u64) {
        if !self.enabled {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if Self::gate(&mut inner).is_none() {
            return;
        }
        if inner.dirty {
            if let Some(s) = inner.state.session.as_mut() {
                s.last_seen = s.last_seen.max(now);
            }
            Self::write(&mut inner);
        }
    }

    /// Marks the session as alive so a force-quit later ends it near now rather than at the last counter change.
    pub fn heartbeat(&self, now: u64) {
        if !self.enabled {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if let Some(s) = inner.state.session.as_mut() {
            s.last_seen = now;
            inner.dirty = true;
        }
    }

    /// Closes the session for good: the app is exiting.
    pub fn close(&self, now: u64) {
        if !self.enabled {
            return;
        }
        let mut inner = self.inner.lock().unwrap();
        if Self::gate(&mut inner).is_none() {
            return;
        }
        inner.state.close_session(now);
        inner.dirty = true;
        Self::write(&mut inner);
    }

    /// The next batch to send, with the install id added where an event carries one; `None` when nothing may be sent.
    fn next_batch(&self) -> Option<Vec<Value>> {
        if !self.enabled {
            return None;
        }
        let mut inner = self.inner.lock().unwrap();
        let Gate::Id(id) = Self::gate(&mut inner)? else {
            return None;
        };
        if inner.state.pending.is_empty() {
            return None;
        }
        let take = inner.state.pending.len().min(MAX_BATCH);
        Some(
            inner.state.pending[..take]
                .iter()
                .cloned()
                .map(|mut e| {
                    let needs_id = matches!(
                        e.get("type").and_then(Value::as_str),
                        Some("app_start" | "app_session" | "app_uninstall")
                    );
                    if needs_id && let Some(o) = e.as_object_mut() {
                        o.insert("install_id".into(), json!(id));
                    }
                    e
                })
                .collect(),
        )
    }

    fn sent(&self, n: usize) {
        let mut inner = self.inner.lock().unwrap();
        let n = n.min(inner.state.pending.len());
        inner.state.pending.drain(..n);
        inner.dirty = true;
        Self::write(&mut inner);
    }

    /// Posts what is queued, batch by batch. A failed batch stays queued for the next launch; there is no retry.
    async fn send_pending<P: Post>(&self, post: &P, endpoint: &str, timeout: Duration) {
        while let Some(batch) = self.next_batch() {
            let n = batch.len();
            let body = json!({ "events": batch }).to_string();
            if !post.post(endpoint, body, timeout).await {
                return;
            }
            self.sent(n);
        }
    }

    pub async fn flush(&self, timeout: Duration) {
        let Some(endpoint) = resolve_endpoint(std::env::var("EDITMAMEI_TELEMETRY_URL").ok()) else {
            return;
        };
        self.send_pending(&ReqwestPost, &endpoint, timeout).await;
    }
}

/// The one place that touches the network, so tests can stand in for it.
trait Post {
    async fn post(&self, url: &str, body: String, timeout: Duration) -> bool;
}

struct ReqwestPost;

impl Post for ReqwestPost {
    async fn post(&self, url: &str, body: String, timeout: Duration) -> bool {
        let Ok(client) = reqwest::Client::builder()
            .timeout(timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
        else {
            return false;
        };
        client
            .post(url)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .is_ok_and(|r| r.status().is_success())
    }
}

// --- uninstall ------------------------------------------------------------------------------

/// The uninstaller's one event. Sends synchronously with a short timeout and never fails the caller: any problem
/// (setting off, no id, no network, a refused address) just means nothing is sent.
pub fn report_uninstall() {
    if cfg!(debug_assertions) || !cfg!(windows) {
        return;
    }
    let Some(home) = home_from_env() else {
        return;
    };
    let Gate::Id(id) = read_gate(&home) else {
        return;
    };
    let Some(endpoint) = resolve_endpoint(std::env::var("EDITMAMEI_TELEMETRY_URL").ok()) else {
        return;
    };
    let body = uninstall_body(&id, now_secs());
    let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    else {
        return;
    };
    rt.block_on(ReqwestPost.post(&endpoint, body, UNINSTALL_TIMEOUT));
}

fn uninstall_body(install_id: &str, now: u64) -> String {
    json!({ "events": [{
        "v": 2, "type": "app_uninstall", "install_id": install_id, "ts_bucket": day_bucket(now),
        "app_version": VERSION, "platform": platform(),
    }] })
    .to_string()
}

// --- wiring ---------------------------------------------------------------------------------

/// Called once from `setup`: opens this run's state and starts the debounced writer.
pub fn start(app: &AppHandle) {
    let t = app.state::<Telemetry>();
    if !t.enabled {
        return;
    }
    let Ok(home) = app.path().home_dir() else {
        return;
    };
    t.init(home, now_secs());
    let handle = app.clone();
    std::thread::spawn(move || {
        let mut tick: u64 = 0;
        loop {
            std::thread::sleep(WRITE_EVERY);
            tick += 1;
            let t = handle.state::<Telemetry>();
            if tick.is_multiple_of(10) {
                t.heartbeat(now_secs());
            }
            t.write_if_dirty(now_secs());
        }
    });
}

/// `RunEvent::Exit`: ends the session, writes the state and tries once, briefly, to send.
pub fn on_exit(app: &AppHandle) {
    let t = app.state::<Telemetry>();
    t.close(now_secs());
    tauri::async_runtime::block_on(t.flush(EXIT_TIMEOUT));
}

#[tauri::command]
pub async fn telemetry_launch(state: State<'_, Telemetry>, info: LaunchInfo) -> Result<(), String> {
    state.launch(now_secs(), &info);
    state.flush(SEND_TIMEOUT).await;
    Ok(())
}

#[tauri::command]
pub fn telemetry_bump(
    state: State<'_, Telemetry>,
    name: String,
    kind: Option<String>,
    key: Option<String>,
    n: Option<u32>,
) {
    state.bump(
        now_secs(),
        &name,
        kind.as_deref(),
        key.as_deref(),
        u64::from(n.unwrap_or(1)),
    );
}

#[tauri::command]
pub fn telemetry_screen(state: State<'_, Telemetry>, id: String) {
    state.screen(now_secs(), &id);
}

#[cfg(test)]
mod tests;

//! The app's own usage events: what leaves this machine, and the only code that sends it.
//!
//! The window reports raw facts through three commands; this module maps them onto fixed lists and drops anything
//! else, so a free-text value (a chat message, a path, a model someone named themselves) cannot reach the wire. The
//! events are listed in docs/privacy.md before they are sent, and they follow the same Usage statistics setting as
//! the engine: every record and every send reads `~/.editmamei/settings.json` first.
//!
//! Nothing is sent from debug builds, tests or trial builds. The install id belongs to the engine; the app never mints one.

use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Manager, State};

use crate::util::{is_loopback_host, now_secs};

pub const DEFAULT_ENDPOINT: &str =
    "https://editmamei-telemetry-server.editmamei.workers.dev/v1/telemetry";
pub(crate) const STATE_FILE: &str = "desktop-telemetry.json";
const VERSION: &str = env!("CARGO_PKG_VERSION");
/// The released app, as in tauri.conf.json. A trial build has an identifier of its own, so that it can sit beside it.
const RELEASED_APP: &str = "com.editmamei.desktop";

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
/// How long past its last mark a session still counts as open. The writer marks it every tenth write (30 s) while
/// the app runs, so a longer gap means the computer slept or the process stopped.
const ALIVE_SLACK: u64 = 120;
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

/// The version after a family: `^\d{1,3}(\.\d{1,2}){0,2}$`, or none.
fn version_ok(v: &str) -> bool {
    if v.is_empty() {
        return true;
    }
    let mut parts = v.split('.');
    let first = parts.next().unwrap_or("");
    if first.is_empty() || first.len() > 3 || !first.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let rest: Vec<&str> = parts.collect();
    rest.len() <= 2
        && rest
            .iter()
            .all(|p| (1..=2).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()))
}

/// `<family><version>` then zero or more `-<suffix>`; the suffixes used, when the base is allowed.
fn local_base(base: &str) -> Option<Vec<&str>> {
    FAMILIES.iter().find_map(|family| {
        let rest = base.strip_prefix(family)?;
        let version_len = rest
            .find(|c: char| !(c.is_ascii_digit() || c == '.'))
            .unwrap_or(rest.len());
        if !version_ok(&rest[..version_len]) {
            return None;
        }
        let tail = &rest[version_len..];
        if tail.is_empty() {
            return Some(vec![]);
        }
        let tokens: Vec<&str> = tail.strip_prefix('-')?.split('-').collect();
        tokens
            .iter()
            .all(|t| SUFFIXES.contains(t))
            .then_some(tokens)
    })
}

/// A size such as `4b`, `0.5b`, `8x7b` or `270m`: each number at most 4 digits and one dot, no leading zero
/// (`0.5` aside), and an expert count before `x` of at most two digits.
fn is_size(token: &str) -> bool {
    let Some(unit) = token.chars().last() else {
        return false;
    };
    if unit != 'b' && unit != 'm' {
        return false;
    }
    let body = &token[..token.len() - 1];
    let valid = |p: &str| {
        let digits = p.bytes().filter(u8::is_ascii_digit).count();
        let int = p.split('.').next().unwrap_or("");
        (1..=4).contains(&digits)
            && p.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            && p.matches('.').count() <= 1
            && !p.starts_with('.')
            && !p.ends_with('.')
            && (int == "0" || !int.starts_with('0'))
    };
    let experts = |p: &str| {
        (1..=2).contains(&p.len()) && p.bytes().all(|b| b.is_ascii_digit()) && !p.starts_with('0')
    };
    match body.split_once('x') {
        None => valid(body),
        Some((n, size)) => experts(n) && !size.contains('x') && valid(size),
    }
}

/// `a3b`: the active size of a mixture-of-experts model, `a\d{1,3}b`.
fn is_active_size(token: &str) -> bool {
    token
        .strip_prefix('a')
        .and_then(|t| t.strip_suffix('b'))
        .is_some_and(|d| (1..=3).contains(&d.len()) && d.bytes().all(|b| b.is_ascii_digit()))
}

/// A release stamp as YYMM in the 2000s: `^2\d(0[1-9]|1[0-2])$`.
fn is_release(token: &str) -> bool {
    let b = token.as_bytes();
    b.len() == 4
        && b.iter().all(u8::is_ascii_digit)
        && b[0] == b'2'
        && (1..=12).contains(&token[2..].parse::<u32>().unwrap_or(0))
}

/// The tag after the `:`: `latest`, or a size followed by suffixes, at most one quantization, one active size and
/// one release stamp. Returns the tag (quantization in lowercase) and the suffix words used.
fn local_tag(tag: &str) -> Option<(String, Vec<String>)> {
    if tag == "latest" {
        return Some((tag.to_string(), vec![]));
    }
    let mut tokens = tag.split('-');
    let size = tokens.next()?;
    if !is_size(size) {
        return None;
    }
    let mut out = vec![size.to_string()];
    let mut words = vec![];
    let (mut quant, mut active, mut release) = (false, false, false);
    for token in tokens {
        let lower = token.to_ascii_lowercase();
        if QUANTS.contains(&lower.as_str()) {
            if std::mem::replace(&mut quant, true) {
                return None;
            }
            out.push(lower);
        } else if SUFFIXES.contains(&token) {
            words.push(token.to_string());
            out.push(token.to_string());
        } else if is_active_size(token) {
            if std::mem::replace(&mut active, true) {
                return None;
            }
            out.push(token.to_string());
        } else if is_release(token) {
            if std::mem::replace(&mut release, true) {
                return None;
            }
            out.push(token.to_string());
        } else {
            return None;
        }
    }
    Some((out.join("-"), words))
}

fn local_name(name: &str) -> Option<String> {
    let (base, tag) = match name.split_once(':') {
        Some((base, tag)) => (base, Some(tag)),
        None => (name, None),
    };
    let mut words: Vec<String> = local_base(base)?.into_iter().map(str::to_string).collect();
    let result = match tag {
        None => base.to_string(),
        Some(tag) => {
            let (tag, tag_words) = local_tag(tag)?;
            words.extend(tag_words);
            format!("{base}:{tag}")
        }
    };
    // No suffix word may appear twice.
    let mut seen = words.clone();
    seen.sort_unstable();
    seen.dedup();
    if seen.len() != words.len() {
        return None;
    }
    catalog_shape(&result).then_some(result)
}

/// What a model name becomes on the wire: the name itself under the rule for its provider kind, else `custom`.
/// A hosted id must have the catalog shape (no lowercasing) and start like the provider's own model ids, and only
/// OpenRouter's may contain `:` (a `:` in the others marks a fine-tune named by its owner). A local or other model
/// must be a public family, version, suffix and tag, so a name someone chose themselves never leaves the machine.
pub fn model_key(kind: &str, name: &str) -> String {
    let hosted = |prefixes: &[&str]| {
        (catalog_shape(name) && !name.contains(':') && prefixes.iter().any(|p| name.starts_with(p)))
            .then(|| name.to_string())
    };
    let allowed = match kind {
        "openrouter" => catalog_shape(name).then(|| name.to_string()),
        "anthropic" => hosted(ANTHROPIC_PREFIXES),
        "openai" => hosted(OPENAI_PREFIXES),
        "gemini" => hosted(GEMINI_PREFIXES),
        _ => local_name(name),
    };
    allowed.unwrap_or_else(|| "custom".to_string())
}

/// How each hosted provider's own model ids begin. A name typed into a provider's model field that starts any other
/// way is sent as `custom`.
const ANTHROPIC_PREFIXES: &[&str] = &["claude-"];
const OPENAI_PREFIXES: &[&str] = &["gpt-", "chatgpt-", "o1", "o3", "o4", "codex-"];
const GEMINI_PREFIXES: &[&str] = &["gemini-", "gemma-"];

fn kind_of(raw: &str) -> &'static str {
    KINDS
        .iter()
        .find(|k| **k == raw)
        .copied()
        .unwrap_or("other")
}

/// The wire token for the host OS, the engine's (`process.platform`).
pub(crate) fn platform() -> &'static str {
    if cfg!(windows) {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

pub(crate) fn arch() -> &'static str {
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
pub(crate) fn day_bucket(secs: u64) -> String {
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

pub(crate) fn is_install_id(s: &str) -> bool {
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
    // Offline mode (the engine's `offline` setting): anything there but false reads as on, as the engine reads it.
    if v.get("offline").is_some_and(|o| o != &Value::Bool(false)) {
        return Gate::Off;
    }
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

/// Whether the engine's settings say Desktop has started here before (`install.desktop_launched`). It lives there,
/// not in the usage state, so turning usage statistics off (which deletes that state) does not make the next launch
/// read as the first.
pub(crate) fn launched_flag(home: &Path) -> bool {
    let Ok(bytes) = std::fs::read(home.join(".editmamei").join("settings.json")) else {
        return false;
    };
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    serde_json::from_slice::<Value>(body).ok().and_then(|v| {
        v.pointer("/install/desktop_launched")
            .and_then(Value::as_bool)
    }) == Some(true)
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

pub(crate) fn home_from_env() -> Option<PathBuf> {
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
    /// How long the window was closed while the app went on without it.
    hidden_s: u64,
    /// Since when it is closed now.
    hidden_since: Option<u64>,
    counters: BTreeMap<String, u64>,
}

impl Session {
    /// Said again, it changes nothing.
    fn window_shown(&mut self, now: u64, shown: bool) {
        if !shown {
            self.hidden_since.get_or_insert(now);
        } else if let Some(since) = self.hidden_since.take() {
            self.hidden_s += now.saturating_sub(since);
        }
    }

    /// How long the window was open, when the session ends then.
    fn open_s(&self, end: u64) -> u64 {
        let hidden = self.hidden_since.map_or(0, |t| end.saturating_sub(t));
        end.saturating_sub(self.started)
            .saturating_sub(self.hidden_s.saturating_add(hidden))
            .min(OPEN_S_MAX)
    }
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
                "day": s.day, "started": s.started, "last_seen": s.last_seen,
                "hidden_s": s.hidden_s, "hidden_since": s.hidden_since, "counters": s.counters,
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
        // A session whose day is damaged is dropped: its event would be refused and take its batch with it.
        let session = v
            .get("session")
            .filter(|s| {
                s.is_object() && s.get("day").and_then(Value::as_str).is_some_and(valid_day)
            })
            .map(|s| Session {
                day: str_of(s, "day"),
                started: u64_of(s, "started"),
                last_seen: u64_of(s, "last_seen"),
                hidden_s: u64_of(s, "hidden_s"),
                hidden_since: s.get("hidden_since").and_then(Value::as_u64),
                counters: s
                    .get("counters")
                    .and_then(Value::as_object)
                    .map(|o| {
                        o.iter()
                            .filter(|(k, _)| COUNTERS.contains(&k.as_str()))
                            .filter_map(|(k, n)| {
                                n.as_u64().map(|n| (k.clone(), n.min(COUNTER_MAX)))
                            })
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
                    .filter(count_row_ok)
                    .collect()
            })
            .unwrap_or_default();
        let pending = v
            .get("pending")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter(|e| event_ok(e)).cloned().collect())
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
        let open_s = s.open_s(end);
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
            hidden_s: 0,
            hidden_since: None,
            counters: BTreeMap::new(),
        });
    }

    /// Brings the session to today. Each day the app was running through gets its own `app_session`, split at
    /// midnight. A day counts only while the session was alive, up to its last mark plus `ALIVE_SLACK`: days a
    /// computer slept through send nothing, and today's session then starts now. True when a session was closed.
    fn roll(&mut self, now: u64) -> bool {
        let today = day_bucket(now);
        let Some(s) = &self.session else {
            self.start_session(now);
            return false;
        };
        if s.day == today {
            return false;
        }
        let last_seen = s.last_seen.max(s.started);
        let alive_until = last_seen.saturating_add(ALIVE_SLACK).min(now);
        for _ in 0..3_700 {
            let Some(s) = &self.session else { break };
            if s.day == today {
                break;
            }
            let hidden = s.hidden_since.is_some();
            match day_start(&s.day) {
                Some(start) if s.day < today && alive_until > start + 86_400 => {
                    // Still running at midnight: close this day there and carry on from midnight.
                    let midnight = start + 86_400;
                    self.close_session(midnight);
                    self.start_session(midnight);
                    if let Some(next) = self.session.as_mut() {
                        next.last_seen = last_seen.max(midnight);
                        next.window_shown(midnight, !hidden);
                    }
                }
                _ => {
                    // Not seen past this day's midnight (or the clock moved back): end it then, start fresh now.
                    self.close_session(alive_until);
                    self.start_session(now);
                    if let Some(next) = self.session.as_mut() {
                        next.window_shown(now, !hidden);
                    }
                    return true;
                }
            }
        }
        if self.session.is_none() {
            self.start_session(now);
        }
        true
    }
}

// --- re-checking what was saved --------------------------------------------------------------

fn valid_day(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
        && day_start(s).is_some_and(|t| day_bucket(t) == s)
}

fn valid_version(s: &str) -> bool {
    let core = s.split('-').next().unwrap_or("");
    let nums: Vec<&str> = core.split('.').collect();
    s.len() <= 32
        && nums.len() == 3
        && nums
            .iter()
            .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
}

/// A saved count row that could still be sent: a listed dimension and kind, a key under the same rule.
fn count_row_ok(c: &CountRow) -> bool {
    valid_day(&c.day)
        && c.count > 0
        && KINDS.contains(&c.kind.as_str())
        && match c.dim.as_str() {
            "provider_error" => ERROR_CLASSES.contains(&c.key.as_str()),
            d if MODEL_DIMS.contains(&d) => model_key(&c.kind, &c.key) == c.key,
            _ => false,
        }
}

const START_FIELDS: [&str; 19] = [
    "v",
    "type",
    "ts_bucket",
    "app_version",
    "platform",
    "arch",
    "engine",
    "engine_time",
    "update",
    "photoshop",
    "gimp",
    "first_run",
    "chat_kind",
    "app_claude_desktop",
    "app_claude_code",
    "app_cursor",
    "app_codex",
    "license",
    "approvals",
];
const START_BOOLS: [&str; 8] = [
    "photoshop",
    "gimp",
    "first_run",
    "app_claude_desktop",
    "app_claude_code",
    "app_cursor",
    "app_codex",
    "license",
];

/// A saved event that still holds exactly the fields and values the app would send today. Anything else
/// (an older shape, a damaged or edited file) is dropped instead of being sent.
fn event_ok(e: &Value) -> bool {
    let Some(o) = e.as_object() else {
        return false;
    };
    let int = |k: &str, max: u64| o.get(k).and_then(Value::as_u64).is_some_and(|n| n <= max);
    let word = |k: &str, list: &[&str]| {
        o.get(k)
            .and_then(Value::as_str)
            .is_some_and(|w| list.contains(&w))
    };
    let common = o.get("v") == Some(&json!(2))
        && o.get("ts_bucket")
            .and_then(Value::as_str)
            .is_some_and(valid_day)
        && o.get("app_version")
            .and_then(Value::as_str)
            .is_some_and(valid_version)
        && word("platform", &["win32", "darwin", "linux"]);
    if !common {
        return false;
    }
    let common_keys = ["v", "type", "ts_bucket", "app_version", "platform"];
    let only = |extra: &[&str]| {
        o.len() == common_keys.len() + extra.len()
            && common_keys.iter().chain(extra).all(|k| o.contains_key(*k))
    };
    match o.get("type").and_then(Value::as_str) {
        Some("app_session") => {
            let mut extra = vec!["open_s"];
            extra.extend(COUNTERS);
            only(&extra)
                && int("open_s", OPEN_S_MAX)
                && COUNTERS.iter().all(|c| int(c, COUNTER_MAX))
        }
        Some("app_count") => {
            let kind = o.get("kind").and_then(Value::as_str).unwrap_or("");
            let key = o.get("key").and_then(Value::as_str).unwrap_or("");
            only(&["dim", "kind", "key", "count"])
                && o.get("count")
                    .and_then(Value::as_u64)
                    .is_some_and(|n| (1..=COUNT_EVENT_MAX).contains(&n))
                && KINDS.contains(&kind)
                && match o.get("dim").and_then(Value::as_str).unwrap_or("") {
                    "provider_error" => ERROR_CLASSES.contains(&key),
                    d if MODEL_DIMS.contains(&d) => model_key(kind, key) == key,
                    _ => false,
                }
        }
        Some("app_start") => {
            let models = KINDS.iter().map(|k| format!("models_{k}"));
            let ready = o.get("engine").and_then(Value::as_str) == Some("ready");
            let all_known = o.keys().all(|k| {
                START_FIELDS.contains(&k.as_str())
                    || k.strip_prefix("models_")
                        .is_some_and(|m| KINDS.contains(&m))
            });
            let required = ["engine", "update", "chat_kind", "approvals"];
            all_known
                && required.iter().all(|k| o.contains_key(*k))
                && START_BOOLS
                    .iter()
                    .all(|k| o.get(*k).is_some_and(Value::is_boolean))
                && models.into_iter().all(|k| int(&k, MODELS_MAX))
                && word("engine", &["ready", "failed", "timed_out"])
                && word("update", &["none", "installed", "failed"])
                && word("approvals", &["all", "risky"])
                && word(
                    "chat_kind",
                    &[
                        "anthropic",
                        "openai",
                        "gemini",
                        "openrouter",
                        "ollama",
                        "other",
                        "none",
                    ],
                )
                && (o.get("engine_time").is_none()
                    || (ready
                        && word("engine_time", &["lt2s", "lt5s", "lt15s", "lt60s", "gte60s"])))
                && (o.get("arch").is_none() || word("arch", &["x64", "arm64", "other"]))
        }
        _ => false,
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

/// Tauri-managed. Inert unless enabled (`sends_usage`).
pub struct Telemetry {
    enabled: bool,
    inner: Mutex<Inner>,
    /// A send is under way: the launch flush and the exit flush never post the same batch twice.
    sending: AtomicBool,
}

const RELEASE_BUILD: bool = !cfg!(debug_assertions) && !cfg!(test);

/// Whether a build has usage events at all, before the person's own setting. A trial shares the settings file, and with it the
/// install id, with the released app beside it.
fn sends_usage(release_build: bool, identifier: &str) -> bool {
    release_build && identifier == RELEASED_APP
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
    pub fn of_app(identifier: &str) -> Self {
        Self::with_enabled(sends_usage(RELEASE_BUILD, identifier))
    }

    pub fn with_enabled(enabled: bool) -> Self {
        Self {
            enabled,
            sending: AtomicBool::new(false),
            inner: Mutex::new(Inner {
                home: None,
                state: Saved::default(),
                dirty: false,
                update: "none",
                first_run: false,
            }),
        }
    }

    /// The state, even if a thread panicked while holding it (the exit path must still be able to write).
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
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
        let mut inner = self.lock();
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
        inner.first_run = !inner.state.launched_before && !launched_flag(&home);
        inner.state.start_session(now);
        inner.dirty = true;
        Self::write(&mut inner);
    }

    /// Runs `f` on the state when recording is allowed. The session rolls over at midnight first.
    fn record(&self, now: u64, f: impl FnOnce(&mut Saved, &str)) {
        if !self.enabled {
            return;
        }
        let mut inner = self.lock();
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

    /// The window was closed while the app goes on, or can be seen again. The time in between is no open time.
    pub fn window_shown(&self, now: u64, shown: bool) {
        self.record(now, |st, _| {
            if let Some(s) = st.session.as_mut() {
                s.window_shown(now, shown);
            }
        });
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
        let mut inner = self.lock();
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

    /// Writes the state when counters changed since the last write (the debounce).
    #[cfg(test)]
    pub fn write_if_dirty(&self, now: u64) {
        self.tick(now, false);
    }

    /// The periodic writer's step: closes a day that ended (an app left open still reports each day), marks the
    /// session alive when `beat` is set so a force-quit later ends it near now, and writes what changed. Gated like
    /// every record.
    pub fn tick(&self, now: u64, beat: bool) {
        if !self.enabled {
            return;
        }
        let mut inner = self.lock();
        if Self::gate(&mut inner).is_none() {
            return;
        }
        if inner.state.roll(now) {
            inner.dirty = true;
        }
        if beat && let Some(s) = inner.state.session.as_mut() {
            s.last_seen = now;
            inner.dirty = true;
        }
        if inner.dirty {
            if let Some(s) = inner.state.session.as_mut() {
                s.last_seen = s.last_seen.max(now);
            }
            Self::write(&mut inner);
        }
    }

    /// Closes the session for good: the app is exiting.
    pub fn close(&self, now: u64) {
        if !self.enabled {
            return;
        }
        let mut inner = self.lock();
        if Self::gate(&mut inner).is_none() {
            return;
        }
        inner.state.roll(now);
        inner.state.close_session(now);
        inner.dirty = true;
        Self::write(&mut inner);
    }

    /// The next batch to send, with the install id added where an event carries one; `None` when nothing may be sent.
    fn next_batch(&self) -> Option<Vec<Value>> {
        if !self.enabled {
            return None;
        }
        let mut inner = self.lock();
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
        let mut inner = self.lock();
        // Usage statistics may have been turned off while the batch was in flight: then there is nothing to update,
        // and the deleted file stays deleted.
        if Self::gate(&mut inner).is_none() {
            return;
        }
        let n = n.min(inner.state.pending.len());
        inner.state.pending.drain(..n);
        inner.dirty = true;
        Self::write(&mut inner);
    }

    /// Posts what is queued, batch by batch. A batch the server refuses for good (a 4xx other than 408 and 429)
    /// is dropped so it cannot block the ones behind it; any other failure leaves it queued for the next launch.
    /// There is no retry loop, and only one send runs at a time.
    async fn send_pending<P: Post>(&self, post: &P, endpoint: &str, timeout: Duration) {
        if self.sending.swap(true, Ordering::AcqRel) {
            return;
        }
        let _release = Release(&self.sending);
        while let Some(batch) = self.next_batch() {
            let n = batch.len();
            let body = json!({ "events": batch }).to_string();
            match post.post(endpoint, body, timeout).await {
                Outcome::Sent | Outcome::Drop => self.sent(n),
                Outcome::Retry => return,
            }
        }
    }

    pub async fn flush(&self, timeout: Duration) {
        let Some(endpoint) = resolve_endpoint(std::env::var("EDITMAMEI_TELEMETRY_URL").ok()) else {
            return;
        };
        self.send_pending(&ReqwestPost, &endpoint, timeout).await;
    }
}

/// Clears the in-flight flag when a send ends, however it ends.
struct Release<'a>(&'a AtomicBool);

impl Drop for Release<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// What became of one batch.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Outcome {
    /// Accepted (2xx).
    Sent,
    /// Refused for good (a 4xx other than 408 and 429): it can never succeed, so it is not kept.
    Drop,
    /// A 5xx, 408, 429 or no answer at all: kept for the next launch.
    Retry,
}

impl Outcome {
    fn of_status(code: u16) -> Outcome {
        match code {
            200..=299 => Outcome::Sent,
            408 | 429 => Outcome::Retry,
            400..=499 => Outcome::Drop,
            _ => Outcome::Retry,
        }
    }
}

/// The one place that touches the network, so tests can stand in for it.
trait Post {
    async fn post(&self, url: &str, body: String, timeout: Duration) -> Outcome;
}

struct ReqwestPost;

impl Post for ReqwestPost {
    async fn post(&self, url: &str, body: String, timeout: Duration) -> Outcome {
        let Ok(client) = reqwest::Client::builder()
            .timeout(timeout)
            .redirect(reqwest::redirect::Policy::none())
            .build()
        else {
            return Outcome::Retry;
        };
        match client
            .post(url)
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
        {
            Ok(r) => Outcome::of_status(r.status().as_u16()),
            Err(_) => Outcome::Retry,
        }
    }
}

// --- uninstall ------------------------------------------------------------------------------

/// The uninstaller's one event. Sends synchronously with a short timeout and never fails the caller: any problem
/// (setting off, no id, no network, a refused address) just means nothing is sent.
pub fn report_uninstall(identifier: &str) {
    if !cfg!(windows) || !sends_usage(RELEASE_BUILD, identifier) {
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
    // A lookup still hanging in a worker thread must not hold the uninstaller up.
    rt.shutdown_timeout(Duration::ZERO);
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
            t.tick(now_secs(), tick.is_multiple_of(10));
        }
    });
}

/// `RunEvent::Exit`: ends the session, writes the state and tries once, briefly, to send.
pub fn on_exit(app: &AppHandle) {
    let t = app.state::<Telemetry>();
    t.close(now_secs());
    tauri::async_runtime::block_on(t.flush(EXIT_TIMEOUT));
}

/// The window was closed while the app goes on without it, or can be seen again.
pub fn window_shown(app: &AppHandle, shown: bool) {
    app.state::<Telemetry>().window_shown(now_secs(), shown);
}

#[tauri::command]
pub async fn telemetry_launch(
    app: AppHandle,
    state: State<'_, Telemetry>,
    info: LaunchInfo,
) -> Result<(), String> {
    state.launch(now_secs(), &info);
    state.flush(SEND_TIMEOUT).await;
    // Whatever the usage setting says: the flag is not usage data, and it must outlive turning statistics off.
    if state.enabled
        && let Ok(home) = app.path().home_dir()
        && !launched_flag(&home)
    {
        let _ = crate::cli::run_launcher(
            &app,
            vec![
                "config".into(),
                "set".into(),
                "install.desktop_launched".into(),
                "true".into(),
            ],
        )
        .await;
    }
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

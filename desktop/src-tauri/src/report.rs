//! "Report a problem": the only code that sends a problem report, and the only code that knows where to.
//!
//! The window builds the draft (what happened, the kind, the diagnostics it showed the person, an optional picture
//! of the app window) and hands it here. This module checks the draft against the same limits the server enforces,
//! adds the install id, the app version and the platform, and either sends it or, while offline mode is on, refuses
//! and lets the window save it to a file instead. Nothing is sent unless the person presses Send.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tauri::{AppHandle, Manager};

use crate::error::AppError;
use crate::telemetry::{arch, day_bucket, home_from_env, is_install_id, model_key, platform};
use crate::util::{is_loopback_host, now_secs};

pub const DEFAULT_ENDPOINT: &str = "https://reports.editmamei.com/v1/report";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const SEND_TIMEOUT: Duration = Duration::from_secs(60);

/// The server's limits, checked here first so the person gets a plain sentence instead of a refusal.
pub const MAX_DESCRIPTION: usize = 5_000;
pub const MAX_EMAIL: usize = 254;
pub const MAX_DIAGNOSTICS_BYTES: usize = 256 * 1024;
pub const MAX_SCREENSHOT_BYTES: usize = 2 * 1024 * 1024;
const KINDS: [&str; 4] = ["bug", "crash", "confusing", "idea"];

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Screenshot {
    #[serde(rename = "type")]
    pub kind: String,
    /// Base64 of the image bytes.
    pub data: String,
}

/// What the window hands over. Unknown fields are refused, so the window cannot add anything the person did not see.
#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    pub kind: String,
    pub description: String,
    #[serde(default)]
    pub contact_email: Option<String>,
    #[serde(default)]
    pub diagnostics: Option<Map<String, Value>>,
    #[serde(default)]
    pub screenshot: Option<Screenshot>,
}

/// What this module adds to every report; the window shows it in "See exactly what's sent".
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Meta {
    pub install_id: String,
    pub app_version: String,
    pub os: String,
    pub arch: String,
    /// Offline mode is on: the window offers only "Save report to a file".
    pub offline: bool,
}

/// The settings the report reads: the engine's install id (only while Usage statistics is on) and offline mode.
#[derive(Debug, PartialEq)]
pub struct Settings {
    pub install_id: Option<String>,
    pub offline: bool,
}

/// Reads `~/.editmamei/settings.json`. An unreadable file counts as offline, so a broken file never sends.
pub fn read_settings(home: &Path) -> Settings {
    let bytes = match std::fs::read(home.join(".editmamei").join("settings.json")) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Settings {
                install_id: None,
                offline: false,
            };
        }
        Err(_) => {
            return Settings {
                install_id: None,
                offline: true,
            };
        }
    };
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let Ok(v) = serde_json::from_slice::<Value>(body) else {
        return Settings {
            install_id: None,
            offline: true,
        };
    };
    // As the engine reads it: anything there but false is on.
    let offline = v.get("offline").is_some_and(|o| o != &Value::Bool(false));
    // The install id goes with a report only while Usage statistics is on, read as the app's own usage events read
    // it (exactly true, and offline mode off). Otherwise the report is not linked to the usage records.
    let usage = !offline && v.pointer("/telemetry/usage") == Some(&Value::Bool(true));
    Settings {
        install_id: v
            .pointer("/telemetry/install_id")
            .and_then(Value::as_str)
            .filter(|s| usage && is_install_id(s))
            .map(str::to_string),
        offline,
    }
}

/// A report without the install id (none yet, or Usage statistics off) gets one random id for this run of the app,
/// never written anywhere. It stays the same for the run so the preview shows exactly what is sent.
fn session_id() -> String {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| {
        let mut b = [0u8; 16];
        if getrandom::fill(&mut b).is_err() {
            return "0".repeat(32);
        }
        b.iter().map(|x| format!("{x:02x}")).collect()
    })
    .clone()
}

pub fn meta_from(settings: &Settings) -> Meta {
    Meta {
        install_id: settings.install_id.clone().unwrap_or_else(session_id),
        app_version: VERSION.to_string(),
        os: platform().to_string(),
        arch: arch().to_string(),
        offline: settings.offline,
    }
}

fn current_settings() -> Settings {
    match home_from_env() {
        Some(home) => read_settings(&home),
        None => Settings {
            install_id: None,
            offline: false,
        },
    }
}

/// Control and text-direction characters, which the server refuses in an email address.
fn invisible(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{200E}'
                | '\u{200F}'
                | '\u{061C}'
                | '\u{FEFF}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202A}'..='\u{202E}'
                | '\u{2066}'..='\u{2069}'
        )
}

fn email_ok(e: &str) -> bool {
    if e.len() > MAX_EMAIL
        || e.chars()
            .any(|c| c.is_whitespace() || invisible(c) || "<>()[]\\,;:\"".contains(c))
    {
        return false;
    }
    let Some((local, domain)) = e.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && local.len() <= 64
        && !domain.contains('@')
        && domain.contains('.')
        && domain.split('.').all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

fn magic_matches(kind: &str, bytes: &[u8]) -> bool {
    match kind {
        "image/png" => {
            bytes.len() > 8 && bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        }
        "image/jpeg" => bytes.len() > 3 && bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        _ => false,
    }
}

/// Checks a draft against the server's limits. The sentence is for the person.
pub fn check(d: &Draft) -> Result<(), String> {
    if !KINDS.contains(&d.kind.as_str()) {
        return Err("Choose what kind of problem this is.".into());
    }
    if d.description.trim().is_empty() {
        return Err("Say what happened first.".into());
    }
    if d.description.encode_utf16().count() > MAX_DESCRIPTION {
        return Err(format!(
            "Keep the description under {MAX_DESCRIPTION} characters."
        ));
    }
    if let Some(e) = &d.contact_email
        && !email_ok(e.trim())
    {
        return Err("That email address does not look right. Check it, or leave it empty.".into());
    }
    if let Some(diag) = &d.diagnostics {
        let len = serde_json::to_vec(diag)
            .map(|v| v.len())
            .unwrap_or(usize::MAX);
        if len > MAX_DIAGNOSTICS_BYTES {
            return Err(
                "The diagnostics are too large to send. Turn them off and try again.".into(),
            );
        }
    }
    if let Some(s) = &d.screenshot {
        let too_big =
            || "The picture of the window is too large. Turn it off and try again.".to_string();
        if s.data.len() > MAX_SCREENSHOT_BYTES / 3 * 4 + 4 {
            return Err(too_big());
        }
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&s.data) else {
            return Err(
                "The picture of the window could not be read. Turn it off and try again.".into(),
            );
        };
        if bytes.len() > MAX_SCREENSHOT_BYTES {
            return Err(too_big());
        }
        if !magic_matches(&s.kind, &bytes) {
            return Err(
                "The picture of the window could not be read. Turn it off and try again.".into(),
            );
        }
    }
    Ok(())
}

/// The exact body the server receives.
pub fn body(d: &Draft, meta: &Meta) -> Value {
    let mut b = json!({
        "install_id": meta.install_id,
        "app_version": meta.app_version,
        "os": meta.os,
        "arch": meta.arch,
        "kind": d.kind,
        "description": d.description,
    });
    let m = b.as_object_mut().expect("object");
    if let Some(e) = d
        .contact_email
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty())
    {
        m.insert("contact_email".into(), json!(e));
    }
    if let Some(diag) = &d.diagnostics {
        m.insert("diagnostics".into(), Value::Object(diag.clone()));
    }
    if let Some(s) = &d.screenshot {
        m.insert(
            "screenshot".into(),
            json!({ "type": s.kind, "data": s.data }),
        );
    }
    b
}

/// The report address: `EDITMAMEI_REPORTS_URL` when it is https (or http to this machine), else the default.
/// An override that is neither gives `None`: nothing is sent, rather than quietly sending elsewhere.
pub fn resolve_endpoint(override_url: Option<String>) -> Option<String> {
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

/// The sentence for a refusal, from the server's status and error code.
pub fn refusal(status: u16, code: &str) -> String {
    match (status, code) {
        (429, "daily_limit") => "This app has sent several reports today. Try again tomorrow, or save the report to a file.".into(),
        (429, _) => "Several reports went out just now. Wait a minute, then send again.".into(),
        (413, _) => "The report is too large. Turn off the picture of the window and try again.".into(),
        (400, _) | (415, _) => format!("The report was not accepted ({code}). Save it to a file and send it to us another way."),
        _ => format!("The report could not be delivered (status {status}). Try again later, or save it to a file."),
    }
}

/// A report id as the server issues it: "R-" and six characters without 0, O, 1 or I.
pub fn report_id_ok(id: &str) -> bool {
    id.len() == 8
        && id.starts_with("R-")
        && id[2..]
            .chars()
            .all(|c| matches!(c, '2'..='9' | 'A'..='H' | 'J'..='N' | 'P'..='Z'))
}

// --- commands ---------------------------------------------------------------------------------

/// The install id, version and platform added to every report, and whether offline mode is on.
#[tauri::command]
pub fn report_meta() -> Meta {
    meta_from(&current_settings())
}

/// The name a report uses for the chat's model, under the rule usage statistics follow: a public model name, or `custom`
/// for one the person named themselves.
#[tauri::command]
pub fn report_model(kind: String, model: String) -> String {
    model_key(&kind, &model)
}

/// Offline mode refuses sending before anything else is looked at; the window then offers only saving.
fn send_allowed(settings: &Settings) -> Result<(), AppError> {
    if settings.offline {
        return Err(AppError::new(
            "offline",
            "Offline mode is on, so nothing is sent. Save the report to a file instead.",
        ));
    }
    Ok(())
}

/// Sends the report and returns its id ("R-7F3K2Q"). Refused while offline mode is on.
#[tauri::command]
pub async fn report_send(draft: Draft) -> Result<String, AppError> {
    let settings = current_settings();
    send_allowed(&settings)?;
    check(&draft).map_err(AppError::from)?;
    let endpoint =
        resolve_endpoint(std::env::var("EDITMAMEI_REPORTS_URL").ok()).ok_or_else(|| {
            AppError::from("The report address is not set up correctly, so nothing was sent.")
        })?;
    let payload = body(&draft, &meta_from(&settings));
    let client = reqwest::Client::builder()
        .timeout(SEND_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| AppError::from("The report could not be sent. Try again."))?;
    let res = client
        .post(&endpoint)
        .header("content-type", "application/json")
        .body(payload.to_string())
        .send()
        .await
        .map_err(|_| {
            AppError::from(
                "The report could not be sent. Check your internet connection and try again.",
            )
        })?;
    let status = res.status().as_u16();
    let answer: Value = res.json().await.unwrap_or(Value::Null);
    if status == 201 {
        return match answer.get("report_id").and_then(Value::as_str) {
            Some(id) if report_id_ok(id) => Ok(id.to_string()),
            _ => Err(AppError::from(
                "The report was sent, but no report ID came back.",
            )),
        };
    }
    let code = answer
        .pointer("/error/code")
        .and_then(Value::as_str)
        .unwrap_or("");
    let code: String = code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(40)
        .collect();
    Err(AppError::from(refusal(status, &code)))
}

fn save_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .download_dir()
        .ok()
        .filter(|d| d.is_dir())
        .or_else(home_from_env)
        .ok_or_else(|| "No folder to save the report in was found.".to_string())
}

/// The file name for a saved report, from the time.
pub fn file_name(secs: u64) -> String {
    let t = secs % 86_400;
    format!(
        "editmamei-report-{}-{:02}{:02}{:02}.json",
        day_bucket(secs),
        t / 3_600,
        t % 3_600 / 60,
        t % 60
    )
}

/// Writes `text` to a new file named `name` in `dir`, never over an existing one: a second save in the same
/// second gets `-2`, then `-3`, and so on. The whole file is written to a temporary file in the same folder
/// first and only then given its name, so a failed write never leaves a partial report behind.
fn write_new(dir: &Path, name: &str, text: &str) -> std::io::Result<PathBuf> {
    use std::io::Write;
    write_new_with(dir, name, |f| f.write_all(text.as_bytes()))
}

fn write_new_with(
    dir: &Path,
    name: &str,
    write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<PathBuf> {
    let mut b = [0u8; 8];
    getrandom::fill(&mut b).map_err(|_| std::io::Error::other("no randomness"))?;
    let tag: String = b.iter().map(|x| format!("{x:02x}")).collect();
    let tmp = dir.join(format!(".editmamei-report-{tag}.tmp"));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .and_then(|mut f| {
            write(&mut f)?;
            f.sync_all()
        });
    let placed = written.and_then(|()| place(&tmp, dir, name));
    // Gone already when it was placed by rename; otherwise never left behind.
    let _ = std::fs::remove_file(&tmp);
    placed
}

/// Gives the finished temporary file the first free name. A hard link fails when the name is taken, so an
/// existing file is never replaced; a folder that takes no hard links (some USB drives and network shares)
/// gets a rename once the name is seen to be free.
fn place(tmp: &Path, dir: &Path, name: &str) -> std::io::Result<PathBuf> {
    let stem = name.strip_suffix(".json").unwrap_or(name);
    for n in 1..=20 {
        let path = if n == 1 {
            dir.join(name)
        } else {
            dir.join(format!("{stem}-{n}.json"))
        };
        match std::fs::hard_link(tmp, &path) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(_) if std::fs::symlink_metadata(&path).is_ok() => continue,
            Err(_) => {
                std::fs::rename(tmp, &path)?;
                return Ok(path);
            }
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "no free file name",
    ))
}

/// Writes the report, exactly as it would be sent, to the Downloads folder (or the home folder when there
/// is none). Returns the file's path.
#[tauri::command]
pub async fn report_save(app: AppHandle, draft: Draft) -> Result<String, AppError> {
    check(&draft).map_err(AppError::from)?;
    let payload = body(&draft, &meta_from(&current_settings()));
    let dir = save_dir(&app)?;
    let name = file_name(now_secs());
    let text = serde_json::to_string_pretty(&payload)
        .map_err(|_| AppError::from("The report could not be written."))?;
    tauri::async_runtime::spawn_blocking(move || {
        write_new(&dir, &name, &text)
            .map(|path| path.display().to_string())
            .map_err(|_| {
                AppError::from(
                    "The report could not be saved. Check that the folder can be written to.",
                )
            })
    })
    .await
    .map_err(|_| AppError::from("The report could not be saved."))?
}

#[cfg(test)]
mod tests;

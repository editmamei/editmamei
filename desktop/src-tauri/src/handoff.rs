//! The Mark up window and its file handoff with the engine.
//!
//! A tool that wants a panel (the markup panel) writes `~/.editmamei/handoff/<id>/request.json` and starts
//! this app with `--handoff <id>`. The app opens a separate window for it and, when the user sends or cancels,
//! writes `response.json` next to the request (atomically, first answer wins). Everything here is strict: the
//! id must be a UUID, every path is built from the handoff root and that id only, and sizes are capped.

use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use crate::error::AppError;

/// The most a request file may weigh (it carries one preview picture as base64).
const MAX_REQUEST_BYTES: u64 = 16_000_000;
/// The most a response file may weigh; the engine refuses anything larger.
const MAX_RESPONSE_BYTES: usize = 8_000_000;
const MAX_BLOCKS: usize = 8;
const WINDOW_PREFIX: &str = "markup-";

/// Set while the main window was left hidden because the app was started only to show a handoff.
#[derive(Default)]
pub struct Companion {
    pub main_hidden: AtomicBool,
}

/// A UUID in its 8-4-4-4-12 hexadecimal form: the only shape of handoff id the engine makes.
pub fn is_uuid(s: &str) -> bool {
    let parts: Vec<&str> = s.split('-').collect();
    let lens = [8usize, 4, 4, 4, 12];
    parts.len() == 5
        && parts
            .iter()
            .zip(lens)
            .all(|(p, n)| p.len() == n && p.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn handoff_root(home: &Path) -> PathBuf {
    home.join(".editmamei").join("handoff")
}

/// The sentence for an answer that could not be written.
const SAVE_FAILED: &str =
    "Your answer could not be saved. Close this window and ask again in your AI app.";

/// The sentence a window shows when its request ran out of time.
pub const EXPIRED: &str = "This request expired; ask again in your AI app.";

fn now_secs() -> i64 {
    crate::util::now_secs() as i64
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = (if y >= 0 { y } else { y - 399 }) / 400;
    let yoe = y - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Seconds since the epoch for `YYYY-MM-DDTHH:MM:SS[.fff]Z`, the form the engine writes.
fn parse_utc(s: &str) -> Option<i64> {
    let s = s.strip_suffix('Z')?;
    let (date, time) = s.split_once('T')?;
    let mut d = date.split('-');
    let (y, m, day) = (
        d.next()?.parse::<i64>().ok()?,
        d.next()?.parse::<i64>().ok()?,
        d.next()?.parse::<i64>().ok()?,
    );
    let time = time.split('.').next()?;
    let mut t = time.split(':');
    let (hh, mm, ss) = (
        t.next()?.parse::<i64>().ok()?,
        t.next()?.parse::<i64>().ok()?,
        t.next()?.parse::<i64>().ok()?,
    );
    if d.next().is_some()
        || !(1..=12).contains(&m)
        || !(1..=31).contains(&day)
        || hh > 23
        || mm > 59
        || ss > 60
    {
        return None;
    }
    Some(days_from_civil(y, m, day) * 86_400 + hh * 3600 + mm * 60 + ss)
}

/// True when the request text names an `expires_at` that is not after `now`. An unreadable request is not "expired".
fn request_expired(request_text: &str, now: i64) -> bool {
    serde_json::from_str::<Value>(request_text)
        .ok()
        .and_then(|v| {
            v.get("expires_at")
                .and_then(Value::as_str)
                .and_then(parse_utc)
        })
        .map(|at| now >= at)
        .unwrap_or(false)
}

/// The handoff folder when it is a real directory (not a link someone planted in its place).
fn plain_dir(dir: &Path) -> bool {
    fs::symlink_metadata(dir)
        .map(|m| m.file_type().is_dir())
        .unwrap_or(false)
}

/// The id a window may use: its own, taken from its label (`markup-<id>`).
pub fn own_id(label: &str, asked: &str) -> Result<String, String> {
    let own = label
        .strip_prefix(WINDOW_PREFIX)
        .filter(|o| is_uuid(o))
        .ok_or_else(|| "This window has no markup request.".to_string())?;
    if !own.eq_ignore_ascii_case(asked) {
        return Err("This window can only use its own markup request.".into());
    }
    Ok(own.to_ascii_lowercase())
}

fn folder(home: &Path, id: &str) -> Result<PathBuf, String> {
    if !is_uuid(id) {
        return Err("not a handoff id".into());
    }
    Ok(handoff_root(home).join(id.to_ascii_lowercase()))
}

/// The request file's text, or a sentence for why there is none.
pub fn read_request_in(home: &Path, id: &str) -> Result<String, String> {
    let dir = folder(home, id)?;
    if !plain_dir(&dir) {
        return Err("This markup request is gone (it was answered, or it expired).".into());
    }
    let path = dir.join("request.json");
    let meta = fs::symlink_metadata(&path)
        .map_err(|_| "This markup request is gone (it was answered, or it expired).".to_string())?;
    if !meta.is_file() {
        return Err("The markup request is not a plain file.".into());
    }
    if meta.len() > MAX_REQUEST_BYTES {
        return Err("The markup request is larger than allowed.".into());
    }
    fs::read_to_string(&path).map_err(|_| {
        "The markup request could not be read. Ask for it again in your AI app.".to_string()
    })
}

/// Writes `response.json` for a handoff: only `done` (with text and PNG/JPEG blocks) or `cancelled`. An existing
/// response is left alone (the first answer is the one the engine reads).
pub fn write_response_in(
    home: &Path,
    id: &str,
    status: &str,
    content: &Value,
) -> Result<(), String> {
    write_response_at(home, id, status, content, now_secs())
}

/// `write_response_in` with the clock passed in. A `done` answer for a request past its `expires_at` is refused.
pub fn write_response_at(
    home: &Path,
    id: &str,
    status: &str,
    content: &Value,
    now: i64,
) -> Result<(), String> {
    let dir = folder(home, id)?;
    if !plain_dir(&dir) {
        return Err("This markup request is gone (it was answered, or it expired).".into());
    }
    if status == "done"
        && let Ok(req) = fs::read_to_string(dir.join("request.json"))
        && request_expired(&req, now)
    {
        return Err(EXPIRED.into());
    }
    if status != "done" && status != "cancelled" {
        return Err("status must be done or cancelled".into());
    }
    let blocks: Vec<Value> = match content {
        Value::Null => vec![],
        Value::Array(a) => a.clone(),
        _ => return Err("content must be a list of blocks".into()),
    };
    if blocks.len() > MAX_BLOCKS {
        return Err("too many content blocks".into());
    }
    let mut kept = Vec::new();
    for b in &blocks {
        match b.get("type").and_then(Value::as_str) {
            Some("text") => {
                let t = b
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or("a text block has no text")?;
                kept.push(json!({"type": "text", "text": t}));
            }
            Some("image") => {
                let mime = b.get("mimeType").and_then(Value::as_str).unwrap_or("");
                let data = b
                    .get("data")
                    .and_then(Value::as_str)
                    .ok_or("an image block has no data")?;
                if mime != "image/png" && mime != "image/jpeg" {
                    return Err("an image block must be a PNG or JPEG".into());
                }
                kept.push(json!({"type": "image", "data": data, "mimeType": mime}));
            }
            // Anything else would be refused by the engine; drop it here.
            _ => {}
        }
    }
    if status == "done" && kept.is_empty() {
        return Err("a done answer needs at least one text or image block".into());
    }
    let text = serde_json::to_string(&json!({
        "v": 1,
        "id": id.to_ascii_lowercase(),
        "status": status,
        "content": kept,
    }))
    .map_err(|_| "The answer could not be encoded.".to_string())?;
    if text.len() > MAX_RESPONSE_BYTES {
        return Err("the answer is larger than allowed".into());
    }
    let target = dir.join("response.json");
    if target.exists() {
        return Ok(());
    }
    // A name no one can guess ahead of time, created new (never through an existing file or link).
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = dir.join(format!(
        "response.json.{}-{}.tmp",
        std::process::id(),
        nanos
    ));
    restrict_dirs(&dir);
    {
        use std::io::Write;
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp).map_err(|_| SAVE_FAILED.to_string())?;
        f.write_all(text.as_bytes()).map_err(|_| {
            let _ = fs::remove_file(&tmp);
            SAVE_FAILED.to_string()
        })?;
    }
    fs::rename(&tmp, &target).map_err(|_| {
        let _ = fs::remove_file(&tmp);
        SAVE_FAILED.to_string()
    })
}

/// Owner-only access to a handoff folder and the folder above it (a no-op off Unix, where the profile's own rules apply).
#[cfg(unix)]
fn restrict_dirs(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    for d in [Some(dir), dir.parent()].into_iter().flatten() {
        let _ = fs::set_permissions(d, fs::Permissions::from_mode(0o700));
    }
}
#[cfg(not(unix))]
fn restrict_dirs(_dir: &Path) {}

fn home(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .home_dir()
        .map_err(|_| "Your home folder could not be found.".to_string())
}

/// Both commands answer for the calling window's own handoff only (its label is `markup-<id>`).
#[tauri::command]
pub fn handoff_read(
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: String,
) -> Result<String, AppError> {
    let id = own_id(window.label(), &id)?;
    Ok(read_request_in(&home(&app)?, &id)?)
}

#[tauri::command]
pub fn handoff_respond(
    app: AppHandle,
    window: tauri::WebviewWindow,
    id: String,
    status: String,
    content: Value,
) -> Result<(), AppError> {
    let id = own_id(window.label(), &id)?;
    Ok(write_response_in(&home(&app)?, &id, &status, &content)?)
}

/// Deletes the folder of an expired request (the engine has stopped waiting; nothing reads it any more).
fn remove_if_expired(home: &Path, id: &str, now: i64) -> bool {
    let Ok(dir) = folder(home, id) else {
        return false;
    };
    if !plain_dir(&dir) {
        return false;
    }
    let expired = fs::read_to_string(dir.join("request.json"))
        .map(|t| request_expired(&t, now))
        .unwrap_or(false);
    expired && fs::remove_dir_all(&dir).is_ok()
}

/// The id after `--handoff` in an argument list, when it is a UUID.
pub fn handoff_arg(argv: &[String]) -> Option<String> {
    let i = argv.iter().position(|a| a == "--handoff")?;
    let id = argv.get(i + 1)?;
    is_uuid(id).then(|| id.to_ascii_lowercase())
}

/// Opens (or focuses) the Mark up window for a handoff.
pub fn open_window(app: &AppHandle, id: &str) -> Result<(), String> {
    if !is_uuid(id) {
        return Err("not a handoff id".into());
    }
    let label = format!("{WINDOW_PREFIX}{}", id.to_ascii_lowercase());
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.unminimize();
        let _ = w.set_focus();
        return Ok(());
    }
    let w = WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::App(format!("index.html?handoff={}", id.to_ascii_lowercase()).into()),
    )
    .title("Mark up")
    .inner_size(1040.0, 780.0)
    .min_inner_size(640.0, 480.0)
    .build()
    .map_err(|_| "The Mark up window could not be opened. Try again.".to_string())?;
    let _ = w.set_focus();
    Ok(())
}

/// A launch (or a forwarded second launch) with `--handoff <id>`. Returns true when it was one.
pub fn handle_args(app: &AppHandle, argv: &[String], first_launch: bool) -> bool {
    let Some(id) = handoff_arg(argv) else {
        return false;
    };
    if first_launch {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.hide();
        }
        app.state::<Companion>()
            .main_hidden
            .store(true, Ordering::SeqCst);
    }
    if let Err(e) = open_window(app, &id) {
        eprintln!("handoff window: {e}");
    }
    true
}

/// Shows the main window again (a normal launch, or one forwarded after a handoff-only start).
pub fn show_main(app: &AppHandle) {
    app.state::<Companion>()
        .main_hidden
        .store(false, Ordering::SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn markup_windows_left(app: &AppHandle, except: &str) -> usize {
    app.webview_windows()
        .keys()
        .filter(|l| l.starts_with(WINDOW_PREFIX) && l.as_str() != except)
        .count()
}

/// Closing a Mark up window without sending is a cancel; when the app only started for a handoff, the last one closing ends it.
pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let label = window.label().to_string();
    let Some(id) = label.strip_prefix(WINDOW_PREFIX) else {
        return;
    };
    let app = window.app_handle();
    match event {
        WindowEvent::CloseRequested { .. } => {
            if let Ok(h) = home(app) {
                // An expired request's folder is deleted; otherwise this is a cancel. Both fail quietly when it is already gone.
                if !remove_if_expired(&h, id, now_secs()) {
                    let _ = write_response_in(&h, id, "cancelled", &Value::Null);
                }
            }
        }
        WindowEvent::Destroyed => {
            let killing =
                crate::engine::kill_label(&app.state::<crate::engine::EngineState>(), &label);
            let hidden = app.state::<Companion>().main_hidden.load(Ordering::SeqCst);
            if hidden && markup_windows_left(app, &label) == 0 {
                // The process is about to end: let the kill finish first.
                if let Some(k) = killing {
                    let _ = k.join();
                }
                app.exit(0);
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "11111111-2222-4333-8444-555555555555";

    fn home_with(id: &str, request: Option<&str>) -> PathBuf {
        let home = std::env::temp_dir().join(format!(
            "editmamei-handoff-test-{}-{}",
            std::process::id(),
            rand_tag()
        ));
        let dir = handoff_root(&home).join(id);
        fs::create_dir_all(&dir).unwrap();
        if let Some(r) = request {
            fs::write(dir.join("request.json"), r).unwrap();
        }
        home
    }

    fn rand_tag() -> u128 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    }

    #[test]
    fn only_uuids_are_handoff_ids() {
        assert!(is_uuid(ID));
        assert!(is_uuid("AAAAAAAA-2222-4333-8444-555555555555"));
        for bad in [
            "",
            "abc",
            "../..",
            "11111111-2222-4333-8444-55555555555",
            "11111111-2222-4333-8444-55555555555g",
            "11111111/2222/4333/8444/555555555555",
        ] {
            assert!(!is_uuid(bad), "{bad}");
        }
        assert!(folder(Path::new("/h"), "..\\..\\x").is_err());
    }

    #[test]
    fn reads_the_request_and_says_so_when_it_is_gone() {
        let home = home_with(ID, Some("{\"v\":1}"));
        assert_eq!(read_request_in(&home, ID).unwrap(), "{\"v\":1}");
        assert!(
            read_request_in(&home, "22222222-2222-4333-8444-555555555555")
                .unwrap_err()
                .contains("gone")
        );
        assert!(read_request_in(&home, "../x").is_err());
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn refuses_a_request_over_the_size_cap() {
        let home = home_with(ID, None);
        let f = fs::File::create(handoff_root(&home).join(ID).join("request.json")).unwrap();
        f.set_len(MAX_REQUEST_BYTES + 1).unwrap();
        assert!(read_request_in(&home, ID).unwrap_err().contains("larger"));
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn writes_a_done_response_once_with_only_allowed_blocks() {
        let home = home_with(ID, Some("{}"));
        let content = json!([
            {"type": "text", "text": "marks", "annotations": {"x": 1}},
            {"type": "image", "data": "AAAA", "mimeType": "image/png"},
            {"type": "resource", "resource": {"uri": "file:///c:/x"}}
        ]);
        write_response_in(&home, ID, "done", &content).unwrap();
        let path = handoff_root(&home).join(ID).join("response.json");
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["v"], 1);
        assert_eq!(v["id"], ID);
        assert_eq!(v["status"], "done");
        assert_eq!(v["content"].as_array().unwrap().len(), 2);
        assert!(v["content"][0].get("annotations").is_none());
        assert!(
            !handoff_root(&home)
                .join(ID)
                .join("response.json.tmp")
                .exists()
        );
        // The first answer stays.
        write_response_in(&home, ID, "cancelled", &Value::Null).unwrap();
        let again: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(again["status"], "done");
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn rejects_bad_answers() {
        let home = home_with(ID, Some("{}"));
        assert!(write_response_in(&home, ID, "maybe", &Value::Null).is_err());
        assert!(write_response_in(&home, ID, "done", &json!([])).is_err());
        assert!(
            write_response_in(
                &home,
                ID,
                "done",
                &json!([{"type": "image", "data": "AA", "mimeType": "image/gif"}])
            )
            .is_err()
        );
        let many: Vec<Value> = (0..9)
            .map(|_| json!({"type": "text", "text": "x"}))
            .collect();
        assert!(write_response_in(&home, ID, "done", &Value::Array(many)).is_err());
        let big = "x".repeat(MAX_RESPONSE_BYTES);
        assert!(
            write_response_in(&home, ID, "done", &json!([{"type": "text", "text": big}])).is_err()
        );
        assert!(
            write_response_in(
                &home,
                "33333333-2222-4333-8444-555555555555",
                "cancelled",
                &Value::Null
            )
            .unwrap_err()
            .contains("gone")
        );
        assert!(!handoff_root(&home).join(ID).join("response.json").exists());
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn a_cancel_needs_no_content() {
        let home = home_with(ID, Some("{}"));
        write_response_in(&home, ID, "cancelled", &Value::Null).unwrap();
        let v: Value = serde_json::from_str(
            &fs::read_to_string(handoff_root(&home).join(ID).join("response.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(v["status"], "cancelled");
        assert_eq!(v["content"], json!([]));
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn a_window_may_only_use_its_own_request() {
        let label = format!("markup-{ID}");
        assert_eq!(own_id(&label, ID).unwrap(), ID);
        assert_eq!(own_id(&label, &ID.to_ascii_uppercase()).unwrap(), ID);
        assert!(own_id(&label, "22222222-2222-4333-8444-555555555555").is_err());
        assert!(own_id("main", ID).is_err());
        assert!(own_id("markup-../x", "../x").is_err());
    }

    #[test]
    fn parses_the_engine_timestamp() {
        assert_eq!(parse_utc("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_utc("2000-03-01T00:00:00.000Z"), Some(951_868_800));
        assert_eq!(parse_utc("yesterday"), None);
        assert_eq!(parse_utc("2026-13-01T00:00:00Z"), None);
    }

    #[test]
    fn a_done_answer_after_expiry_is_refused_and_a_close_deletes_the_folder() {
        let req = r#"{"v":1,"expires_at":"2026-11-30T12:10:00.000Z"}"#;
        let at = parse_utc("2026-11-30T12:10:00Z").unwrap();
        let home = home_with(ID, Some(req));
        let content = json!([{"type": "text", "text": "marks"}]);
        let err = write_response_at(&home, ID, "done", &content, at).unwrap_err();
        assert_eq!(err, EXPIRED);
        assert!(!handoff_root(&home).join(ID).join("response.json").exists());
        write_response_at(&home, ID, "done", &content, at - 1).unwrap();
        fs::remove_file(handoff_root(&home).join(ID).join("response.json")).unwrap();
        assert!(!remove_if_expired(&home, ID, at - 1));
        assert!(handoff_root(&home).join(ID).exists());
        assert!(remove_if_expired(&home, ID, at));
        assert!(!handoff_root(&home).join(ID).exists());
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn finds_the_handoff_argument() {
        let args = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(handoff_arg(&args(&["--handoff", ID])).as_deref(), Some(ID));
        assert_eq!(handoff_arg(&args(&["--setup"])), None);
        assert_eq!(handoff_arg(&args(&["--handoff", "../x"])), None);
        assert_eq!(handoff_arg(&args(&["--handoff"])), None);
    }
}

//! The Mark up window and its file handoff with the engine.
//!
//! A tool that wants a panel (the markup panel) writes `~/.editmamei/handoff/<id>/request.json` and starts
//! this app with `--handoff <id>`. The app opens a separate window for it and, when the user sends or cancels,
//! writes `response.json` next to the request (atomically, first answer wins). Everything here is strict: the
//! id must be a UUID, every path is built from the handoff root and that id only, and sizes are capped.

use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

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

fn folder(home: &Path, id: &str) -> Result<PathBuf, String> {
    if !is_uuid(id) {
        return Err("not a handoff id".into());
    }
    Ok(handoff_root(home).join(id.to_ascii_lowercase()))
}

/// The request file's text, or a sentence for why there is none.
pub fn read_request_in(home: &Path, id: &str) -> Result<String, String> {
    let path = folder(home, id)?.join("request.json");
    let meta = fs::symlink_metadata(&path)
        .map_err(|_| "This markup request is gone (it was answered, or it expired).".to_string())?;
    if !meta.is_file() {
        return Err("The markup request is not a plain file.".into());
    }
    if meta.len() > MAX_REQUEST_BYTES {
        return Err("The markup request is larger than allowed.".into());
    }
    fs::read_to_string(&path).map_err(|e| format!("The markup request could not be read ({e})."))
}

/// Writes `response.json` for a handoff: only `done` (with text and PNG/JPEG blocks) or `cancelled`. An existing
/// response is left alone (the first answer is the one the engine reads).
pub fn write_response_in(home: &Path, id: &str, status: &str, content: &Value) -> Result<(), String> {
    let dir = folder(home, id)?;
    if !fs::metadata(&dir).map(|m| m.is_dir()).unwrap_or(false) {
        return Err("This markup request is gone (it was answered, or it expired).".into());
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
                let t = b.get("text").and_then(Value::as_str).ok_or("a text block has no text")?;
                kept.push(json!({"type": "text", "text": t}));
            }
            Some("image") => {
                let mime = b.get("mimeType").and_then(Value::as_str).unwrap_or("");
                let data = b.get("data").and_then(Value::as_str).ok_or("an image block has no data")?;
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
    .map_err(|e| e.to_string())?;
    if text.len() > MAX_RESPONSE_BYTES {
        return Err("the answer is larger than allowed".into());
    }
    let target = dir.join("response.json");
    if target.exists() {
        return Ok(());
    }
    let tmp = dir.join("response.json.tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

fn home(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().home_dir().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn handoff_read(app: AppHandle, id: String) -> Result<String, String> {
    read_request_in(&home(&app)?, &id)
}

#[tauri::command]
pub fn handoff_respond(app: AppHandle, id: String, status: String, content: Value) -> Result<(), String> {
    write_response_in(&home(&app)?, &id, &status, &content)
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
    .map_err(|e| e.to_string())?;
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
        app.state::<Companion>().main_hidden.store(true, Ordering::SeqCst);
    }
    if let Err(e) = open_window(app, &id) {
        eprintln!("handoff window: {e}");
    }
    true
}

/// Shows the main window again (a normal launch, or one forwarded after a handoff-only start).
pub fn show_main(app: &AppHandle) {
    app.state::<Companion>().main_hidden.store(false, Ordering::SeqCst);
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
                // Fails quietly when the request is already gone or answered.
                let _ = write_response_in(&h, id, "cancelled", &Value::Null);
            }
        }
        WindowEvent::Destroyed => {
            crate::engine::kill_label(&app.state::<crate::engine::EngineState>(), &label);
            let hidden = app.state::<Companion>().main_hidden.load(Ordering::SeqCst);
            if hidden && markup_windows_left(app, &label) == 0 {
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
        let home = std::env::temp_dir().join(format!("editmamei-handoff-test-{}-{}", std::process::id(), rand_tag()));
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
        for bad in ["", "abc", "../..", "11111111-2222-4333-8444-55555555555", "11111111-2222-4333-8444-55555555555g", "11111111/2222/4333/8444/555555555555"] {
            assert!(!is_uuid(bad), "{bad}");
        }
        assert!(folder(Path::new("/h"), "..\\..\\x").is_err());
    }

    #[test]
    fn reads_the_request_and_says_so_when_it_is_gone() {
        let home = home_with(ID, Some("{\"v\":1}"));
        assert_eq!(read_request_in(&home, ID).unwrap(), "{\"v\":1}");
        assert!(read_request_in(&home, "22222222-2222-4333-8444-555555555555").unwrap_err().contains("gone"));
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
        assert!(!handoff_root(&home).join(ID).join("response.json.tmp").exists());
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
        assert!(write_response_in(&home, ID, "done", &json!([{"type": "image", "data": "AA", "mimeType": "image/gif"}])).is_err());
        let many: Vec<Value> = (0..9).map(|_| json!({"type": "text", "text": "x"})).collect();
        assert!(write_response_in(&home, ID, "done", &Value::Array(many)).is_err());
        let big = "x".repeat(MAX_RESPONSE_BYTES);
        assert!(write_response_in(&home, ID, "done", &json!([{"type": "text", "text": big}])).is_err());
        assert!(write_response_in(&home, "33333333-2222-4333-8444-555555555555", "cancelled", &Value::Null).unwrap_err().contains("gone"));
        assert!(!handoff_root(&home).join(ID).join("response.json").exists());
        fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn a_cancel_needs_no_content() {
        let home = home_with(ID, Some("{}"));
        write_response_in(&home, ID, "cancelled", &Value::Null).unwrap();
        let v: Value = serde_json::from_str(&fs::read_to_string(handoff_root(&home).join(ID).join("response.json")).unwrap()).unwrap();
        assert_eq!(v["status"], "cancelled");
        assert_eq!(v["content"], json!([]));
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

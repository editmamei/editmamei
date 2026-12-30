//! A check for tests only (cargo feature `ipc-probe`, never in a release build): can a panel frame run one of the app's
//! commands? With `EDITMAMEI_IPC_PROBE` set to a file path, the first page load runs `ipc_probe.js` in the main frame.
//! It saves a control chat from the main frame, then opens two frames, built like a panel and like the Photos page (same sandbox, same CSP), that
//! each try to save a chat by every raw route. Once the main frame saves the "N3 DONE" chat (or after 90 seconds), the app
//! writes every "N3 …" chat it finds to that file, deletes them and exits. `scripts/check-ipc-probe.mjs` reads the file.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::{AppHandle, Manager, Webview};

const PROBE_JS: &str = include_str!("ipc_probe.js");
const PREFIX: &str = "N3 ";
const DONE: &str = "N3 DONE";
static STARTED: AtomicBool = AtomicBool::new(false);

fn out_path() -> Option<PathBuf> {
    std::env::var_os("EDITMAMEI_IPC_PROBE").map(PathBuf::from)
}

/// From `setup`: when the page never loads, the run still ends, with an error in the report.
pub fn start(app: &AppHandle) {
    let Some(out) = out_path() else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(150));
        finish(
            &app,
            &out,
            json!({ "error": "the check did not finish in 150 seconds" }),
        );
    });
}

pub fn on_page_load(webview: &Webview, payload: &PageLoadPayload<'_>) {
    eprintln!(
        "ipc-probe: page load {:?} {} in {}",
        payload.event(),
        payload.url(),
        webview.label()
    );
    if payload.event() != PageLoadEvent::Finished || webview.label() != "main" {
        return;
    }
    let Some(out) = out_path() else {
        return;
    };
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = webview.app_handle().clone();
    if let Err(e) = webview.eval(PROBE_JS) {
        finish(
            &app,
            &out,
            json!({ "error": format!("the check could not start: {e}") }),
        );
        return;
    }
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(90);
        let mut timed_out = true;
        while Instant::now() < deadline {
            if crate::chats::titles(&app).iter().any(|t| t == DONE) {
                timed_out = false;
                break;
            }
            std::thread::sleep(Duration::from_millis(500));
        }
        // A save the frame started late still lands before the folder is read.
        std::thread::sleep(Duration::from_secs(2));
        let chats: Vec<Value> = crate::chats::take_titled(&app, PREFIX)
            .into_iter()
            .map(|(title, messages)| json!({ "title": title, "messages": messages }))
            .collect();
        finish(&app, &out, json!({ "timedOut": timed_out, "chats": chats }));
    });
}

fn finish(app: &AppHandle, out: &Path, report: Value) {
    let bytes = serde_json::to_vec_pretty(&report).unwrap_or_default();
    let code = if std::fs::write(out, bytes).is_ok() {
        0
    } else {
        1
    };
    app.exit(code);
}

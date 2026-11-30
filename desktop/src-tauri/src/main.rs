#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cli;
mod engine;
mod updater;

use std::io::Write;
use std::time::Instant;
use tauri::{Manager, RunEvent};

pub struct AppClock(pub Instant);

/// Appends `label,ms_since_process_start` to `<app local data>/timings.log` and returns the ms.
#[tauri::command]
fn record_timing(app: tauri::AppHandle, clock: tauri::State<AppClock>, label: String) -> u128 {
    let ms = clock.0.elapsed().as_millis();
    if let Ok(dir) = app.path().app_local_data_dir() {
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("timings.log"))
        {
            let _ = writeln!(f, "{label},{ms}");
        }
    }
    ms
}

fn main() {
    let clock = AppClock(Instant::now());
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // The frontend routes argv (e.g. `--setup`) from the event below.
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            use tauri::Emitter;
            let _ = app.emit("app://second-instance", argv);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(clock)
        .manage(engine::EngineState::default())
        .manage(updater::PendingUpdate::default())
        .invoke_handler(tauri::generate_handler![
            record_timing,
            engine::engine_start,
            engine::engine_send,
            engine::engine_stop,
            cli::engine_cli,
            cli::launcher_path,
            cli::startup_args,
            cli::claude_desktop_running,
            cli::set_extension_enabled,
            updater::update_check,
            updater::update_install
        ])
        .build(tauri::generate_context!())
        .expect("error while building Editmamei Desktop");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            engine::kill(&handle.state::<engine::EngineState>());
        }
    });
}

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod cli;
mod connect;
mod engine;
mod error;
mod gate;
mod handoff;
mod mindsets;
mod updater;
mod upgrade;
mod util;

use tauri::{Manager, RunEvent};

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // `--handoff <id>` opens the Mark up window and leaves the main window alone.
            if handoff::handle_args(app, &argv, false) {
                return;
            }
            // The frontend routes argv (e.g. `--setup`) from the event below.
            handoff::show_main(app);
            use tauri::Emitter;
            let _ = app.emit("app://second-instance", argv);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(engine::EngineState::default())
        .manage(ai::AiState::default())
        .manage(connect::ConnectState::default())
        .manage(handoff::Companion::default())
        .on_window_event(handoff::on_window_event)
        .setup(|app| {
            // The main window starts hidden (tauri.conf.json): a launch for a handoff keeps it that way.
            let argv: Vec<String> = std::env::args().skip(1).collect();
            if !handoff::handle_args(app.handle(), &argv, true) {
                handoff::show_main(app.handle());
            }
            Ok(())
        })
        .manage(updater::PendingUpdate::default())
        .invoke_handler(tauri::generate_handler![
            engine::engine_start,
            engine::engine_send,
            engine::engine_stop,
            cli::status_json,
            cli::license_json,
            cli::config_list,
            cli::config_set,
            cli::repair,
            cli::activate,
            cli::deactivate,
            cli::use_desktop,
            cli::launcher_path,
            cli::startup_args,
            cli::claude_desktop_running,
            cli::set_extension_enabled,
            handoff::handoff_read,
            handoff::handoff_respond,
            ai::ollama_list,
            ai::ollama_show,
            ai::ollama_chat,
            ai::ai_cancel,
            ai::ai_set_allow_remote,
            ai::anthropic_key_set,
            ai::anthropic_key_clear,
            ai::anthropic_key_is_set,
            ai::anthropic_chat,
            connect::connect_status,
            connect::connect_link,
            connect::connect_link_cancel,
            connect::connect_unlink,
            connect::connect_http,
            connect::connect_download,
            mindsets::mindsets_open_folder,
            mindsets::mindset_teasers,
            mindsets::mindset_teaser_image,
            upgrade::open_upgrade_page,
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

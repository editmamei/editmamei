#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod account_ai;
mod ai;
mod chats;
mod cli;
mod connect;
mod documents;
mod editor_window;
mod engine;
mod error;
mod files;
mod fonts;
mod gate;
#[cfg(feature = "ipc-probe")]
mod ipc_probe;
// The probe runs raw IPC tests from inside the app; a release build must never carry it.
#[cfg(all(feature = "ipc-probe", not(debug_assertions)))]
compile_error!("ipc-probe is debug-only: it must never be built into a release");
mod keystore;
mod mindsets;
mod nix;
mod pro;
mod providers;
mod remote;
mod report;
#[cfg(unix)]
mod shim;
mod telemetry;
mod update_prefs;
mod updater;
mod upgrade;
mod util;

use tauri::{AppHandle, Manager, RunEvent, WebviewWindowBuilder, WindowEvent};

/// Shows the window, and makes it when the app was started without one.
pub(crate) fn show_main(app: &AppHandle) {
    if app.get_webview_window("main").is_some() {
        return bring_up(app);
    }
    // Windows cannot make a window from inside an event handler.
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = make_main(&app) {
            eprintln!("The window could not be opened: {e}");
        }
        bring_up(&app);
    });
}

fn bring_up(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        telemetry::window_shown(app, true);
    }
    remote::window_shown(app);
}

/// The main window, still hidden (tauri.conf.json). The app counts as in use from here on.
fn make_main(app: &AppHandle) -> tauri::Result<()> {
    WebviewWindowBuilder::from_config(app, &app.config().app.windows[0])?.build()?;
    telemetry::start(app);
    Ok(())
}

fn main() {
    #[cfg(all(target_os = "macos", feature = "remote"))]
    remote::remember_the_start();
    // A PDF or Word file read in its own process, so a damaged file cannot take the app down (documents.rs).
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some(documents::CHILD_FLAG) {
        std::process::exit(documents::child_main(&args[2..]));
    }
    let context = tauri::generate_context!();
    // The Windows uninstaller runs this binary with the flag: one event, no window, never a failure.
    if std::env::args().any(|a| a == "--report-uninstall") {
        telemetry::report_uninstall(&context.config().identifier);
        remote::on_uninstall();
        std::process::exit(0);
    }
    // Known WebKitGTK bug: with the NVIDIA driver the DMA-BUF renderer can leave the window blank. Turning it off
    // costs nothing visible. Set before any window exists, and only if the user has not chosen a value.
    #[cfg(target_os = "linux")]
    if std::path::Path::new("/proc/driver/nvidia").exists()
        && std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none()
    {
        // SAFETY: nothing else is running yet, so no other thread can read the environment.
        unsafe { std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1") };
    }
    // No usable display (no desktop session, a wrong DISPLAY): GTK would panic and abort inside Tauri, leaving a core
    // dump and a crash report. Check first, say so in one line, and leave.
    #[cfg(target_os = "linux")]
    if gtk::init().is_err() {
        eprintln!("Editmamei Desktop needs a desktop session (no display found).");
        std::process::exit(1);
    }
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if remote::started_again(app, &argv) {
                return;
            }
            // The frontend routes argv (e.g. `--setup`) from the event below.
            show_main(app);
            use tauri::Emitter;
            let _ = app.emit("app://second-instance", argv);
        }))
        .plugin(tauri_plugin_updater::Builder::new().build())
        // For the paperclip's picker (files::pick_attachments). No window is granted the plugin's own commands.
        .plugin(tauri_plugin_dialog::init())
        .manage(engine::EngineState::default())
        .manage(ai::AiState::default())
        .manage(connect::ConnectState::default())
        .manage(account_ai::AccountAi::default())
        .manage(pro::ProState::default())
        .manage(telemetry::Telemetry::of_app(&context.config().identifier))
        .manage(remote::RemoteState::default())
        .setup(|app| {
            // First: it tells a new install from an earlier one by files the rest of the app writes.
            update_prefs::start(app.handle());
            // The saved-key list, so "key saved" is shown without opening the keychain.
            if let Ok(dir) = app.path().app_config_dir() {
                keystore::init(dir.join("keys-index.json"));
            }
            if remote::starts_in_background(app.handle()) {
                remote::start_in_background(app.handle());
                updater::check_unseen(app.handle());
            } else {
                make_main(app.handle())?;
                bring_up(app.handle());
            }
            remote::resume(app.handle());
            #[cfg(feature = "ipc-probe")]
            ipc_probe::start(app.handle());
            // macOS and Linux: rewrite the AI apps' shim, and move entries an earlier version pointed at the launcher.
            #[cfg(unix)]
            tauri::async_runtime::spawn(cli::shim_on_start(app.handle().clone()));
            Ok(())
        })
        .manage(updater::PendingUpdate::default());
    // Test builds only: the panel-isolation check (ipc_probe.rs).
    #[cfg(feature = "ipc-probe")]
    let builder = builder.on_page_load(ipc_probe::on_page_load);
    let app = builder
        .invoke_handler(tauri::generate_handler![
            engine::engine_start,
            engine::engine_send,
            engine::engine_stop,
            cli::status_json,
            cli::license_json,
            cli::config_list,
            cli::config_set,
            cli::settings_unreadable,
            cli::reset_settings,
            cli::repair,
            pro::activate,
            pro::deactivate,
            pro::pro_turn_on,
            pro::pro_from_account,
            cli::use_desktop,
            cli::stop_using_desktop,
            cli::launcher_path,
            cli::app_location_note,
            cli::startup_args,
            cli::claude_desktop_running,
            cli::set_extension_enabled,
            cli::report_json,
            report::report_meta,
            report::report_model,
            report::report_send,
            report::report_save,
            ai::ollama_list,
            ai::ollama_show,
            ai::ollama_chat,
            ai::ai_cancel,
            ai::ai_set_allow_remote,
            ai::anthropic_key_set,
            ai::anthropic_key_clear,
            ai::anthropic_key_is_set,
            ai::anthropic_chat,
            ai::anthropic_models,
            providers::providers_list,
            providers::provider_save,
            providers::provider_remove,
            providers::provider_key_set,
            providers::provider_key_clear,
            providers::provider_key_is_set,
            keystore::keys_in_file,
            providers::provider_models,
            providers::provider_balance,
            providers::openai_chat,
            connect::connect_status,
            connect::connect_link,
            connect::connect_link_cancel,
            pro::connect_unlink,
            connect::connect_http,
            connect::connect_download,
            account_ai::account_credits,
            account_ai::account_models,
            account_ai::account_chat,
            mindsets::mindsets_open_folder,
            mindsets::mindset_teasers,
            mindsets::mindset_teaser_image,
            upgrade::open_upgrade_page,
            upgrade::open_privacy_page,
            upgrade::open_ai_privacy_page,
            upgrade::open_website,
            upgrade::open_account_page,
            upgrade::open_gimp_download,
            upgrade::open_web_chat,
            files::open_chat_path,
            files::real_path,
            files::chat_work_dir,
            files::path_entry,
            files::check_folder,
            files::read_attachment,
            files::pick_attachments,
            documents::read_document,
            telemetry::telemetry_launch,
            telemetry::telemetry_bump,
            telemetry::telemetry_screen,
            chats::chats_list,
            chats::chat_load,
            chats::chat_save,
            chats::chat_delete,
            chats::chats_delete_all,
            update_prefs::update_settings,
            update_prefs::update_settings_set,
            updater::update_check,
            updater::update_check_at_launch,
            updater::update_install,
            remote::remote_status,
            remote::remote_add_folder,
            remote::remote_remove_folder,
            remote::remote_choose_output,
            remote::remote_set_allow,
            remote::remote_set_editor,
            remote::remote_set_at_login,
            remote::remote_clear_activity,
            remote::remote_turn_on,
            remote::remote_turn_off,
            remote::remote_cancel,
            remote::remote_forget,
            remote::remote_folder_on,
            remote::remote_folder_sign_in,
            remote::remote_folder_sign_in_cancel,
            remote::remote_folder_off,
            remote::remote_folder_choose,
            remote::remote_folder_merge,
            remote::remote_folder_answer,
            remote::remote_folder_again,
            remote::remote_folder_open,
            remote::remote_folder_at_login,
            remote::remote_included,
            editor_window::open_in_window,
            remote::remote_stored_pick,
            remote::library::library_page,
            remote::library::library_ask,
            remote::library::library_bytes,
            remote::library::library_set_small,
            remote::library::library_era,
            remote::library::library_add,
            remote::library::library_save,
            remote::library::library_file
        ])
        .build(context)
        .expect("error while building Editmamei Desktop");

    app.run(|handle, event| match event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } if label == "main" => remote::on_close(handle, &api),
        // The Dock icon.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(handle),
        RunEvent::Exit => {
            engine::kill(&handle.state::<engine::EngineState>());
            remote::on_exit(handle);
            telemetry::on_exit(handle);
        }
        _ => {}
    });
}

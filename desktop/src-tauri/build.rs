// The app's own commands are listed here so each window's capability grants only the ones it needs
// (permission `allow-<command with dashes>`); a command missing from a window's capability is refused.
const APP_COMMANDS: &[&str] = &[
    "engine_start",
    "engine_send",
    "engine_stop",
    "status_json",
    "license_json",
    "config_list",
    "config_set",
    "repair",
    "activate",
    "deactivate",
    "use_desktop",
    "stop_using_desktop",
    "launcher_path",
    "startup_args",
    "claude_desktop_running",
    "set_extension_enabled",
    "ollama_list",
    "ollama_show",
    "ollama_chat",
    "ai_cancel",
    "ai_set_allow_remote",
    "anthropic_key_set",
    "anthropic_key_clear",
    "anthropic_key_is_set",
    "anthropic_chat",
    "providers_list",
    "provider_save",
    "provider_remove",
    "provider_key_set",
    "provider_key_clear",
    "provider_key_is_set",
    "provider_models",
    "provider_balance",
    "openai_chat",
    "connect_status",
    "connect_link",
    "connect_link_cancel",
    "connect_unlink",
    "connect_http",
    "connect_download",
    "mindsets_open_folder",
    "mindset_teasers",
    "mindset_teaser_image",
    "open_upgrade_page",
    "open_privacy_page",
    "open_ai_privacy_page",
    "telemetry_launch",
    "telemetry_bump",
    "telemetry_screen",
    "update_check",
    "update_install",
];

fn main() {
    // The teaser catalog is made at build time and kept out of the source tree; the bundle needs the folder even when it is empty.
    let _ = std::fs::create_dir_all("resources/teasers");
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)),
    )
    .expect("failed to run tauri-build");
}

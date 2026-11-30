// The app's own commands are listed here so each window's capability grants only the ones it needs
// (permission `allow-<command with dashes>`); a command missing from a window's capability is refused.
const APP_COMMANDS: &[&str] = &[
    "record_timing",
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
    "launcher_path",
    "startup_args",
    "claude_desktop_running",
    "set_extension_enabled",
    "handoff_read",
    "handoff_respond",
    "ollama_list",
    "ollama_show",
    "ollama_chat",
    "ai_cancel",
    "ai_set_allow_remote",
    "anthropic_key_set",
    "anthropic_key_clear",
    "anthropic_key_is_set",
    "anthropic_chat",
    "connect_status",
    "connect_link",
    "connect_link_cancel",
    "connect_unlink",
    "connect_http",
    "connect_download",
    "mindset_export_file",
    "mindset_import_file",
    "update_check",
    "update_install",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)),
    )
    .expect("failed to run tauri-build");
}

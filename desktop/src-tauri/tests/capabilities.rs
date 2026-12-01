//! Pins the per-window capability manifests: a Mark up window gets its engine pipe and its own handoff
//! files, and nothing that touches the model providers, the settings, the license or the AI apps' configs.

use serde_json::Value;
use std::collections::HashSet;
use std::path::PathBuf;

fn load(name: &str) -> Value {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("capabilities")
        .join(name);
    serde_json::from_str(&std::fs::read_to_string(&p).unwrap()).unwrap()
}

fn permissions(v: &Value) -> HashSet<String> {
    v["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p.as_str().unwrap().to_string())
        .collect()
}

#[test]
fn markup_windows_cannot_reach_the_main_windows_commands() {
    let markup = load("markup.json");
    assert_eq!(markup["windows"], serde_json::json!(["markup-*"]));
    let granted = permissions(&markup);
    let expected: HashSet<&str> = [
        "core:default",
        "core:window:allow-close",
        "allow-engine-start",
        "allow-engine-send",
        "allow-engine-stop",
        "allow-handoff-read",
        "allow-handoff-respond",
    ]
    .into_iter()
    .collect();
    let got: HashSet<&str> = granted.iter().map(String::as_str).collect();
    assert_eq!(got, expected, "the Mark up window's permissions changed");
    for forbidden in [
        "allow-anthropic-key-set",
        "allow-anthropic-key-clear",
        "allow-anthropic-key-is-set",
        "allow-anthropic-chat",
        "allow-ollama-list",
        "allow-ollama-show",
        "allow-ollama-chat",
        "allow-ai-cancel",
        "allow-ai-set-allow-remote",
        "allow-config-set",
        "allow-config-list",
        "allow-use-desktop",
        "allow-activate",
        "allow-deactivate",
        "allow-repair",
        "allow-set-extension-enabled",
        "allow-update-install",
        "allow-connect-status",
        "allow-connect-link",
        "allow-connect-link-cancel",
        "allow-connect-unlink",
        "allow-connect-http",
        "allow-connect-download",
        "allow-mindsets-open-folder",
        "allow-mindset-teasers",
        "allow-mindset-teaser-image",
        "allow-open-upgrade-page",
    ] {
        assert!(
            !granted.contains(forbidden),
            "markup window must not have {forbidden}"
        );
    }
}

#[test]
fn the_main_window_has_no_handoff_commands() {
    let main = load("default.json");
    assert_eq!(main["windows"], serde_json::json!(["main"]));
    let granted = permissions(&main);
    assert!(!granted.contains("allow-handoff-read") && !granted.contains("allow-handoff-respond"));
    assert!(granted.contains("allow-ai-set-allow-remote"));
}

/// Dialogs, the browser opener, files and raw network access are used from Rust only: no window is granted
/// a plugin permission for them (the app's own commands are the whole surface).
#[test]
fn no_window_is_granted_dialog_opener_file_or_network_plugins() {
    for name in ["default.json", "markup.json"] {
        for p in permissions(&load(name)) {
            for prefix in [
                "dialog:", "opener:", "fs:", "shell:", "http:", "process:", "os:",
            ] {
                assert!(!p.starts_with(prefix), "{name} grants {p}");
            }
        }
    }
}

#[test]
fn the_main_window_has_the_connect_and_mindsets_folder_commands_and_nothing_generic() {
    let granted = permissions(&load("default.json"));
    for p in [
        "allow-connect-status",
        "allow-connect-link",
        "allow-connect-link-cancel",
        "allow-connect-unlink",
        "allow-connect-http",
        "allow-connect-download",
        "allow-mindsets-open-folder",
        "allow-mindset-teasers",
        "allow-mindset-teaser-image",
        "allow-open-upgrade-page",
    ] {
        assert!(granted.contains(p), "main window lacks {p}");
    }
}

/// The command names in `build.rs`'s APP_COMMANDS list.
fn app_commands() -> HashSet<String> {
    let src = std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("build.rs"))
        .unwrap();
    let list = src
        .split("APP_COMMANDS: &[&str] = &[")
        .nth(1)
        .and_then(|rest| rest.split("];").next())
        .expect("APP_COMMANDS in build.rs");
    list.split('"')
        .skip(1)
        .step_by(2)
        .map(str::to_string)
        .collect()
}

/// Every `allow-*` in a capability names a real app command, so a rename or removal cannot leave a stale grant.
#[test]
fn every_granted_app_permission_is_an_app_command() {
    let commands = app_commands();
    assert!(commands.len() > 20);
    for name in ["default.json", "markup.json"] {
        for p in permissions(&load(name)) {
            if let Some(rest) = p.strip_prefix("allow-") {
                if p.starts_with("core:") {
                    continue;
                }
                let command = rest.replace('-', "_");
                assert!(
                    commands.contains(&command),
                    "{name} grants {p}, which is not in APP_COMMANDS"
                );
            }
        }
    }
}

/// A command no window is granted would be refused at runtime, so each one is granted to at least one window.
#[test]
fn every_app_command_is_granted_to_some_window() {
    let mut granted: HashSet<String> = HashSet::new();
    for name in ["default.json", "markup.json"] {
        granted.extend(permissions(&load(name)));
    }
    for c in app_commands() {
        let perm = format!("allow-{}", c.replace('_', "-"));
        assert!(granted.contains(&perm), "no window is granted {c}");
    }
}

//! Pins the capability manifest: the main window gets the app's own commands and no plugin permission for
//! dialogs, the opener, files or the network.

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
fn the_main_window_is_the_only_window_with_a_capability() {
    let main = load("default.json");
    assert_eq!(main["windows"], serde_json::json!(["main"]));
    assert!(permissions(&main).contains("allow-ai-set-allow-remote"));
}

/// Dialogs, the browser opener, files and raw network access are used from Rust only: no window is granted
/// a plugin permission for them (the app's own commands are the whole surface).
#[test]
fn no_window_is_granted_dialog_opener_file_or_network_plugins() {
    for name in ["default.json"] {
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
        "allow-pro-turn-on",
        "allow-pro-from-account",
        "allow-account-credits",
        "allow-account-chat",
        "allow-mindsets-open-folder",
        "allow-mindset-teasers",
        "allow-mindset-teaser-image",
        "allow-open-upgrade-page",
        "allow-open-ai-privacy-page",
        "allow-open-website",
        "allow-open-account-page",
        "allow-open-chat-path",
        "allow-read-attachment",
        "allow-pick-attachments",
        "allow-read-document",
    ] {
        assert!(granted.contains(p), "main window lacks {p}");
    }
}

#[test]
fn the_main_window_has_the_update_commands() {
    let granted = permissions(&load("default.json"));
    for p in [
        "allow-update-settings",
        "allow-update-settings-set",
        "allow-update-check",
        "allow-update-check-at-launch",
        "allow-update-install",
    ] {
        assert!(granted.contains(p), "main window lacks {p}");
    }
}

#[test]
fn the_main_window_has_the_provider_commands() {
    let granted = permissions(&load("default.json"));
    for p in [
        "allow-providers-list",
        "allow-provider-save",
        "allow-provider-remove",
        "allow-provider-key-set",
        "allow-provider-key-clear",
        "allow-provider-key-is-set",
        "allow-provider-models",
        "allow-provider-balance",
        "allow-openai-chat",
    ] {
        assert!(granted.contains(p), "main window lacks {p}");
    }
}

#[test]
fn the_main_window_has_the_saved_chat_commands() {
    let granted = permissions(&load("default.json"));
    for p in [
        "allow-chats-list",
        "allow-chat-load",
        "allow-chat-save",
        "allow-chat-delete",
        "allow-chats-delete-all",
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
    for name in ["default.json"] {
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
    let granted = permissions(&load("default.json"));
    for c in app_commands() {
        let perm = format!("allow-{}", c.replace('_', "-"));
        assert!(granted.contains(&perm), "no window is granted {c}");
    }
}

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
    let allowed: HashSet<&str> = [
        "core:default",
        "core:window:allow-close",
        "allow-record-timing",
        "allow-engine-start",
        "allow-engine-send",
        "allow-engine-stop",
        "allow-handoff-read",
        "allow-handoff-respond",
    ]
    .into_iter()
    .collect();
    for p in &granted {
        assert!(
            allowed.contains(p.as_str()),
            "markup window has an unexpected permission: {p}"
        );
    }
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

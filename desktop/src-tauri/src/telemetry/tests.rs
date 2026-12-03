use super::*;
use std::sync::Mutex as StdMutex;

const ID: &str = "0123456789abcdef0123456789abcdef";
const T0: u64 = 1_700_000_000; // 2023-11-14 22:13:20 UTC

fn home(name: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("editmamei-telemetry-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join(".editmamei")).unwrap();
    dir
}

fn settings(home: &Path, body: &str) {
    std::fs::write(home.join(".editmamei").join("settings.json"), body).unwrap();
}

fn settings_on(home: &Path) {
    settings(
        home,
        &format!(r#"{{"telemetry":{{"usage":true,"diagnostics":false,"install_id":"{ID}"}}}}"#),
    );
}

fn on(name: &str) -> (Telemetry, PathBuf) {
    let h = home(name);
    settings_on(&h);
    let t = Telemetry::with_enabled(true);
    t.init(h.clone(), T0);
    (t, h)
}

fn pending(t: &Telemetry) -> Vec<Value> {
    t.inner.lock().unwrap().state.pending.clone()
}

fn info() -> LaunchInfo {
    LaunchInfo {
        engine: "ready".into(),
        engine_ms: Some(3_000),
        photoshop: true,
        gimp: false,
        models: vec![
            ModelInfo {
                kind: "anthropic".into(),
                model: "claude-sonnet-5-5".into(),
            },
            ModelInfo {
                kind: "ollama".into(),
                model: "qwen3-vl:4b-instruct".into(),
            },
            ModelInfo {
                kind: "ollama".into(),
                model: "my-secret-model".into(),
            },
        ],
        chat: Some(ModelInfo {
            kind: "ollama".into(),
            model: "qwen3-vl:4b-instruct".into(),
        }),
        apps: vec!["claude_desktop".into(), "evil".into()],
        license: false,
        approvals: "risky".into(),
    }
}

// --- the model-name rule --------------------------------------------------------------------

#[test]
fn hosted_ids_pass_on_shape_alone_and_are_not_lowercased() {
    for (kind, name) in [
        ("anthropic", "claude-sonnet-5-5"),
        ("openai", "gpt-5.1-mini"),
        ("gemini", "gemini-2.5-pro"),
        ("openrouter", "meta-llama/llama-3.3-70b-instruct:free"),
    ] {
        assert_eq!(model_key(kind, name), name);
    }
    for (kind, name) in [
        ("anthropic", "Claude-Sonnet"),
        ("openai", "my fine tune"),
        ("openrouter", "-leading"),
        ("gemini", ""),
        ("openai", "C:\\models\\x"),
        ("openai", "/etc/passwd"),
    ] {
        assert_eq!(model_key(kind, name), "custom", "{name}");
    }
    assert_eq!(model_key("openai", &"a".repeat(80)), "a".repeat(80));
    assert_eq!(model_key("openai", &"a".repeat(81)), "custom");
}

#[test]
fn public_local_models_are_named_and_the_rest_is_custom() {
    for name in [
        "llama3",
        "llama3.2:3b",
        "llama3.2:latest",
        "qwen3-vl:4b-instruct",
        "qwen3:30b-a3b",
        "gemma3:270m",
        "mixtral:8x7b",
        "deepseek-r1:8b",
        "gpt-oss:20b",
        "command-r:latest",
        "mistral-nemo:12b",
        "codellama:7b-code",
        "llama3.1:8b-instruct-q4_k_m",
        "qwen2.5-coder:0.5b",
        "qwen3-coder:30b-a3b-instruct-2507-fp16",
        "tinyllama",
        "phi4:14b",
    ] {
        assert_eq!(model_key("ollama", name), name, "{name}");
        assert_eq!(model_key("other", name), name, "{name}");
    }
}

#[test]
fn self_named_models_never_leave_the_machine() {
    for name in [
        "llama-acme-internal",
        "my-model",
        "hf.co/user/x",
        "hf.co/unsloth/llama-3-gguf:q4_k_m",
        "Llama3",
        "LLAMA3:8B",
        "llama3:acme",
        "llama3:8b-acme",
        "llama3:8b:extra",
        "llama3::8b",
        "llama3:",
        "llama3-",
        "llama3--instruct",
        "qwen3-vl-acme:4b",
        "phishing-model",
        "llamafoo",
        "acme/llama3",
        "llama3 8b",
        "llama3:8",
        "llama3:b",
        "llama3:4b-it-",
        "",
        "/etc/passwd",
        "c:\\models\\llama3",
        "llama3:1.2.3b",
    ] {
        assert_eq!(model_key("ollama", name), "custom", "{name:?}");
        assert_eq!(model_key("other", name), "custom", "{name:?}");
    }
    assert_eq!(
        model_key("ollama", &format!("llama3:8b-instruct-{}", "x".repeat(80))),
        "custom"
    );
}

#[test]
fn quantization_case_is_normalized_so_the_server_pattern_holds() {
    assert_eq!(
        model_key("ollama", "llama3.1:8b-instruct-q4_K_M"),
        "llama3.1:8b-instruct-q4_k_m"
    );
    // Only the quantization token may be uppercase.
    assert_eq!(model_key("ollama", "llama3.1:8B-instruct"), "custom");
    assert_eq!(model_key("ollama", "llama3.1:8b-INSTRUCT"), "custom");
}

#[test]
fn every_key_matches_the_servers_pattern() {
    for kind in KINDS {
        for name in [
            "claude-sonnet-5-5",
            "llama3:8b-q4_K_M",
            "Bad Name",
            "qwen3-vl:4b-instruct",
            "x/y",
        ] {
            let key = model_key(kind, name);
            assert!(catalog_shape(&key), "{kind} {name} -> {key}");
        }
    }
}

#[test]
fn an_unknown_kind_is_other() {
    assert_eq!(kind_of("bedrock"), "other");
    assert_eq!(kind_of("ollama"), "ollama");
    assert_eq!(kind_of(""), "other");
}

// --- small pieces ---------------------------------------------------------------------------

#[test]
fn days_are_utc_dates_and_round_trip() {
    assert_eq!(day_bucket(T0), "2023-11-14");
    assert_eq!(day_bucket(0), "1970-01-01");
    assert_eq!(day_bucket(951_782_400), "2000-02-29");
    for secs in [0, 86_399, 86_400, T0, 1_782_000_000] {
        let day = day_bucket(secs);
        let start = day_start(&day).unwrap();
        assert!(start <= secs && secs < start + 86_400, "{day}");
        assert_eq!(day_bucket(start), day);
    }
    assert_eq!(day_start("nonsense"), None);
}

#[test]
fn engine_time_buckets_match_the_server_list() {
    assert_eq!(engine_time(0), "lt2s");
    assert_eq!(engine_time(1_999), "lt2s");
    assert_eq!(engine_time(2_000), "lt5s");
    assert_eq!(engine_time(14_999), "lt15s");
    assert_eq!(engine_time(59_999), "lt60s");
    assert_eq!(engine_time(60_000), "gte60s");
}

#[test]
fn endpoint_is_the_default_unless_overridden_safely() {
    assert_eq!(resolve_endpoint(None).as_deref(), Some(DEFAULT_ENDPOINT));
    assert_eq!(
        resolve_endpoint(Some("  ".into())).as_deref(),
        Some(DEFAULT_ENDPOINT)
    );
    assert_eq!(
        resolve_endpoint(Some("https://example.com/v1/telemetry".into())).as_deref(),
        Some("https://example.com/v1/telemetry")
    );
    assert!(resolve_endpoint(Some("http://127.0.0.1:8787/v1/telemetry".into())).is_some());
    assert!(resolve_endpoint(Some("http://localhost:8787/x".into())).is_some());
    for bad in [
        "http://example.com/x",
        "ftp://127.0.0.1/x",
        "not a url",
        "file:///x",
    ] {
        assert_eq!(resolve_endpoint(Some(bad.into())), None, "{bad}");
    }
}

#[test]
fn the_uninstall_event_is_exactly_the_listed_fields() {
    let v: Value = serde_json::from_str(&uninstall_body(ID, T0)).unwrap();
    let e = &v["events"][0];
    let mut keys: Vec<&str> = e.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "app_version",
            "install_id",
            "platform",
            "ts_bucket",
            "type",
            "v"
        ]
    );
    assert_eq!(e["type"], "app_uninstall");
    assert_eq!(e["install_id"], ID);
    assert_eq!(e["ts_bucket"], "2023-11-14");
}

// --- the setting ----------------------------------------------------------------------------

#[test]
fn the_gate_needs_usage_on_and_a_valid_id() {
    let h = home("gate");
    assert_eq!(read_gate(&h.join("missing")), Gate::NoId);
    settings_on(&h);
    assert_eq!(read_gate(&h), Gate::Id(ID.into()));

    settings(
        &h,
        &format!(r#"{{"telemetry":{{"usage":false,"install_id":"{ID}"}}}}"#),
    );
    assert_eq!(read_gate(&h), Gate::Off);
    settings(&h, &format!(r#"{{"telemetry":{{"install_id":"{ID}"}}}}"#));
    assert_eq!(read_gate(&h), Gate::Off);
    settings(
        &h,
        &format!(r#"{{"telemetry":{{"usage":"true","install_id":"{ID}"}}}}"#),
    );
    assert_eq!(read_gate(&h), Gate::Off);
    settings(&h, "{ not json");
    assert_eq!(read_gate(&h), Gate::Off);
    settings(&h, r#"{"telemetry":{"usage":true}}"#);
    assert_eq!(read_gate(&h), Gate::NoId);
    settings(
        &h,
        r#"{"telemetry":{"usage":true,"install_id":"ABCDEF0123456789abcdef0123456789"}}"#,
    );
    assert_eq!(read_gate(&h), Gate::NoId);
    settings(&h, r#"{"telemetry":{"usage":true,"install_id":"abc"}}"#);
    assert_eq!(read_gate(&h), Gate::NoId);
}

#[test]
fn a_utf8_bom_is_stripped() {
    let h = home("bom");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(
        format!(r#"{{"telemetry":{{"usage":true,"install_id":"{ID}"}}}}"#).as_bytes(),
    );
    std::fs::write(h.join(".editmamei").join("settings.json"), bytes).unwrap();
    assert_eq!(read_gate(&h), Gate::Id(ID.into()));
}

#[test]
fn debug_builds_and_tests_are_inert_by_default() {
    assert!(!Telemetry::default().enabled);
    let h = home("inert");
    settings_on(&h);
    let t = Telemetry::default();
    t.init(h.clone(), T0);
    t.bump(T0, "chat_runs", None, None, 1);
    t.close(T0 + 5);
    assert!(pending(&t).is_empty());
    assert!(!h.join(".editmamei").join(STATE_FILE).exists());
}

// --- recording ------------------------------------------------------------------------------

#[test]
fn counters_and_screens_end_up_in_one_session_event() {
    let (t, _h) = on("session");
    t.bump(T0 + 1, "chat_runs", None, None, 1);
    t.bump(T0 + 2, "chat_runs", None, None, 1);
    t.bump(T0 + 3, "chat_steps", None, None, 7);
    t.bump(T0 + 4, "end_done", None, None, 1);
    t.screen(T0 + 5, "chat");
    t.screen(T0 + 6, "settings");
    t.screen(T0 + 7, "admin"); // not in the list
    t.bump(T0 + 8, "not_a_counter", None, None, 5);
    t.bump(T0 + 9, "open_s", None, None, 5); // derived, never reported
    t.close(T0 + 600);
    let p = pending(&t);
    assert_eq!(p.len(), 1);
    let e = &p[0];
    assert_eq!(e["type"], "app_session");
    assert_eq!(e["ts_bucket"], "2023-11-14");
    assert_eq!(e["open_s"], 600);
    assert_eq!(e["chat_runs"], 2);
    assert_eq!(e["chat_steps"], 7);
    assert_eq!(e["end_done"], 1);
    assert_eq!(e["screen_chat"], 1);
    assert_eq!(e["screen_settings"], 1);
    assert_eq!(e["screen_home"], 0);
    let keys = e.as_object().unwrap().len();
    assert_eq!(keys, 6 + COUNTERS.len());
    assert!(e.get("install_id").is_none());
}

#[test]
fn counters_are_capped_at_the_servers_ceiling() {
    let (t, _h) = on("cap");
    t.bump(T0, "chat_steps", None, None, 99_999);
    t.bump(T0, "chat_steps", None, None, 99_999);
    t.close(T0 + 1);
    assert_eq!(pending(&t)[0]["chat_steps"], 100_000);
}

#[test]
fn model_and_error_counts_become_app_count_events_without_an_id() {
    let (t, _h) = on("counts");
    t.bump(T0, "model_runs", Some("ollama"), Some("my-secret-model"), 1);
    t.bump(
        T0,
        "model_runs",
        Some("ollama"),
        Some("qwen3-vl:4b-instruct"),
        2,
    );
    t.bump(
        T0,
        "model_runs",
        Some("ollama"),
        Some("qwen3-vl:4b-instruct"),
        1,
    );
    t.bump(
        T0,
        "model_steps",
        Some("bedrock"),
        Some("claude-sonnet-5-5"),
        4,
    );
    t.bump(T0, "provider_error", Some("openai"), Some("rate_limit"), 1);
    t.bump(
        T0,
        "provider_error",
        Some("openai"),
        Some("the key sk-abc is bad"),
        1,
    );
    t.bump(T0, "prompt_text", Some("ollama"), Some("hello"), 1);
    t.close(T0 + 1);
    let counts: Vec<Value> = pending(&t)
        .into_iter()
        .filter(|e| e["type"] == "app_count")
        .collect();
    let find = |dim: &str, kind: &str, key: &str| {
        counts
            .iter()
            .find(|e| e["dim"] == dim && e["kind"] == kind && e["key"] == key)
            .map(|e| e["count"].as_u64().unwrap())
    };
    assert_eq!(find("model_runs", "ollama", "custom"), Some(1));
    assert_eq!(
        find("model_runs", "ollama", "qwen3-vl:4b-instruct"),
        Some(3)
    );
    // An unknown kind is `other`, which uses the local-model rule: a hosted id is not a public family.
    assert_eq!(find("model_steps", "other", "custom"), Some(4));
    assert_eq!(find("provider_error", "openai", "rate_limit"), Some(1));
    assert_eq!(find("provider_error", "openai", "other"), Some(1));
    assert_eq!(counts.len(), 5);
    for e in &counts {
        assert!(e.get("install_id").is_none());
        assert!(MODEL_DIMS.contains(&e["dim"].as_str().unwrap()) || e["dim"] == "provider_error");
    }
    let session = pending(&t)
        .into_iter()
        .find(|e| e["type"] == "app_session")
        .unwrap();
    assert_eq!(session["provider_errors"], 2);
    let text = serde_json::to_string(&pending(&t)).unwrap();
    assert!(
        !text.contains("my-secret-model") && !text.contains("sk-abc") && !text.contains("hello")
    );
}

#[test]
fn a_count_over_the_event_ceiling_is_split() {
    let (t, _h) = on("split");
    for _ in 0..3 {
        t.bump(T0, "model_runs", Some("ollama"), Some("llama3"), 1_000);
    }
    t.close(T0 + 1);
    let mut total = 0;
    for e in pending(&t).iter().filter(|e| e["type"] == "app_count") {
        let n = e["count"].as_u64().unwrap();
        assert!((1..=1_000).contains(&n));
        total += n;
    }
    assert_eq!(total, 3_000);
}

#[test]
fn a_session_that_crosses_midnight_is_closed_and_a_new_one_starts() {
    let (t, _h) = on("midnight");
    t.bump(T0 + 10, "chat_runs", None, None, 1);
    let next_day = day_start("2023-11-15").unwrap();
    t.bump(next_day + 60, "chat_runs", None, None, 2);
    {
        let p = pending(&t);
        assert_eq!(p.len(), 1);
        assert_eq!(p[0]["ts_bucket"], "2023-11-14");
        assert_eq!(p[0]["chat_runs"], 1);
        assert_eq!(p[0]["open_s"], next_day - T0);
    }
    t.close(next_day + 600);
    let p = pending(&t);
    assert_eq!(p.len(), 2);
    assert_eq!(p[1]["ts_bucket"], "2023-11-15");
    assert_eq!(p[1]["chat_runs"], 2);
    assert_eq!(p[1]["open_s"], 540);
}

#[test]
fn the_queue_is_bounded_and_drops_the_oldest() {
    let mut st = Saved::default();
    for i in 0..(MAX_PENDING + 10) {
        st.push_event(json!({ "n": i }));
    }
    assert_eq!(st.pending.len(), MAX_PENDING);
    assert_eq!(st.pending[0]["n"], 10);
}

// --- off, and surviving a force-quit --------------------------------------------------------

#[test]
fn turning_usage_off_clears_the_queue_and_the_state() {
    let (t, h) = on("off");
    t.bump(T0, "chat_runs", None, None, 1);
    t.write_if_dirty(T0 + 5);
    assert!(h.join(".editmamei").join(STATE_FILE).exists());
    settings(
        &h,
        &format!(r#"{{"telemetry":{{"usage":false,"install_id":"{ID}"}}}}"#),
    );
    t.bump(T0 + 6, "chat_runs", None, None, 1);
    assert!(!h.join(".editmamei").join(STATE_FILE).exists());
    t.close(T0 + 10);
    assert!(pending(&t).is_empty());
    assert!(!h.join(".editmamei").join(STATE_FILE).exists());
    // Nothing is picked up again until the person turns it back on, and then only new activity.
    settings_on(&h);
    t.bump(T0 + 20, "chat_runs", None, None, 1);
    t.close(T0 + 30);
    assert_eq!(pending(&t).len(), 1);
}

#[test]
fn usage_off_at_launch_records_nothing_and_leaves_no_file() {
    let h = home("offlaunch");
    settings(
        &h,
        &format!(r#"{{"telemetry":{{"usage":false,"install_id":"{ID}"}}}}"#),
    );
    std::fs::write(
        h.join(".editmamei").join(STATE_FILE),
        r#"{"pending":[{"type":"app_count"}]}"#,
    )
    .unwrap();
    let t = Telemetry::with_enabled(true);
    t.init(h.clone(), T0);
    t.launch(T0, &info());
    assert!(pending(&t).is_empty());
    assert!(!h.join(".editmamei").join(STATE_FILE).exists());
}

#[test]
fn a_force_quit_session_is_sent_at_the_next_launch() {
    let (t, h) = on("crash");
    t.bump(T0 + 5, "chat_runs", None, None, 3);
    t.bump(T0 + 90, "end_error", None, None, 1);
    t.write_if_dirty(T0 + 120);
    drop(t); // no close: the process was killed

    let t2 = Telemetry::with_enabled(true);
    t2.init(h.clone(), T0 + 3_600);
    let p = pending(&t2);
    assert_eq!(p.len(), 1);
    assert_eq!(p[0]["type"], "app_session");
    assert_eq!(p[0]["chat_runs"], 3);
    assert_eq!(p[0]["end_error"], 1);
    // It ended when the state was last written, not when the next launch happened.
    assert_eq!(p[0]["open_s"], 120);
}

#[test]
fn a_state_file_that_is_damaged_is_an_empty_state() {
    let h = home("damaged");
    settings_on(&h);
    std::fs::write(h.join(".editmamei").join(STATE_FILE), "{ truncated").unwrap();
    let t = Telemetry::with_enabled(true);
    t.init(h, T0);
    assert!(pending(&t).is_empty());
}

#[test]
fn state_round_trips_through_its_file_without_adding_fields() {
    let (t, h) = on("roundtrip");
    t.bump(T0 + 1, "model_runs", Some("ollama"), Some("llama3"), 2);
    t.bump(T0 + 2, "screen_chat_not_real", None, None, 1);
    t.write_if_dirty(T0 + 3);
    let text = std::fs::read_to_string(h.join(".editmamei").join(STATE_FILE)).unwrap();
    let back = Saved::from_text(&text);
    assert_eq!(back, t.inner.lock().unwrap().state);
    assert!(
        !h.join(".editmamei")
            .join(format!("{STATE_FILE}.tmp"))
            .exists()
    );
}

// --- the launch snapshot --------------------------------------------------------------------

#[test]
fn the_launch_event_holds_only_listed_fields_and_values() {
    let (t, _h) = on("launch");
    t.launch(T0 + 1, &info());
    let p = pending(&t);
    let e = &p[0];
    assert_eq!(e["type"], "app_start");
    assert_eq!(e["engine"], "ready");
    assert_eq!(e["engine_time"], "lt5s");
    assert_eq!(e["update"], "none");
    assert_eq!(e["first_run"], true);
    assert_eq!(e["photoshop"], true);
    assert_eq!(e["gimp"], false);
    assert_eq!(e["models_anthropic"], 1);
    assert_eq!(e["models_ollama"], 2);
    assert_eq!(e["models_openai"], 0);
    assert_eq!(e["chat_kind"], "ollama");
    assert_eq!(e["app_claude_desktop"], true);
    assert_eq!(e["app_cursor"], false);
    assert_eq!(e["license"], false);
    assert_eq!(e["approvals"], "risky");
    assert_eq!(e["arch"], arch());
    assert!(e.get("os_major").is_none());
    let allowed = [
        "v",
        "type",
        "ts_bucket",
        "app_version",
        "platform",
        "arch",
        "engine",
        "engine_time",
        "update",
        "photoshop",
        "gimp",
        "first_run",
        "models_anthropic",
        "models_openai",
        "models_gemini",
        "models_openrouter",
        "models_ollama",
        "models_other",
        "chat_kind",
        "app_claude_desktop",
        "app_claude_code",
        "app_cursor",
        "app_codex",
        "license",
        "approvals",
    ];
    for k in e.as_object().unwrap().keys() {
        assert!(allowed.contains(&k.as_str()), "unexpected field {k}");
    }
    assert!(
        e.get("install_id").is_none(),
        "the id is added when sending"
    );
    let text = serde_json::to_string(&pending(&t)).unwrap();
    assert!(!text.contains("my-secret-model") && !text.contains("evil"));
}

#[test]
fn the_snapshot_counts_models_per_kind_and_names_them_under_the_rule() {
    let (t, _h) = on("added");
    t.launch(T0, &info());
    t.close(T0 + 1);
    let counts: Vec<Value> = pending(&t)
        .into_iter()
        .filter(|e| e["type"] == "app_count")
        .collect();
    let has = |dim: &str, kind: &str, key: &str| {
        counts
            .iter()
            .any(|e| e["dim"] == dim && e["kind"] == kind && e["key"] == key)
    };
    assert!(has("model_added", "anthropic", "claude-sonnet-5-5"));
    assert!(has("model_added", "ollama", "qwen3-vl:4b-instruct"));
    assert!(has("model_added", "ollama", "custom"));
    assert!(has("chat_model", "ollama", "qwen3-vl:4b-instruct"));
}

#[test]
fn odd_snapshot_values_fall_back_to_listed_ones() {
    let (t, _h) = on("odd");
    let mut i = info();
    i.engine = "banana".into();
    i.approvals = "never".into();
    i.chat = None;
    i.models.clear();
    i.engine_ms = Some(500);
    t.launch(T0, &i);
    let e = &pending(&t)[0];
    assert_eq!(e["engine"], "failed");
    assert!(e.get("engine_time").is_none(), "start time only when ready");
    assert_eq!(e["approvals"], "all");
    assert_eq!(e["chat_kind"], "none");
    assert_eq!(e["models_ollama"], 0);
}

#[test]
fn model_counts_are_capped_at_fifty() {
    let (t, _h) = on("fifty");
    let mut i = info();
    i.models = (0..80)
        .map(|n| ModelInfo {
            kind: "other".into(),
            model: format!("m{n}"),
        })
        .collect();
    t.launch(T0, &i);
    assert_eq!(pending(&t)[0]["models_other"], 50);
}

#[test]
fn first_run_and_update_come_from_the_saved_state() {
    let (t, h) = on("update");
    t.launch(T0, &info());
    t.close(T0 + 1);
    assert_eq!(pending(&t)[0]["first_run"], true);

    // Same version next time: not a first run, no update.
    let t2 = Telemetry::with_enabled(true);
    t2.init(h.clone(), T0 + 100);
    t2.launch(T0 + 101, &info());
    let start = pending(&t2)
        .into_iter()
        .rfind(|e| e["type"] == "app_start")
        .unwrap();
    assert_eq!(start["first_run"], false);
    assert_eq!(start["update"], "none");
    t2.close(T0 + 102);

    // The saved version differs: an update was installed.
    {
        let mut inner = t2.inner.lock().unwrap();
        inner.state.last_version = Some("0.0.1".into());
        Telemetry::write(&mut inner);
    }
    let t3 = Telemetry::with_enabled(true);
    t3.init(h.clone(), T0 + 200);
    t3.launch(T0 + 201, &info());
    let start = pending(&t3)
        .into_iter()
        .rfind(|e| e["type"] == "app_start")
        .unwrap();
    assert_eq!(start["update"], "installed");
    t3.close(T0 + 202);

    // A failed update is reported once, then cleared.
    t3.update_failed(T0 + 203);
    t3.write_if_dirty(T0 + 204);
    let t4 = Telemetry::with_enabled(true);
    t4.init(h.clone(), T0 + 300);
    t4.launch(T0 + 301, &info());
    let start = pending(&t4)
        .into_iter()
        .rfind(|e| e["type"] == "app_start")
        .unwrap();
    assert_eq!(start["update"], "failed");
    let t5 = Telemetry::with_enabled(true);
    t5.init(h, T0 + 400);
    t5.launch(T0 + 401, &info());
    let start = pending(&t5)
        .into_iter()
        .rfind(|e| e["type"] == "app_start")
        .unwrap();
    assert_eq!(start["update"], "none");
}

// --- sending --------------------------------------------------------------------------------

#[derive(Default)]
struct Mock {
    bodies: StdMutex<Vec<String>>,
    ok: bool,
}

impl Post for Mock {
    async fn post(&self, _url: &str, body: String, _timeout: Duration) -> bool {
        self.bodies.lock().unwrap().push(body);
        self.ok
    }
}

fn mock(ok: bool) -> Mock {
    Mock {
        ok,
        ..Default::default()
    }
}

fn batches(m: &Mock) -> Vec<Vec<Value>> {
    m.bodies
        .lock()
        .unwrap()
        .iter()
        .map(|b| {
            serde_json::from_str::<Value>(b).unwrap()["events"]
                .as_array()
                .unwrap()
                .clone()
        })
        .collect()
}

#[tokio::test]
async fn events_are_posted_with_the_install_id_only_where_the_contract_has_one() {
    let (t, _h) = on("send");
    t.launch(T0, &info());
    t.bump(T0, "model_runs", Some("ollama"), Some("llama3"), 1);
    t.close(T0 + 30);
    let m = mock(true);
    t.send_pending(&m, DEFAULT_ENDPOINT, SEND_TIMEOUT).await;
    let sent = batches(&m);
    assert_eq!(sent.len(), 1);
    for e in &sent[0] {
        let has_id = e.get("install_id").is_some();
        assert_eq!(has_id, e["type"] != "app_count", "{}", e["type"]);
        if has_id {
            assert_eq!(e["install_id"], ID);
        }
    }
    assert!(pending(&t).is_empty());
}

#[tokio::test]
async fn batches_hold_at_most_a_hundred_events() {
    let (t, _h) = on("batches");
    {
        let mut inner = t.inner.lock().unwrap();
        for i in 0..250 {
            inner
                .state
                .pending
                .push(json!({"v":2,"type":"app_count","n":i}));
        }
    }
    let m = mock(true);
    t.send_pending(&m, DEFAULT_ENDPOINT, SEND_TIMEOUT).await;
    let sent: Vec<usize> = batches(&m).iter().map(Vec::len).collect();
    assert_eq!(sent, [100, 100, 50]);
    assert!(pending(&t).is_empty());
}

#[tokio::test]
async fn a_failed_send_stays_queued_and_is_not_retried_in_a_loop() {
    let (t, h) = on("fail");
    t.launch(T0, &info());
    t.close(T0 + 5);
    let before = pending(&t).len();
    let m = mock(false);
    t.send_pending(&m, DEFAULT_ENDPOINT, SEND_TIMEOUT).await;
    assert_eq!(batches(&m).len(), 1, "one attempt");
    assert_eq!(pending(&t).len(), before);
    // It is on disk for the next launch.
    let t2 = Telemetry::with_enabled(true);
    t2.init(h, T0 + 100);
    assert_eq!(pending(&t2).len(), before);
}

#[tokio::test]
async fn nothing_is_sent_without_the_setting_or_an_id() {
    let (t, h) = on("nosend");
    t.launch(T0, &info());
    t.close(T0 + 5);
    let m = mock(true);

    settings(&h, r#"{"telemetry":{"usage":true}}"#);
    t.send_pending(&m, DEFAULT_ENDPOINT, SEND_TIMEOUT).await;
    assert!(batches(&m).is_empty());
    assert!(!pending(&t).is_empty(), "no id: the queue is kept");

    settings(
        &h,
        &format!(r#"{{"telemetry":{{"usage":false,"install_id":"{ID}"}}}}"#),
    );
    t.send_pending(&m, DEFAULT_ENDPOINT, SEND_TIMEOUT).await;
    assert!(batches(&m).is_empty());
    assert!(pending(&t).is_empty(), "off: the queue is cleared");
}

#[tokio::test]
async fn a_disabled_store_sends_nothing() {
    let t = Telemetry::with_enabled(false);
    let m = mock(true);
    t.send_pending(&m, DEFAULT_ENDPOINT, SEND_TIMEOUT).await;
    assert!(batches(&m).is_empty());
}

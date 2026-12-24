use super::*;

const ID: &str = "0123456789abcdef0123456789abcdef";

fn draft() -> Draft {
    Draft {
        kind: "bug".into(),
        description: "TEST the export button does nothing".into(),
        contact_email: None,
        diagnostics: None,
        screenshot: None,
    }
}

#[test]
fn a_model_the_person_named_is_reported_as_custom() {
    let name = |kind: &str, model: &str| report_model(kind.into(), model.into());
    assert_eq!(name("anthropic", "claude-sonnet-5-5"), "claude-sonnet-5-5");
    assert_eq!(name("ollama", "llama3.1:8b"), "llama3.1:8b");
    for (kind, model) in [
        ("other", "house-model"),
        ("ollama", "jane-retouch"),
        ("openai", "ft:gpt-5:acme::x1"),
        ("not-a-kind", "acme-corp-internal"),
    ] {
        assert_eq!(name(kind, model), "custom", "{model}");
    }
}

fn png(len: usize) -> String {
    let mut b = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    b.resize(len, 7);
    base64::engine::general_purpose::STANDARD.encode(b)
}

fn home_with(settings: &str) -> tempdir::Dir {
    let d = tempdir::Dir::new();
    std::fs::create_dir_all(d.path().join(".editmamei")).unwrap();
    std::fs::write(d.path().join(".editmamei").join("settings.json"), settings).unwrap();
    d
}

/// A throwaway folder, removed when dropped.
mod tempdir {
    use std::path::{Path, PathBuf};
    pub struct Dir(PathBuf);
    impl Dir {
        pub fn new() -> Self {
            let mut b = [0u8; 8];
            getrandom::fill(&mut b).unwrap();
            let name: String = b.iter().map(|x| format!("{x:02x}")).collect();
            let p = std::env::temp_dir().join(format!("em-report-test-{name}"));
            std::fs::create_dir_all(&p).unwrap();
            Dir(p)
        }
        pub fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

#[test]
fn reads_the_install_id_and_offline_mode() {
    let h = home_with(&format!(
        r#"{{"offline":false,"telemetry":{{"usage":true,"install_id":"{ID}"}}}}"#
    ));
    assert_eq!(
        read_settings(h.path()),
        Settings {
            install_id: Some(ID.into()),
            offline: false
        }
    );
    // Anything there but false is offline, as the engine reads it.
    for v in ["true", "\"yes\"", "null", "1"] {
        let h = home_with(&format!(r#"{{"offline":{v}}}"#));
        assert!(read_settings(h.path()).offline, "{v}");
    }
    // A malformed id is not used.
    let h = home_with(r#"{"telemetry":{"usage":true,"install_id":"NOT-AN-ID"}}"#);
    assert_eq!(read_settings(h.path()).install_id, None);
}

#[test]
fn the_install_id_goes_with_a_report_only_while_usage_statistics_is_on() {
    let id_with = |usage: &str, offline: &str| {
        let h = home_with(&format!(
            r#"{{{offline}"telemetry":{{{usage}"install_id":"{ID}"}}}}"#
        ));
        meta_from(&read_settings(h.path())).install_id
    };
    let random = meta_from(&Settings {
        install_id: None,
        offline: false,
    })
    .install_id;
    assert!(is_install_id(&random));
    assert_ne!(random, ID);
    // On: the install id.
    assert_eq!(id_with(r#""usage":true,"#, ""), ID);
    assert_eq!(id_with(r#""usage":true,"#, r#""offline":false,"#), ID);
    // Usage statistics off, or not set to true: this run's random id, never the install id.
    for usage in [
        r#""usage":false,"#,
        "",
        r#""usage":"true","#,
        r#""usage":null,"#,
    ] {
        assert_eq!(id_with(usage, ""), random, "{usage}");
    }
    // Offline mode on: the random id, whatever usage says.
    assert_eq!(id_with(r#""usage":true,"#, r#""offline":true,"#), random);
    // Offline mode just turned off leaves usage off until it is turned back on: still the random id.
    assert_eq!(id_with(r#""usage":false,"#, r#""offline":false,"#), random);
}

#[test]
fn an_unreadable_settings_file_counts_as_offline_and_a_missing_one_does_not() {
    let h = home_with("{ not json");
    assert!(read_settings(h.path()).offline);
    let empty = tempdir::Dir::new();
    assert!(!read_settings(empty.path()).offline);
}

#[test]
fn an_install_without_an_id_gets_one_random_id_for_this_run() {
    let s = Settings {
        install_id: None,
        offline: false,
    };
    let a = meta_from(&s);
    assert!(is_install_id(&a.install_id));
    assert_eq!(a.install_id, meta_from(&s).install_id);
    let m = meta_from(&Settings {
        install_id: Some(ID.into()),
        offline: true,
    });
    assert_eq!(m.install_id, ID);
    assert!(m.offline);
    assert_eq!(m.app_version, env!("CARGO_PKG_VERSION"));
    assert!(["win32", "darwin", "linux"].contains(&m.os.as_str()));
}

#[test]
fn a_good_draft_passes_and_the_body_carries_exactly_the_server_fields() {
    let mut d = draft();
    d.contact_email = Some("  me@example.com ".into());
    d.diagnostics = Some(serde_json::from_str(r#"{"app":{"version":"1"}}"#).unwrap());
    d.screenshot = Some(Screenshot {
        kind: "image/png".into(),
        data: png(100),
    });
    check(&d).unwrap();
    let meta = meta_from(&Settings {
        install_id: Some(ID.into()),
        offline: false,
    });
    let b = body(&d, &meta);
    let mut keys: Vec<_> = b.as_object().unwrap().keys().cloned().collect();
    keys.sort();
    assert_eq!(
        keys,
        [
            "app_version",
            "arch",
            "contact_email",
            "description",
            "diagnostics",
            "install_id",
            "kind",
            "os",
            "screenshot"
        ]
    );
    assert_eq!(b["contact_email"], "me@example.com");
    assert_eq!(b["install_id"], ID);
    assert_eq!(b["screenshot"]["type"], "image/png");
}

#[test]
fn optional_parts_left_out_are_not_in_the_body() {
    let mut d = draft();
    d.contact_email = Some("   ".into());
    let b = body(
        &d,
        &meta_from(&Settings {
            install_id: Some(ID.into()),
            offline: false,
        }),
    );
    for k in ["contact_email", "diagnostics", "screenshot"] {
        assert!(b.get(k).is_none(), "{k}");
    }
}

#[test]
fn the_window_cannot_add_fields() {
    let r: Result<Draft, _> =
        serde_json::from_str(r#"{"kind":"bug","description":"x","install_id":"abc"}"#);
    assert!(r.is_err());
    let r: Result<Draft, _> = serde_json::from_str(
        r#"{"kind":"bug","description":"x","screenshot":{"type":"image/png","data":"","url":"x"}}"#,
    );
    assert!(r.is_err());
}

type Change = Box<dyn Fn(&mut Draft)>;

#[test]
fn drafts_outside_the_server_limits_are_refused_with_a_sentence() {
    let cases: Vec<(&str, Change)> = vec![
        ("kind", Box::new(|d| d.kind = "rant".into())),
        ("empty", Box::new(|d| d.description = "  \n ".into())),
        (
            "long",
            Box::new(|d| d.description = "x".repeat(MAX_DESCRIPTION + 1)),
        ),
        // Characters outside the BMP count twice, as the server counts them.
        (
            "long-emoji",
            Box::new(|d| d.description = "\u{1F600}".repeat(MAX_DESCRIPTION / 2 + 1)),
        ),
        (
            "email",
            Box::new(|d| d.contact_email = Some("not an email".into())),
        ),
        (
            "email-markup",
            Box::new(|d| d.contact_email = Some("<a@b.co>".into())),
        ),
        (
            "email-nodot",
            Box::new(|d| d.contact_email = Some("a@localhost".into())),
        ),
        (
            "email-direction-mark",
            Box::new(|d| d.contact_email = Some("a\u{202E}b@example.com".into())),
        ),
        (
            "email-control",
            Box::new(|d| d.contact_email = Some("a\u{1}b@example.com".into())),
        ),
        (
            "diagnostics",
            Box::new(|d| {
                d.diagnostics = Some(
                    serde_json::from_value(json!({ "x": "y".repeat(MAX_DIAGNOSTICS_BYTES) }))
                        .unwrap(),
                )
            }),
        ),
        (
            "not-base64",
            Box::new(|d| {
                d.screenshot = Some(Screenshot {
                    kind: "image/png".into(),
                    data: "not base64!".into(),
                })
            }),
        ),
        (
            "wrong-magic",
            Box::new(|d| {
                d.screenshot = Some(Screenshot {
                    kind: "image/jpeg".into(),
                    data: png(50),
                })
            }),
        ),
        (
            "gif",
            Box::new(|d| {
                d.screenshot = Some(Screenshot {
                    kind: "image/gif".into(),
                    data: png(50),
                })
            }),
        ),
        (
            "too-big",
            Box::new(|d| {
                d.screenshot = Some(Screenshot {
                    kind: "image/png".into(),
                    data: png(MAX_SCREENSHOT_BYTES + 1),
                })
            }),
        ),
    ];
    for (name, change) in cases {
        let mut d = draft();
        change(&mut d);
        let err = check(&d).expect_err(name);
        assert!(err.ends_with('.'), "{name}: {err}");
    }
    let mut d = draft();
    d.description = "x".repeat(MAX_DESCRIPTION);
    d.screenshot = Some(Screenshot {
        kind: "image/png".into(),
        data: png(MAX_SCREENSHOT_BYTES),
    });
    check(&d).unwrap();
}

#[test]
fn the_endpoint_override_must_be_https_or_this_machine() {
    assert_eq!(resolve_endpoint(None).as_deref(), Some(DEFAULT_ENDPOINT));
    assert_eq!(
        resolve_endpoint(Some("  ".into())).as_deref(),
        Some(DEFAULT_ENDPOINT)
    );
    assert_eq!(
        resolve_endpoint(Some("http://127.0.0.1:8787/v1/report".into())).as_deref(),
        Some("http://127.0.0.1:8787/v1/report")
    );
    assert_eq!(
        resolve_endpoint(Some("http://example.com/v1/report".into())),
        None
    );
    assert_eq!(resolve_endpoint(Some("ftp://x".into())), None);
    assert!(DEFAULT_ENDPOINT.starts_with("https://reports.editmamei.com/"));
}

#[test]
fn refusals_read_as_sentences() {
    assert!(refusal(429, "daily_limit").contains("tomorrow"));
    assert!(refusal(429, "rate_limited").contains("Wait a minute"));
    assert!(refusal(413, "body_too_large").contains("too large"));
    assert!(refusal(400, "invalid_field").contains("invalid_field"));
    assert!(refusal(503, "").contains("503"));
}

#[test]
fn only_well_formed_report_ids_are_shown() {
    assert!(report_id_ok("R-7F3K2Q"));
    for bad in [
        "R-7F3K2", "R-7F3K2O", "R-0ABCDE", "X-ABCDEF", "R-abcdef", "<script>",
    ] {
        assert!(!report_id_ok(bad), "{bad}");
    }
}

#[test]
fn a_second_save_in_the_same_second_does_not_overwrite_the_first() {
    let d = tempdir::Dir::new();
    let name = "editmamei-report-2025-12-05-130203.json";
    let a = write_new(d.path(), name, "one").unwrap();
    let b = write_new(d.path(), name, "two").unwrap();
    let c = write_new(d.path(), name, "three").unwrap();
    assert_eq!(a.file_name().unwrap(), name);
    assert_eq!(
        b.file_name().unwrap(),
        "editmamei-report-2025-12-05-130203-2.json"
    );
    assert_eq!(
        c.file_name().unwrap(),
        "editmamei-report-2025-12-05-130203-3.json"
    );
    assert_eq!(std::fs::read_to_string(&a).unwrap(), "one");
    assert_eq!(std::fs::read_to_string(&b).unwrap(), "two");
    // Only the three reports are left: no temporary files.
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 3);
}

#[test]
fn a_write_that_fails_partway_leaves_no_file() {
    use std::io::Write;
    let d = tempdir::Dir::new();
    let r = write_new_with(d.path(), "editmamei-report-x.json", |f| {
        f.write_all(b"{\"half\":")?;
        Err(std::io::Error::other("disk full"))
    });
    assert!(r.is_err());
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 0);
}

#[test]
fn a_save_into_a_missing_folder_fails_cleanly() {
    let d = tempdir::Dir::new();
    let gone = d.path().join("not-here");
    assert!(write_new(&gone, "editmamei-report-x.json", "{}").is_err());
    assert!(!gone.exists());
}

#[test]
fn offline_mode_refuses_to_send_and_says_to_save() {
    let h = home_with(r#"{"offline":true,"telemetry":{"usage":true}}"#);
    let err = send_allowed(&read_settings(h.path())).unwrap_err();
    assert_eq!(err.code, "offline");
    assert!(err.message.contains("Save the report to a file"));
    // An unreadable settings file counts as offline too.
    let h = home_with("{ broken");
    assert_eq!(
        send_allowed(&read_settings(h.path())).unwrap_err().code,
        "offline"
    );
    // Offline mode off, or no settings file: sending is allowed.
    let h = home_with(r#"{"offline":false}"#);
    assert!(send_allowed(&read_settings(h.path())).is_ok());
    let empty = tempdir::Dir::new();
    assert!(send_allowed(&read_settings(empty.path())).is_ok());
}

#[test]
fn saved_files_are_named_by_the_time() {
    assert_eq!(
        file_name(1_764_936_000 + 3_723),
        "editmamei-report-2025-12-05-130203.json"
    );
}

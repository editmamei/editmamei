//! Whether the app looks for a new version of itself, when it opens and once a day while it stays open.
//!
//! A new install starts with the check on. An install from before the check existed is asked, at every launch until it
//! answers, and nothing is checked until it says yes. The answer is kept in the app's own settings folder, not in the
//! engine's `settings.json`: an engine drops keys it does not know when it saves that file, so an older engine in an
//! AI app would erase it. Offline mode, a settings file that cannot be read and a Nix install all stop both the check
//! and the question.

use serde::Serialize;
use serde_json::{Value, json};
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

use crate::error::AppError;

const FILE: &str = "update-check.json";
const MAX_BYTES: u64 = 4 * 1024;

/// What the app, and an engine it runs, leave in `~/.editmamei`, besides the usage state.
const TRACES: [&str; 5] = [
    "fonts",
    "bin/editmamei-desktop-engine",
    "desktop-previous-entries.json",
    "desktop-repoints.json",
    "desktop-extension-off",
];

/// Why there is no check at launch, whatever the answer.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Blocked {
    /// Offline mode is on.
    Offline,
    /// The engine's settings file cannot be read, so offline mode may be on.
    Unreadable,
    /// Nix updates this copy.
    Nix,
}

/// What the window does when it opens.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Launch {
    Check,
    Ask,
    Quiet,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct UpdateSettings {
    /// The person (or a new install's default) said yes. Kept as it is while something blocks the check.
    pub on: bool,
    pub launch: Launch,
    pub blocked: Option<Blocked>,
}

pub fn decide(answer: Option<bool>, blocked: Option<Blocked>) -> UpdateSettings {
    let launch = match (blocked, answer) {
        (Some(_), _) | (None, Some(false)) => Launch::Quiet,
        (None, Some(true)) => Launch::Check,
        (None, None) => Launch::Ask,
    };
    UpdateSettings {
        on: answer == Some(true),
        launch,
        blocked,
    }
}

/// The folders the decision reads.
pub struct Places {
    /// The app's settings folder, where the answer is kept.
    pub config: PathBuf,
    /// The app's data folder, where saved chats are.
    pub data: PathBuf,
    /// The home folder, where the engine's settings are.
    pub home: PathBuf,
    pub nix: bool,
}

impl Places {
    fn of(app: &AppHandle) -> Option<Self> {
        let path = app.path();
        Some(Self {
            config: path.app_config_dir().ok()?,
            data: path.app_data_dir().ok()?,
            home: path.home_dir().ok()?,
            nix: std::env::current_exe().is_ok_and(|e| crate::nix::installed_with_nix(&e)),
        })
    }

    fn file(&self) -> PathBuf {
        self.config.join(FILE)
    }

    /// The saved answer. A file that is missing, damaged or of another shape is no answer, so it is asked again.
    fn answer(&self) -> Option<bool> {
        let file = self.file();
        if std::fs::metadata(&file).ok()?.len() > MAX_BYTES {
            return None;
        }
        serde_json::from_slice::<Value>(&std::fs::read(&file).ok()?)
            .ok()?
            .get("check_at_launch")?
            .as_bool()
    }

    /// `None` records that this install is to be asked.
    fn save(&self, on: Option<bool>) -> std::io::Result<()> {
        std::fs::create_dir_all(&self.config)?;
        crate::chats::write_atomic(
            &self.file(),
            json!({ "v": 1, "check_at_launch": on })
                .to_string()
                .as_bytes(),
        )
    }

    /// Read as the engine reads its settings: a missing or blank file is fine, and any `offline` but false is on.
    fn blocked(&self) -> Option<Blocked> {
        if self.nix {
            return Some(Blocked::Nix);
        }
        let bytes = match std::fs::read(self.home.join(".editmamei").join("settings.json")) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
            Err(_) => return Some(Blocked::Unreadable),
        };
        let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
        if body.iter().all(u8::is_ascii_whitespace) {
            return None;
        }
        match serde_json::from_slice::<Value>(body) {
            Ok(Value::Object(v)) => v
                .get("offline")
                .is_some_and(|o| o != &Value::Bool(false))
                .then_some(Blocked::Offline),
            _ => Some(Blocked::Unreadable),
        }
    }

    /// Whether the app has run here before: the flag it leaves in the engine's settings, or anything else it leaves.
    /// The flag alone is not enough, because an engine that does not know it drops it. The app writes the fonts when it
    /// starts the engine; an engine on its own can have downloaded some too. One of these without the app costs a
    /// question, never a check nobody agreed to.
    fn ran_before(&self) -> bool {
        let engine = self.home.join(".editmamei");
        crate::telemetry::launched_flag(&self.home)
            || [crate::telemetry::STATE_FILE]
                .iter()
                .chain(&TRACES)
                .any(|name| engine.join(name).exists())
            || self.config.join("keys-index.json").exists()
            || self.config.join("providers.json").exists()
            || self.data.join("chats").exists()
    }

    /// The first launch with this code. A new install starts with the check on. Anything in doubt is recorded as not
    /// answered, so it is asked: an install that ran before, and a first launch with the check blocked. It is recorded
    /// because what shows that the app ran before can be gone by a later launch.
    fn start(&self) {
        if self.nix || self.file().exists() {
            return;
        }
        let new = self.blocked().is_none() && !self.ran_before();
        let _ = self.save(new.then_some(true));
    }

    pub fn settings(&self) -> UpdateSettings {
        decide(self.answer(), self.blocked())
    }
}

/// At launch, before anything else in the app writes a file `ran_before` looks for.
pub fn start(app: &AppHandle) {
    if let Some(places) = Places::of(app) {
        places.start();
    }
}

/// What applies now. Folders that cannot be found count as settings that cannot be read.
pub fn current(app: &AppHandle) -> UpdateSettings {
    Places::of(app).map_or_else(|| decide(None, Some(Blocked::Unreadable)), |p| p.settings())
}

// --- commands ---------------------------------------------------------------------------------

#[tauri::command]
pub fn update_settings(app: AppHandle) -> UpdateSettings {
    current(&app)
}

fn set(places: &Places, on: bool) -> Result<UpdateSettings, AppError> {
    if on && places.blocked().is_some() {
        return Err(AppError::from(
            "Checking for app updates can't be turned on right now.",
        ));
    }
    places
        .save(Some(on))
        .map_err(|_| AppError::from("Your choice could not be saved. Try again."))?;
    Ok(places.settings())
}

/// The person's answer, from the question or from Settings.
#[tauri::command]
pub fn update_settings_set(app: AppHandle, on: bool) -> Result<UpdateSettings, AppError> {
    let places =
        Places::of(&app).ok_or("The app's settings folder could not be found. Try again.")?;
    set(&places, on)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A folder for one test, removed when it ends.
    struct Temp(Places);

    impl Temp {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!(
                "editmamei-update-prefs-{name}-{}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(root.join("home").join(".editmamei")).unwrap();
            Self(Places {
                config: root.join("config"),
                data: root.join("data"),
                home: root.join("home"),
                nix: false,
            })
        }

        fn engine_settings(&self, text: &str) {
            std::fs::write(
                self.0.home.join(".editmamei").join("settings.json"),
                text.as_bytes(),
            )
            .unwrap();
        }

        fn own_file(&self, name: &str, text: &str) {
            std::fs::create_dir_all(&self.0.config).unwrap();
            std::fs::write(self.0.config.join(name), text.as_bytes()).unwrap();
        }

        fn launch(&self) -> Launch {
            self.0.start();
            self.0.settings().launch
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(self.0.config.parent().unwrap());
        }
    }

    #[test]
    fn a_new_install_checks_and_is_never_asked() {
        let t = Temp::new("new");
        assert_eq!(t.launch(), Launch::Check);
        // The flag and the app's files appear during the first run; the answer already stands.
        t.engine_settings(r#"{"install":{"desktop_launched":true}}"#);
        t.own_file("providers.json", "[]");
        assert_eq!(t.launch(), Launch::Check);
    }

    #[test]
    fn someone_who_had_only_the_engine_counts_as_new() {
        let t = Temp::new("engine-only");
        t.engine_settings(r#"{"telemetry":{"usage":true},"install":{"choice":"desktop"}}"#);
        assert_eq!(t.launch(), Launch::Check);
    }

    #[test]
    fn an_install_that_ran_before_is_asked_at_every_launch_until_it_answers() {
        let t = Temp::new("existing");
        t.engine_settings(r#"{"install":{"desktop_launched":true}}"#);
        for _ in 0..3 {
            assert_eq!(t.launch(), Launch::Ask);
            assert!(!t.0.settings().on);
        }
        assert_eq!(set(&t.0, false).unwrap().launch, Launch::Quiet);
        assert_eq!(t.launch(), Launch::Quiet);
        assert_eq!(set(&t.0, true).unwrap().launch, Launch::Check);
        assert_eq!(t.launch(), Launch::Check);
    }

    /// Before the flag existed, or with usage statistics off, only the app's own files show it ran.
    #[test]
    fn each_file_the_app_leaves_marks_an_install_that_ran_before() {
        type Leave = fn(&Temp);
        let traces: [(&str, Leave); 4] = [
            ("keys", |t| t.own_file("keys-index.json", "{}")),
            ("providers", |t| t.own_file("providers.json", "[]")),
            ("chats", |t| {
                std::fs::create_dir_all(t.0.data.join("chats")).unwrap()
            }),
            ("usage", |t| {
                std::fs::write(
                    t.0.home.join(".editmamei").join("desktop-telemetry.json"),
                    "{}",
                )
                .unwrap()
            }),
        ];
        for (name, leave) in traces {
            let t = Temp::new(name);
            t.engine_settings(r#"{"telemetry":{"usage":false}}"#);
            leave(&t);
            assert_eq!(t.launch(), Launch::Ask, "{name}");
        }
        for (i, name) in TRACES.iter().enumerate() {
            let t = Temp::new(&format!("trace-{i}"));
            t.engine_settings(r#"{"telemetry":{"usage":false}}"#);
            let path = t.0.home.join(".editmamei").join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, "").unwrap();
            assert_eq!(t.launch(), Launch::Ask, "{name}");
        }
    }

    /// What marks an earlier install can go away between launches; that never turns the question into a yes.
    #[test]
    fn an_install_that_is_to_be_asked_stays_so_when_its_traces_are_gone() {
        let t = Temp::new("traces-gone");
        t.engine_settings(r#"{"install":{"desktop_launched":true}}"#);
        assert_eq!(t.launch(), Launch::Ask);
        t.engine_settings(r#"{"telemetry":{"usage":false}}"#);
        assert!(!t.0.ran_before());
        assert_eq!(t.launch(), Launch::Ask);

        // Damaged settings, then the reset, which leaves no flag.
        let t = Temp::new("reset");
        t.engine_settings("{not json");
        assert_eq!(t.launch(), Launch::Quiet);
        t.engine_settings(r#"{"telemetry":{"usage":false}}"#);
        assert_eq!(t.launch(), Launch::Ask);
    }

    #[test]
    fn a_damaged_answer_is_asked_again_and_never_read_as_yes() {
        for (i, text) in [
            "",
            "{",
            "true",
            "[]",
            "{}",
            r#"{"check_at_launch":"true"}"#,
            r#"{"check_at_launch":1}"#,
            r#"{"check_at_launch":null}"#,
        ]
        .iter()
        .enumerate()
        {
            let t = Temp::new(&format!("damaged-{i}"));
            t.own_file(FILE, text);
            assert_eq!(t.launch(), Launch::Ask, "{text}");
        }
        let t = Temp::new("damaged-large");
        let padded = format!(
            r#"{{"check_at_launch":true,"x":"{}"}}"#,
            "x".repeat(MAX_BYTES as usize)
        );
        t.own_file(FILE, &padded);
        assert_eq!(t.launch(), Launch::Ask);
    }

    #[test]
    fn offline_mode_and_unreadable_settings_stop_the_check_and_the_question() {
        for (i, (text, why)) in [
            (r#"{"offline":true}"#, Blocked::Offline),
            (r#"{"offline":"yes"}"#, Blocked::Offline),
            (r#"{"offline":null}"#, Blocked::Offline),
            ("{not json", Blocked::Unreadable),
            ("[]", Blocked::Unreadable),
        ]
        .iter()
        .enumerate()
        {
            for answer in [None, Some(true), Some(false)] {
                let t = Temp::new(&format!("blocked-{i}-{answer:?}"));
                t.engine_settings(text);
                if let Some(on) = answer {
                    t.0.save(Some(on)).unwrap();
                }
                assert_eq!(t.launch(), Launch::Quiet, "{text} {answer:?}");
                let s = t.0.settings();
                assert_eq!(s.blocked, Some(*why), "{text}");
                assert_eq!(s.on, answer == Some(true), "the answer is kept: {text}");
            }
        }
    }

    #[test]
    fn a_settings_file_the_engine_reads_as_fine_does_not_block() {
        for (i, text) in ["", "  \n", "\u{feff}{}", r#"{"offline":false}"#, "{}"]
            .iter()
            .enumerate()
        {
            let t = Temp::new(&format!("fine-{i}"));
            t.engine_settings(text);
            assert_eq!(t.0.blocked(), None, "{text:?}");
        }
    }

    /// Someone who installed with offline mode on never gets a check they were not asked about.
    #[test]
    fn a_first_launch_in_offline_mode_is_asked_once_offline_mode_is_off() {
        let t = Temp::new("offline-first");
        t.engine_settings(r#"{"offline":true}"#);
        assert_eq!(t.launch(), Launch::Quiet);
        // It was closed before it left any sign of having run.
        t.engine_settings("{}");
        assert_eq!(t.launch(), Launch::Ask);
    }

    #[test]
    fn a_nix_install_is_left_to_nix() {
        let mut t = Temp::new("nix");
        t.0.nix = true;
        assert_eq!(t.launch(), Launch::Quiet);
        assert_eq!(t.0.settings().blocked, Some(Blocked::Nix));
        assert!(!t.0.file().exists());
    }

    #[test]
    fn it_cannot_be_turned_on_while_blocked_but_can_be_turned_off() {
        let t = Temp::new("set-blocked");
        t.engine_settings(r#"{"offline":true}"#);
        assert!(set(&t.0, true).is_err());
        assert_eq!(t.0.answer(), None);
        assert!(!set(&t.0, false).unwrap().on);
        assert_eq!(t.0.answer(), Some(false));
    }

    #[test]
    fn the_window_gets_plain_words() {
        assert_eq!(
            serde_json::to_value(decide(None, None)).unwrap(),
            json!({ "on": false, "launch": "ask", "blocked": null })
        );
        assert_eq!(
            serde_json::to_value(decide(Some(true), Some(Blocked::Offline))).unwrap(),
            json!({ "on": true, "launch": "quiet", "blocked": "offline" })
        );
    }
}

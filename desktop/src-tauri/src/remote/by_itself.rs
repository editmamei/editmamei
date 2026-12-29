//! When remote control turns on with nobody pressing anything: at a start by the system, and after an update when it was
//! on before. Whatever the person does about it ends that.

use crate::error::AppError;
use serde::{Deserialize, Serialize};
use std::path::Path;

/// How old the note of an update may be, in seconds. An installer that waits for the person takes a while. After that,
/// the app is opened for something else.
const KEEPS: u64 = 60 * 60;

#[derive(Default)]
pub struct ByItself {
    /// Which tries go on now, by their number.
    trying: Option<u64>,
    /// How many times it began.
    begun: u64,
    /// An update is being installed: nothing starts until that is over.
    updating: bool,
    /// It was on when the update began, and the person has not turned it off since.
    back: bool,
    /// The update is in place, so the app ends to start again, not because the person quit it.
    installed: bool,
}

impl ByItself {
    /// The number of the tries that begin now. None when some go on already.
    pub fn begin(&mut self) -> Option<u64> {
        if self.trying.is_some() {
            return None;
        }
        self.begun += 1;
        self.trying = Some(self.begun);
        self.trying
    }

    pub fn goes_on(&self, mine: u64) -> bool {
        self.trying == Some(mine)
    }

    pub fn is_trying(&self) -> bool {
        self.trying.is_some()
    }

    /// These tries are over. Others stay.
    pub fn end(&mut self, mine: u64) {
        if self.goes_on(mine) {
            self.trying = None;
        }
    }

    /// The person turned it on or off, changed what is shared, took the computer out of the account or quit.
    pub fn by_person(&mut self) {
        self.trying = None;
        self.back = false;
    }

    /// Why it may not start now. `mine`: the tries that ask, None for the person.
    pub fn refuses(&self, mine: Option<u64>) -> Option<AppError> {
        if mine.is_some_and(|m| !self.goes_on(m)) {
            return Some(AppError::cancelled());
        }
        self.updating
            .then(|| "An update is being installed. Turn it on when that is done.".into())
    }

    /// `on`: remote control is on, or starting. Tries that go on count as that: it is still to come.
    pub fn update_begins(&mut self, on: bool) {
        self.updating = true;
        self.back = on || self.trying.take().is_some();
    }

    /// Whether the next start is to bring it back.
    pub fn comes_back(&self) -> bool {
        self.updating && self.back
    }

    pub fn update_installed(&mut self) {
        self.installed = true;
    }

    pub fn is_installed(&self) -> bool {
        self.installed
    }

    /// The update was not installed. Whether remote control is to come back here. None: there was no update.
    pub fn update_failed(&mut self) -> Option<bool> {
        std::mem::take(&mut self.updating).then(|| std::mem::take(&mut self.back))
    }
}

/// Remote control was on when an update was installed. In a file from then until the app is back.
#[derive(Serialize, Deserialize)]
pub struct WasOn {
    /// Seconds since the Unix epoch.
    pub at: u64,
    /// What became of the photos that were open. The person has not seen it yet.
    #[serde(default)]
    pub kept: Option<String>,
}

impl WasOn {
    pub fn leave(self, file: &Path) {
        if let Ok(text) = serde_json::to_vec(&self) {
            let _ = crate::chats::write_atomic(file, &text);
        }
    }

    /// It counts once. One that cannot be removed does not count at all: it would turn remote control on at every start.
    pub fn take(file: &Path, now: u64) -> Option<Self> {
        let text = std::fs::read(file).ok();
        std::fs::remove_file(file).ok()?;
        serde_json::from_slice::<Self>(&text?)
            .ok()
            .filter(|w| now.abs_diff(w.at) <= KEEPS)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refused(b: &ByItself, mine: Option<u64>) -> Option<String> {
        b.refuses(mine).map(|e| e.code.to_string())
    }

    #[test]
    fn an_update_brings_back_only_what_was_on() {
        for on in [true, false] {
            let mut b = ByItself::default();
            assert!(!b.comes_back());
            b.update_begins(on);
            assert_eq!(b.comes_back(), on);
            assert_eq!(b.update_failed(), Some(on));
            assert!(!b.comes_back());
        }
        // Between two tries it is off, and still to come.
        let mut b = ByItself::default();
        let mine = b.begin().unwrap();
        b.update_begins(false);
        assert!(b.comes_back() && !b.goes_on(mine));
    }

    #[test]
    fn what_the_person_does_during_an_update_counts() {
        let mut b = ByItself::default();
        b.update_begins(true);
        b.by_person();
        assert!(!b.comes_back());
        assert_eq!(b.update_failed(), Some(false));
    }

    #[test]
    fn an_app_that_was_not_updated_has_no_answer() {
        assert_eq!(ByItself::default().update_failed(), None);
        let mut b = ByItself::default();
        b.update_begins(true);
        b.update_failed();
        assert_eq!(b.update_failed(), None);
        assert!(b.refuses(None).is_none());
    }

    #[test]
    fn tries_that_the_person_ended_start_nothing() {
        let mut b = ByItself::default();
        let first = b.begin().unwrap();
        assert!(b.refuses(Some(first)).is_none());
        assert_eq!(b.begin(), None);
        b.by_person();
        assert_eq!(refused(&b, Some(first)).as_deref(), Some("cancelled"));
        // The person can.
        assert!(b.refuses(None).is_none());
        // Later ones go on alone, and the end of the first is not theirs.
        let second = b.begin().unwrap();
        b.end(first);
        assert!(b.goes_on(second) && b.refuses(Some(second)).is_none());
        assert_eq!(refused(&b, Some(first)).as_deref(), Some("cancelled"));
        b.end(second);
        assert!(!b.is_trying());
    }

    #[test]
    fn nothing_starts_while_an_update_is_installed() {
        let mut b = ByItself::default();
        b.update_begins(true);
        assert_eq!(refused(&b, None).as_deref(), Some("error"));
        let mine = b.begin().unwrap();
        assert!(b.refuses(Some(mine)).is_some());
        b.update_failed();
        assert!(b.refuses(Some(mine)).is_none());
    }

    #[test]
    fn the_note_counts_once_and_not_for_long() {
        let root =
            std::env::temp_dir().join(format!("editmamei-remote-was-on-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("was-on.json");
        let kept = Some("One photo is kept.".to_string());
        let leave = |at| {
            let kept = kept.clone();
            WasOn { at, kept }.leave(&file)
        };
        assert!(WasOn::take(&file, 5000).is_none());
        leave(5000);
        assert_eq!(WasOn::take(&file, 5010).unwrap().kept, kept);
        assert!(WasOn::take(&file, 5010).is_none());
        // Also when the clock was set back meanwhile.
        for (now, counts) in [
            (5000 + KEEPS - 1, true),
            (5000 + KEEPS, true),
            (5000 + KEEPS + 1, false),
            (5000 - KEEPS, true),
            (5000 - KEEPS - 1, false),
        ] {
            leave(5000);
            assert_eq!(WasOn::take(&file, now).is_some(), counts, "{now}");
            assert!(!file.exists());
        }
        for damaged in ["", "{", "[]", r#"{"kept":null}"#] {
            std::fs::write(&file, damaged).unwrap();
            assert!(WasOn::take(&file, 5000).is_none(), "{damaged}");
            assert!(!file.exists());
        }
        // One that can be read and not removed.
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            const SHARE_READ: u32 = 1;
            leave(5000);
            let mut held = std::fs::OpenOptions::new();
            let held = held.read(true).share_mode(SHARE_READ).open(&file).unwrap();
            assert!(std::fs::read(&file).is_ok());
            assert!(WasOn::take(&file, 5000).is_none());
            drop(held);
            assert!(WasOn::take(&file, 5000).is_some());
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}

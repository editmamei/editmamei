//! What AI apps did on this computer, kept on this computer only: a small file that the person can clear. It names the
//! app, the verb, the photo or the shared folder it was about (its own name, not where it is) and how it went, never a
//! setting or a picture.

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::path::Path;

/// The oldest go first.
const MAX: usize = 300;

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Done,
    Refused,
    Failed,
    Stopped,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Entry {
    pub at: u64,
    pub app: String,
    pub verb: String,
    pub about: String,
    pub outcome: Outcome,
    pub ms: u64,
}

/// Newest first. Empty until `read`.
#[derive(Default)]
pub struct Activity {
    entries: VecDeque<Entry>,
    read: bool,
}

impl Activity {
    /// Reads what is kept, once. A file that cannot be read counts as empty.
    pub fn read(&mut self, file: &Path) {
        if self.read {
            return;
        }
        self.read = true;
        let kept: VecDeque<Entry> = std::fs::read(file)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        self.entries.extend(kept);
        self.entries.truncate(MAX);
    }

    pub fn list(&self) -> Vec<Entry> {
        self.entries.iter().cloned().collect()
    }

    /// Kept at once, so that a crash does not lose it. A disk that takes nothing does not stop the work.
    pub fn add(&mut self, file: &Path, entry: Entry) {
        self.read(file);
        self.entries.push_front(entry);
        self.entries.truncate(MAX);
        let _ = self.write(file);
    }

    pub fn clear(&mut self, file: &Path) -> Result<(), String> {
        match std::fs::remove_file(file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err("The list could not be cleared. Try again.".into());
            }
            _ => {}
        }
        self.entries.clear();
        self.read = true;
        Ok(())
    }

    fn write(&self, file: &Path) -> std::io::Result<()> {
        write_own(file, &self.entries)
    }
}

/// Writes a small file that only this person can read, whole or not at all.
pub fn write_own(file: &Path, what: &impl Serialize) -> std::io::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let part = file.with_extension("json.part");
    let _ = std::fs::remove_file(&part);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    serde_json::to_writer(options.open(&part)?, what)?;
    std::fs::rename(&part, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(at: u64) -> Entry {
        Entry {
            at,
            app: "Claude".into(),
            verb: "open_photo".into(),
            about: "harbor.jpg".into(),
            outcome: Outcome::Done,
            ms: 5,
        }
    }

    #[test]
    fn it_is_still_there_after_a_restart_until_the_person_clears_it() {
        let dir =
            std::env::temp_dir().join(format!("editmamei-remote-activity-{}", std::process::id()));
        let file = dir.join("remote-activity.json");
        let mut a = Activity::default();
        a.add(&file, entry(1));
        a.add(&file, entry(2));

        // Written to before it was ever shown: what was there stays.
        let mut next = Activity::default();
        next.add(&file, entry(3));
        assert_eq!(
            next.list().iter().map(|e| e.at).collect::<Vec<_>>(),
            [3, 2, 1]
        );
        for at in 4..(MAX as u64 + 10) {
            next.add(&file, entry(at));
        }
        let mut last = Activity::default();
        last.read(&file);
        assert_eq!(last.list(), next.list());
        assert_eq!(last.list().len(), MAX);

        last.clear(&file).unwrap();
        assert!(last.list().is_empty() && !file.exists());
        last.clear(&file).unwrap();
        std::fs::write(&file, "not a list").unwrap();
        let mut broken = Activity::default();
        broken.read(&file);
        assert!(broken.list().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

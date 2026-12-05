//! The shim the AI apps run on macOS and Linux, instead of the launcher inside the app.
//!
//! An app moved, dragged to the Trash or removed by the package manager takes its launcher with it, and no uninstaller
//! runs on these systems to set the AI apps back. So the apps are pointed at `~/.editmamei/bin/editmamei-desktop-engine`,
//! a small `sh` script this app rewrites each time it starts (and after the AI apps are pointed at it, or set back):
//!
//! - the launcher is where the script says: run it;
//! - it is gone: run the entry the AI app had before Desktop changed it (saved by the engine in
//!   `~/.editmamei/desktop-previous-entries.json`), told apart by the `--client <id>` args each app's entry carries;
//! - it had none: say so on stderr and exit 1. Never waits, never reaches the network.
//!
//! An earlier entry's env can carry a license key, so the script is kept like the previous-entries file: 0700 in a 0700
//! folder of the user's own. It is written through a temporary file in that folder and renamed over the old one. A
//! folder or file that is a link, or belongs to someone else, is refused and never followed.
//!
//! A Nix install points the script at the profile's link to the launcher, which follows `nix profile upgrade`; and since
//! the script is rewritten at every start, a launcher path that changes in any other way is caught up at the next start.

use serde::Deserialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const SHIM_NAME: &str = "editmamei-desktop-engine";
const PREVIOUS_ENTRIES_FILE: &str = "desktop-previous-entries.json";
/// The client ids the engine writes in `--client <id>`.
const CLIENTS: [&str; 4] = ["claude-desktop", "cursor", "claude-code", "codex"];

pub const GONE_MESSAGE: &str = "Editmamei Desktop is not where it was: it was moved or removed. Open Editmamei Desktop \
to set this app up again, or set Editmamei up in this app's settings.";

#[derive(Deserialize, Clone, Debug, PartialEq)]
pub struct Entry {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Saved {
    entry: Option<Entry>,
}

#[derive(Deserialize)]
struct PreviousFile {
    v: u32,
    clients: BTreeMap<String, Saved>,
}

/// `~/.editmamei`.
pub fn editmamei_dir(home: &Path) -> PathBuf {
    home.join(".editmamei")
}

/// Where the shim lives.
pub fn shim_path(home: &Path) -> PathBuf {
    editmamei_dir(home).join("bin").join(SHIM_NAME)
}

/// The earlier entry of each known app that had one. Missing, unreadable or unknown content reads as none.
pub fn previous_entries(home: &Path) -> BTreeMap<String, Entry> {
    let path = editmamei_dir(home).join(PREVIOUS_ENTRIES_FILE);
    let Ok(text) = std::fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    let Ok(file) = serde_json::from_str::<PreviousFile>(&text) else {
        return BTreeMap::new();
    };
    if file.v != 1 {
        return BTreeMap::new();
    }
    file.clients
        .into_iter()
        .filter(|(id, _)| CLIENTS.contains(&id.as_str()))
        .filter_map(|(id, saved)| saved.entry.map(|e| (id, e)))
        .collect()
}

/// `s` as one `sh` word, in single quotes: nothing inside is expanded.
fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// A name `sh` can export.
fn env_name_ok(k: &str) -> bool {
    let mut b = k.bytes();
    b.next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == b'_')
        && b.all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

/// Whether `command` is one of Desktop's own programs: replaying it could run this script again, or a launcher that is
/// gone.
fn desktop_program(command: &str) -> bool {
    let name = command.trim().rsplit(['/', '\\']).next().unwrap_or("");
    ["editmamei-engine", "editmamei-engine.exe", SHIM_NAME].contains(&name.to_lowercase().as_str())
}

/// Whether the script can run `e` exactly: a command that isn't Desktop's own, no NUL anywhere, env names it can export.
fn replayable(e: &Entry) -> bool {
    let no_nul = |s: &str| !s.contains('\0');
    !e.command.trim().is_empty()
        && !desktop_program(&e.command)
        && no_nul(&e.command)
        && e.args.iter().all(|a| no_nul(a))
        && e.env.iter().all(|(k, v)| env_name_ok(k) && no_nul(v))
}

/// The script for `launcher`, falling back to `previous` (by client id).
pub fn shim_text(launcher: &str, previous: &BTreeMap<String, Entry>) -> String {
    let mut s = String::from(
        "#!/bin/sh\n\
         # Written by Editmamei Desktop each time it starts; changes here are lost. The AI apps run this instead of the\n\
         # launcher inside the app, so they still start once the app is moved or removed.\n\
         client=\n\
         if [ \"$1\" = --client ] && [ \"$#\" -ge 2 ]; then\n  client=$2\n  shift 2\nfi\n",
    );
    s.push_str(&format!("launcher={}\n", quote(launcher)));
    s.push_str(
        "if [ -f \"$launcher\" ] && [ -x \"$launcher\" ]; then\n  exec \"$launcher\" \"$@\"\nfi\n",
    );
    s.push_str("# The setup each AI app had before Editmamei Desktop.\ncase $client in\n");
    for (id, e) in previous {
        if !CLIENTS.contains(&id.as_str()) || !replayable(e) {
            continue;
        }
        s.push_str(&format!("  {})\n", quote(id)));
        for (k, v) in &e.env {
            s.push_str(&format!("    {k}={}\n    export {k}\n", quote(v)));
        }
        let mut line = format!("    exec {}", quote(&e.command));
        for a in &e.args {
            line.push(' ');
            line.push_str(&quote(a));
        }
        s.push_str(&line);
        s.push_str("\n    ;;\n");
    }
    s.push_str("esac\n");
    s.push_str(&format!("echo {} >&2\nexit 1\n", quote(GONE_MESSAGE)));
    s
}

#[cfg(unix)]
pub use unix::write_shim;

/// The launcher a shim names (its `launcher='…'` line), or None when the text has no such line.
pub fn stored_launcher(text: &str) -> Option<String> {
    let rest = text.lines().find_map(|l| l.strip_prefix("launcher="))?;
    let inner = rest.strip_prefix('\'')?.strip_suffix('\'')?;
    Some(inner.replace(r"'\''", "'"))
}

/// The shim for this start, and its path. On macOS (`mac`), a copy running from somewhere that goes away
/// (`util::transient_mac_launcher`) never writes its own launcher into it. The shim keeps its launcher only when that
/// one is itself good; one naming a place that goes away (an older build wrote it, or the file was changed) is
/// rewritten with no launcher, so the AI apps get their earlier setup or the message. The path is None when there is
/// no shim yet.
pub fn refresh(home: &Path, launcher: &str, mac: bool) -> Result<Option<PathBuf>, String> {
    if mac && crate::util::transient_mac_launcher(launcher) {
        let shim = shim_path(home);
        let Ok(meta) = std::fs::symlink_metadata(&shim) else {
            return Ok(None);
        };
        let kept = meta
            .is_file()
            .then(|| std::fs::read_to_string(&shim).ok())
            .flatten()
            .and_then(|t| stored_launcher(&t))
            .is_some_and(|l| !l.is_empty() && !crate::util::transient_mac_launcher(&l));
        if kept {
            return Ok(Some(shim));
        }
        return write_shim(home, "").map(Some);
    }
    write_shim(home, launcher).map(Some)
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};

    /// This process's user.
    fn my_uid() -> u32 {
        // SAFETY: geteuid has no preconditions and cannot fail.
        unsafe { libc::geteuid() }
    }

    /// Refuses a link, anything not a folder, or a folder that is not `uid`'s.
    pub(super) fn check_dir(meta: &std::fs::Metadata, uid: u32) -> Result<(), &'static str> {
        if meta.file_type().is_symlink() {
            return Err("is a link");
        }
        if !meta.is_dir() {
            return Err("is not a folder");
        }
        if meta.uid() != uid {
            return Err("belongs to another user");
        }
        Ok(())
    }

    /// Refuses a link, anything not a plain file, or a file that is not `uid`'s.
    pub(super) fn check_file(meta: &std::fs::Metadata, uid: u32) -> Result<(), &'static str> {
        if meta.file_type().is_symlink() {
            return Err("is a link");
        }
        if !meta.is_file() {
            return Err("is not a file");
        }
        if meta.uid() != uid {
            return Err("belongs to another user");
        }
        Ok(())
    }

    /// `dir`, made 0700 when missing and set to 0700 when it is already this user's own folder.
    fn private_dir(dir: &Path, uid: u32) -> Result<(), String> {
        match std::fs::symlink_metadata(dir) {
            Ok(meta) => {
                check_dir(&meta, uid).map_err(|why| format!("{} {why}", dir.display()))?;
                if meta.mode() & 0o777 != 0o700 {
                    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
                        .map_err(|e| format!("{}: {e}", dir.display()))?;
                }
                Ok(())
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(dir)
                .map_err(|e| format!("{}: {e}", dir.display())),
            Err(e) => Err(format!("{}: {e}", dir.display())),
        }
    }

    /// Writes the shim for `launcher` under `home` and returns its path. Leaves an identical shim as it is. Refuses
    /// (and changes nothing) when the folder or the shim is a link or someone else's.
    pub fn write_shim(home: &Path, launcher: &str) -> Result<PathBuf, String> {
        write_shim_as(home, launcher, my_uid())
    }

    pub(super) fn write_shim_as(home: &Path, launcher: &str, uid: u32) -> Result<PathBuf, String> {
        let bin = editmamei_dir(home).join("bin");
        private_dir(&bin, uid)?;
        let target = bin.join(SHIM_NAME);
        let text = shim_text(launcher, &previous_entries(home));
        match std::fs::symlink_metadata(&target) {
            Ok(meta) => {
                check_file(&meta, uid).map_err(|why| format!("{} {why}", target.display()))?;
                let same = std::fs::read(&target).is_ok_and(|old| old == text.as_bytes());
                if same && meta.mode() & 0o777 == 0o700 {
                    return Ok(target);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("{}: {e}", target.display())),
        }
        let tmp = bin.join(format!(".{SHIM_NAME}.{}.tmp", std::process::id()));
        // A leftover from a run that died: removing it removes a link itself, never what it points at.
        let _ = std::fs::remove_file(&tmp);
        let written = (|| -> std::io::Result<()> {
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o700)
                .custom_flags(libc::O_NOFOLLOW)
                .open(&tmp)?;
            f.set_permissions(std::fs::Permissions::from_mode(0o700))?;
            f.write_all(text.as_bytes())?;
            f.sync_all()?;
            std::fs::rename(&tmp, &target)
        })();
        if let Err(e) = written {
            let _ = std::fs::remove_file(&tmp);
            return Err(format!("{}: {e}", target.display()));
        }
        Ok(target)
    }
}

#[cfg(all(test, unix))]
mod tests;

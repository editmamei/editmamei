//! Photos between this computer and the person's storage in their account: a file is looked at before it goes there, and one that
//! comes is written whole or not at all. Also whether their plan has storage. What the Photos page and the chat ask of the account is
//! in library.rs.

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use super::hash::Parts;
use super::photos;
use super::policy;
use crate::connect::ConnectState;
use crate::files::local_path;

const INCLUDED: &str = "/desktop/included";
const ASK: Duration = Duration::from_secs(30);
const MAX_SAID: usize = 256 * 1024;
/// The most a stored photo can weigh: the web page adds larger ones than this computer can.
pub(super) const MAX_STORED: u64 = 2 * 1024 * 1024 * 1024;
/// The most one request can carry to the account.
const MAX_ADD: u64 = 100 * 1000 * 1000;
/// Someone waits for it, so it is tried again sooner, and less often, than a finished photo.
pub(super) const ADD_AGAIN: [Duration; 2] = if cfg!(test) {
    [Duration::from_millis(300); 2]
} else {
    [Duration::from_secs(2), Duration::from_secs(10)]
};

/// What the person's plan has.
#[derive(Deserialize, Serialize, Clone, PartialEq, Debug, Default)]
pub struct Included {
    pub computer: bool,
    pub storage: bool,
    /// What the account calls the plan, to be shown as it is.
    #[serde(default, deserialize_with = "plan_name")]
    pub plan: Option<String>,
    /// The computer that has remote control, by its name: none has it when that is null. Left out when the account did not say.
    #[serde(
        default,
        deserialize_with = "remote_on",
        skip_serializing_if = "Option::is_none"
    )]
    pub remote_on: Option<Option<String>>,
}

fn remote_on<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::Null => Some(None),
        said => super::place::name(&said).map(Some),
    })
}

/// A short name in plain letters, or none: the rest of the answer counts without it.
fn plan_name<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let plain = |c: char| c.is_ascii_alphanumeric() || c == ' ';
    let name = Value::deserialize(d)?;
    let name = name.as_str().map(str::trim).unwrap_or_default();
    let shown = !name.is_empty() && name.len() <= 24 && name.chars().all(plain);
    Ok(shown.then(|| name.to_string()))
}

pub(super) async fn body(mut res: reqwest::Response, max: usize) -> Option<Vec<u8>> {
    let mut all = Vec::new();
    while let Some(b) = res.chunk().await.ok()? {
        all.extend_from_slice(&b);
        if all.len() > max {
            return None;
        }
    }
    Some(all)
}

pub fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The file the person chose, with the extension of a photo: the one of the photo when they gave none. `name`: what the photo
/// is called.
pub fn target(chosen: PathBuf, name: &str) -> Result<PathBuf, String> {
    let ext = |p: &Path| {
        let e = p.extension().map(|e| e.to_string_lossy().to_lowercase());
        e.filter(|e| policy::is_photo(e))
    };
    if ext(&chosen).is_some() {
        return Ok(chosen);
    }
    let (Some(ext), Some(file)) = (ext(Path::new(name)), chosen.file_name()) else {
        return Err("The photo could not be saved under that name.".into());
    };
    let full = chosen.with_file_name(format!("{}.{ext}", file.to_string_lossy()));
    // They were asked about the name they gave, not about this one.
    if full.symlink_metadata().is_ok() {
        return Err("There is already a file with that name. Choose another.".into());
    }
    Ok(full)
}

/// A file beside the one that is wanted, which takes its place once it is whole. Gone again unless it does.
pub(super) struct Part {
    file: Option<std::fs::File>,
    at: PathBuf,
}

impl Part {
    pub(super) fn beside(to: &Path) -> Result<Self, String> {
        Self::named(to.with_file_name(part_name()?))
    }

    /// For a file in this folder that gets its name at the end.
    pub(super) fn within(dir: &Path) -> Result<Self, String> {
        Self::named(dir.join(part_name()?))
    }

    fn named(at: PathBuf) -> Result<Self, String> {
        let mut options = std::fs::OpenOptions::new();
        let file = options.write(true).create_new(true).open(&at);
        let file = Some(file.map_err(|_| DISK)?);
        Ok(Self { file, at })
    }

    pub(super) fn write(&mut self, b: &[u8]) -> Result<(), String> {
        let file = self.file.as_mut().expect("open until it is done");
        file.write_all(b).map_err(|_| DISK.into())
    }

    pub(super) fn done(mut self, to: &Path) -> Result<(), String> {
        self.close()?;
        std::fs::rename(&self.at, to).map_err(|_| DISK.into())
    }

    /// The same under a name that nothing has, and never over what got that name meanwhile. `free`: such a name, looked for
    /// again each time.
    pub(super) fn done_new<E: From<String>>(
        mut self,
        free: impl Fn() -> Result<PathBuf, E>,
    ) -> Result<PathBuf, E> {
        self.close()?;
        for _ in 0..NAMES {
            let to = free()?;
            match move_new(&self.at, &to) {
                Ok(()) => return Ok(to),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
                Err(_) => break,
            }
        }
        Err(DISK.to_string().into())
    }

    fn close(&mut self) -> Result<(), String> {
        let file = self.file.take().expect("open until it is done");
        // Closed after it: Windows moves no open file.
        file.sync_all().map_err(|_| DISK.into())
    }
}

/// How often a name may be taken at the last moment.
const NAMES: usize = 5;

/// Gives a file this name in its folder, or says that something has it already.
fn move_new(from: &Path, to: &Path) -> std::io::Result<()> {
    match std::fs::hard_link(from, to) {
        Ok(()) => {
            let _ = std::fs::remove_file(from);
            Ok(())
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => Err(e),
        Err(_) => move_to_held(from, to),
    }
}

/// For a disk without links, as many USB sticks and network drives are: an empty file holds the name for a moment.
fn move_to_held(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    drop(options.write(true).create_new(true).open(to)?);
    std::fs::rename(from, to).inspect_err(|_| {
        let _ = std::fs::remove_file(to);
    })
}

fn part_name() -> Result<String, String> {
    Ok(format!("{PART}{}{PART_END}", photos::new_id()?))
}

const PART: &str = ".editmamei-";
const PART_END: &str = ".part";
/// A file that nothing was written to for so long is not arriving any more.
const LEFT: Duration = Duration::from_secs(10 * 60);

/// Removes what an app that ended in the middle left of photos in this folder.
pub(super) fn sweep(dir: &Path, now: SystemTime) {
    for f in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = f.file_name();
        let id = name.to_str().and_then(|n| n.strip_prefix(PART));
        if !id.and_then(|n| n.strip_suffix(PART_END)).is_some_and(is_id) {
            continue;
        }
        // Asked of the file itself: the folder's list can be behind.
        let is_left = std::fs::symlink_metadata(f.path()).is_ok_and(|m| {
            let quiet = m.modified().ok().and_then(|t| now.duration_since(t).ok());
            m.is_file() && quiet.is_some_and(|t| t > LEFT)
        });
        if is_left {
            let _ = std::fs::remove_file(f.path());
        }
    }
}

impl Drop for Part {
    fn drop(&mut self) {
        // Closed first: Windows deletes no open file.
        drop(self.file.take());
        let _ = std::fs::remove_file(&self.at);
    }
}

const DISK: &str =
    "The photo could not be saved there. Choose another place, or make room on the disk.";

/// A file that can go to the account.
pub struct Ready {
    pub(super) name: String,
    pub(super) bytes: Bytes,
    pub(super) hash: String,
}

/// Why a file cannot go to the account.
#[derive(Debug, PartialEq, Clone, Copy)]
pub enum NotReady {
    Kind,
    Large,
    Unread,
}

/// Reads a photo that the person picked, or dropped on the page.
pub fn ready(raw: &str) -> Result<Ready, NotReady> {
    const KIND: NotReady = NotReady::Kind;
    const LARGE: NotReady = NotReady::Large;
    const READ: NotReady = NotReady::Unread;
    let at = local_path(raw).map_err(|_| READ)?;
    let ext = at.extension().map(|e| e.to_string_lossy().to_lowercase());
    let ext = ext.filter(|e| policy::opens(e)).ok_or(KIND)?;
    let size = match std::fs::metadata(&at) {
        Ok(m) if m.is_file() => m.len(),
        _ => return Err(READ),
    };
    if size > MAX_ADD {
        return Err(LARGE);
    }
    // Only this app's own folder needs it. A photo that another cloud keeps online comes when it is read.
    super::folder::bring(&at);
    let mut bytes = Vec::with_capacity(size as usize + 1);
    let file = std::fs::File::open(&at).map_err(|_| READ)?;
    // Nothing larger is read whole, also when it grows meanwhile.
    file.take(MAX_ADD + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| READ)?;
    if bytes.len() as u64 > MAX_ADD {
        return Err(LARGE);
    }
    if !photos::is_photo(&ext, &bytes) {
        return Err(KIND);
    }
    let mut parts = Parts::default();
    parts.add(&bytes);
    Ok(Ready {
        name: at
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        bytes: bytes.into(),
        hash: parts.done(),
    })
}

/// Asked with the person's sign-in to the app itself, since a computer that is in no account has nothing to sign with. None
/// when it could not be asked.
pub async fn included(connect: &ConnectState) -> Option<Included> {
    let account = connect.sign_in();
    // A keychain that could not be read is no answer.
    if !connect.linked()? {
        return Some(Included::default());
    }
    let mut token = account.access_token().await.ok()?;
    let mut again = false;
    let said = loop {
        let ask = connect.request(reqwest::Method::GET, INCLUDED);
        let res = ask.bearer_auth(&token).timeout(ASK).send().await.ok()?;
        match res.status().as_u16() {
            200 => {
                let said: Value = serde_json::from_slice(&body(res, MAX_SAID).await?).ok()?;
                break serde_json::from_value(said).ok()?;
            }
            401 if !again => token = account.refresh(&token).await.ok()?,
            // A server that has nothing of this.
            404 => break Included::default(),
            _ => return None,
        }
        again = true;
    };
    // The plan of the person who asked says nothing about whoever is signed in now.
    (!account.is_over()).then_some(said)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connect::tests::{changing_hands, fake, linked, unlinked, unreadable};
    use serde_json::json;

    const JPEG: &[u8] = b"\xff\xd8\xff\xe0 the bytes of a photo";

    #[test]
    fn a_saved_photo_always_ends_in_the_extension_of_one() {
        let dir = std::env::temp_dir().join(format!("editmamei-target-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let at =
            |n: &str| target(dir.join(n), "Beach.NEF").map(|p| p.file_name().unwrap().to_owned());
        assert_eq!(at("a.jpeg").unwrap(), "a.jpeg");
        assert_eq!(at("a").unwrap(), "a.nef");
        assert_eq!(at("a.exe").unwrap(), "a.exe.nef");
        assert!(target(dir.join("a"), "Beach.exe").is_err());
        // A file that nobody was asked about stays.
        std::fs::write(dir.join("b.nef"), b"x").unwrap();
        assert!(at("b").is_err());
        assert!(at("b.nef").is_ok());
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(policy::photo_file_name("a/b:c.JPG").unwrap(), "a_b_c.jpg");
        assert_eq!(policy::photo_file_name("con.jpg").unwrap(), "_con.jpg");
        assert_eq!(policy::photo_file_name("con.a.jpg").unwrap(), "_con.a.jpg");
        assert_eq!(policy::photo_file_name("run.exe"), None);
    }

    #[test]
    fn a_disk_without_links_never_loses_a_file_to_a_photo_either() {
        let dir = std::env::temp_dir().join(format!("editmamei-held-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for moves in [move_new, move_to_held] {
            let (from, to) = (dir.join("new.part"), dir.join("a.jpg"));
            std::fs::write(&from, JPEG).unwrap();
            std::fs::write(&to, b"theirs").unwrap();
            let no = moves(&from, &to).unwrap_err();
            assert_eq!(no.kind(), ErrorKind::AlreadyExists);
            assert_eq!(std::fs::read(&to).unwrap(), b"theirs");
            std::fs::remove_file(&to).unwrap();
            moves(&from, &to).unwrap();
            assert_eq!(std::fs::read(&to).unwrap(), JPEG);
            assert!(!from.exists());
            // Nothing to move leaves nothing in its name.
            std::fs::remove_file(&to).unwrap();
            assert!(moves(&from, &to).is_err());
            assert!(!to.exists());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn file(dir: &Path, name: &str, bytes: &[u8]) -> String {
        let at = dir.join(name);
        std::fs::write(&at, bytes).unwrap();
        at.to_string_lossy().into_owned()
    }

    #[test]
    fn only_a_photo_of_a_size_that_can_be_sent_is_read() {
        let dir = std::env::temp_dir().join(format!("editmamei-ready-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let no = |raw: &str| ready(raw).err().expect("it is refused");
        assert_eq!(no(&file(&dir, "a.txt", JPEG)), NotReady::Kind);
        assert_eq!(
            no(&file(&dir, "a.jpg", b"not a photo at all")),
            NotReady::Kind
        );
        assert_eq!(no(&file(&dir, "a.cr3", JPEG)), NotReady::Kind);
        assert_eq!(
            no(&dir.join("gone.jpg").to_string_lossy()),
            NotReady::Unread
        );
        std::fs::create_dir_all(dir.join("folder.jpg")).unwrap();
        assert_eq!(
            no(&dir.join("folder.jpg").to_string_lossy()),
            NotReady::Unread
        );
        let large = file(&dir, "large.jpg", JPEG);
        let f = std::fs::OpenOptions::new()
            .write(true)
            .open(&large)
            .unwrap();
        f.set_len(MAX_ADD).unwrap();
        assert!(ready(&large).is_ok());
        f.set_len(MAX_ADD + 1).unwrap();
        assert_eq!(no(&large), NotReady::Large);
        drop(f);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_id_is_the_only_thing_of_the_windows_in_an_address() {
        let id = "0123456789abcdef0123456789abcdef";
        assert!(is_id(id));
        for bad in ["", "../folder", &id[..16], &id.to_uppercase()] {
            assert!(!is_id(bad), "{bad}");
        }
    }

    #[tokio::test]
    async fn the_plan_of_the_next_person_is_not_the_answer_for_the_one_before() {
        // The question is refused while the other person signs in, or the answer still comes.
        for takes in ["theirs", "mine"] {
            let f = fake().await;
            let app = changing_hands(&f, takes);
            let plan = json!({ "computer": true, "storage": true });
            f.state.lock().unwrap().included = Some((200, plan));
            assert_eq!(included(&app).await, None);
            // Asked for them, it is theirs.
            f.state.lock().unwrap().access = "theirs".into();
            assert!(included(&app).await.unwrap().storage);
        }
    }

    #[tokio::test]
    async fn what_the_plan_has_is_asked_with_the_sign_in_of_the_app() {
        let nothing = Some(Included::default());
        let f = fake().await;
        assert_eq!(included(&unlinked(&f).0).await, nothing);
        // No answer is not a plan without them.
        assert_eq!(included(&unreadable(&f)).await, None);
        let (app, _) = linked(&f).await;
        // A server that has nothing of this.
        assert_eq!(included(&app).await, nothing);
        let say = |status, v| f.state.lock().unwrap().included = Some((status, v));
        say(200, json!({ "computer": true, "storage": false }));
        let computer = Some(Included {
            computer: true,
            storage: false,
            plan: None,
            remote_on: None,
        });
        assert_eq!(included(&app).await, computer);
        for (said, is) in [
            (json!("Sample PC"), Some(Some("Sample PC".to_string()))),
            (Value::Null, Some(None)),
            (json!(""), None),
            (json!(7), None),
        ] {
            say(
                200,
                json!({ "computer": true, "storage": false, "remote_on": said }),
            );
            let has = included(&app).await.unwrap();
            assert_eq!(has.remote_on, is);
            // The window tells "none" from "not said" too.
            let shown = serde_json::to_value(&has).unwrap();
            assert_eq!(shown.get("remote_on"), is.map(|n| json!(n)).as_ref());
        }
        for (name, plan) in [
            (json!("Sample Plan 2"), Some("Sample Plan 2")),
            (json!(" Sample "), Some("Sample")),
            (json!("a".repeat(24)), Some("aaaaaaaaaaaaaaaaaaaaaaaa")),
            (json!("a".repeat(25)), None),
            (json!("<b>Sample</b>"), None),
            (json!("  "), None),
            (json!(7), None),
            (json!(null), None),
        ] {
            say(
                200,
                json!({ "computer": true, "storage": false, "plan": name }),
            );
            assert_eq!(
                included(&app).await.unwrap().plan.as_deref(),
                plan,
                "{name}"
            );
        }
        say(200, json!({ "computer": true, "storage": false }));
        // A sign-in that is refused is renewed once.
        f.state.lock().unwrap().access = "another".into();
        assert_eq!(included(&app).await, computer);
        // Not known is not a no.
        say(503, json!({}));
        assert_eq!(included(&app).await, None);
        say(200, json!({ "computer": "yes" }));
        assert_eq!(included(&app).await, None);
    }
}

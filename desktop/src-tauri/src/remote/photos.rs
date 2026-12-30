//! Photos between the person's Editmamei account and this computer, straight over TLS and never through the relay. An AI
//! app names a photo by its id and nothing else: this computer asks the account it belongs to, with its own key, so no
//! app can have it fetch from, or send to, anywhere else.
//!
//! What arrives is a new file in one folder inside the one for finished photos, named and typed here: the name is made
//! plain, and the bytes have to be a photo's.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::VecDeque;
use std::convert::Infallible;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::jws::{self, DeviceKey};
use super::{policy, stored};
use crate::connect::ConnectState;
use crate::files::local_path;
use crate::util::now_secs;

/// Inside the folder for finished photos.
const FOLDER: &str = "From my account";
/// The most a photo may weigh, either way.
pub const MAX_BYTES: u64 = 100 * 1024 * 1024;
/// How long sending one may take.
pub const SEND: Duration = Duration::from_secs(15 * 60);
/// How long it waits before each new try at sending.
const SEND_AGAIN: [Duration; 3] = [
    Duration::from_secs(5),
    Duration::from_secs(30),
    Duration::from_secs(120),
];
/// A connection that brings nothing for so long is broken.
pub const STALL: Duration = if cfg!(test) {
    Duration::from_secs(1)
} else {
    Duration::from_secs(45)
};
pub const CUT: &str = "The photo did not arrive whole. Try again.";
const TOO_LARGE: &str = "That photo is too large to copy to this computer.";
/// The most a refusal may weigh.
const MAX_REFUSAL: usize = 64 * 1024;
pub const NOT_IN: &str = "This computer is not in the account any more.";
/// A photo is sent in pieces of this size: small, because one that was begun still goes out after a stop.
const PIECE: usize = 64 * 1024;
pub const UNREACHED: &str = "Editmamei Connect could not be reached.";

/// This computer, as it signs its requests.
pub struct Me<'a> {
    pub connect: &'a ConnectState,
    pub key: &'a DeviceKey,
    pub device: &'a str,
    pub user: &'a str,
}

impl Me<'_> {
    /// One request for one photo.
    fn ask(&self, method: reqwest::Method, id: &str) -> Result<reqwest::RequestBuilder, String> {
        self.ask_at(method, &format!("/desktop/photos/{id}"), "")
    }

    /// One request. What it signs is good for this method and this path only, and once when it changes something. The
    /// names of these headers matter: a server's log leaves out the value of one with "auth" in its name.
    pub fn ask_at(
        &self,
        method: reqwest::Method,
        path: &str,
        query: &str,
    ) -> Result<reqwest::RequestBuilder, String> {
        let claims =
            json!({ "iss": self.device, "sub": self.user, "htm": method.as_str(), "htu": path });
        let proof = self
            .key
            .sign(jws::PHOTO, &self.connect.origin(), claims, now_secs())?;
        Ok(self
            .connect
            .request(method, &format!("{path}{query}"))
            .header("x-computer-auth", proof))
    }

    /// Copies a photo of the account into `output`'s own folder for them. The new file.
    pub async fn get(&self, id: &str, output: &Path) -> Result<PathBuf, String> {
        let dir = folder(output)?;
        self.get_into(id, &dir, MAX_BYTES).await.map_err(|no| match no {
            No::Refused(404) => "That photo is not in the account any more. It may have been deleted, or kept for 24 hours only: ask the person to add it again.".into(),
            No::Refused(s) => refused(s),
            No::Said(why) => why,
        })
    }

    /// The bytes of a photo as they come, and how many there will be.
    pub async fn begin(&self, id: &str, max: u64) -> Result<(reqwest::Response, u64), No> {
        let ask = self.ask(reqwest::Method::GET, id)?;
        let res = tokio::time::timeout(STALL, ask.send()).await;
        let res = res
            .ok()
            .and_then(Result::ok)
            .ok_or_else(|| UNREACHED.to_string())?;
        if res.status().as_u16() != 200 {
            return Err(refusal(res).await);
        }
        let len = res
            .content_length()
            .ok_or_else(|| "The account did not say how large the photo is.".to_string())?;
        if len > max {
            return Err(No::Said(TOO_LARGE.into()));
        }
        Ok((res, len))
    }

    /// Copies a photo of the account into this folder, which has to be a real one, under a name that is free there.
    pub async fn get_into(&self, id: &str, dir: &Path, max: u64) -> Result<PathBuf, No> {
        let (res, len) = self.begin(id, max).await?;
        let name = name_in(&res);
        arrive(res, &name, len, dir, max).await
    }

    /// Sends a finished photo to the account under `id`, trying again when the way there is broken. The same id each
    /// time, so it is one photo there however often it arrives. `from`: the photo of the account it was made from.
    pub async fn put(&self, id: &str, file: &Path, from: Option<&str>) -> Result<Kept, String> {
        again(&SEND_AGAIN, || self.put_once(id, file, from)).await
    }

    /// Why it did not work, and whether trying again is no use.
    async fn put_once(
        &self,
        id: &str,
        file: &Path,
        from: Option<&str>,
    ) -> Result<Kept, (String, bool)> {
        let gone = |_| ("The file could not be read.".to_string(), true);
        let name = file
            .file_name()
            .map(|n| encoded(&n.to_string_lossy()))
            .unwrap_or_default();
        if std::fs::metadata(file).map_err(gone)?.len() > MAX_BYTES {
            return Err(("It is too large to send.".into(), true));
        }
        let bytes = std::fs::read(file).map_err(gone)?;
        let mut ask = self
            .ask(reqwest::Method::PUT, id)
            .map_err(|e| (e, true))?
            .header("x-auth-filename", name);
        if let Some(from) = from {
            ask = ask.header("x-made-from", from);
        }
        let res = carrying(ask.timeout(SEND), bytes.into())
            .send()
            .await
            .map_err(|_| (UNREACHED.to_string(), false))?;
        match res.status().as_u16() {
            200 | 201 => {
                // It is there: an answer that cannot be read only leaves out how long.
                let said: serde_json::Value = res.json().await.unwrap_or_default();
                Ok(if said["storage_full"] == true {
                    Kept::StorageFull
                } else {
                    Kept::There
                })
            }
            // Cut off on the way, still arriving, too many at once, or not there just now.
            s @ (400 | 409 | 429 | 500..) => Err((refused(s), false)),
            413 => Err((
                "The account has no room for it now, or it is too large.".into(),
                true,
            )),
            415 => Err(("The account does not take that kind of file.".into(), true)),
            _ => Err((refusal(res).await.text(), true)),
        }
    }
}

/// Sends these bytes with it, a piece at a time. What the HTTP client has been given it sends to the end, also when nobody
/// waits for the request any more, so a photo given whole could not be stopped.
pub fn carrying(ask: reqwest::RequestBuilder, bytes: bytes::Bytes) -> reqwest::RequestBuilder {
    let size = bytes.len();
    let pieces = (0..size)
        .step_by(PIECE)
        .map(move |at| Ok::<_, Infallible>(bytes.slice(at..size.min(at + PIECE))));
    ask.header(reqwest::header::CONTENT_LENGTH, size)
        .body(reqwest::Body::wrap_stream(futures_util::stream::iter(
            pieces,
        )))
}

/// What the account calls the photo that it sends.
pub fn name_in(res: &reqwest::Response) -> String {
    let name = res.headers().get("x-upload-filename");
    let name = name.and_then(|v| v.to_str().ok()).map(decoded);
    name.unwrap_or_default()
}

/// Writes a photo that is coming, of `len` bytes, into this folder under a name that is free there.
pub async fn arrive(
    mut res: reqwest::Response,
    name: &str,
    len: u64,
    dir: &Path,
    max: u64,
) -> Result<PathBuf, No> {
    let mut head = Vec::new();
    while head.len() < 16 {
        match piece(&mut res).await? {
            Some(b) => head.extend_from_slice(&b),
            None => break,
        }
    }
    let mut file = New::create(dir, name, &head, max)?;
    file.write(&head)?;
    while let Some(b) = piece(&mut res).await? {
        file.write(&b)?;
    }
    if file.size != len {
        return Err(No::Said(CUT.into()));
    }
    Ok(file.done()?)
}

/// The next bytes of a photo that is arriving, or None at its end.
pub async fn piece(res: &mut reqwest::Response) -> Result<Option<bytes::Bytes>, String> {
    let next = tokio::time::timeout(STALL, res.chunk()).await;
    next.ok().and_then(Result::ok).ok_or_else(|| CUT.into())
}

/// Tries until it works, is no use any more, or the waits are used up. An error says why, and whether trying again is no use.
pub async fn again<T, F>(waits: &[Duration], mut one: impl FnMut() -> F) -> Result<T, String>
where
    F: Future<Output = Result<T, (String, bool)>>,
{
    let mut waits = waits.iter();
    loop {
        let (why, last) = match one().await {
            Ok(done) => return Ok(done),
            Err(x) => x,
        };
        let Some(wait) = waits.next().filter(|_| !last) else {
            return Err(why);
        };
        tokio::time::sleep(*wait).await;
    }
}

/// Why a photo of the account did not come.
#[derive(Debug, PartialEq)]
pub enum No {
    /// The account's answer.
    Refused(u16),
    /// Anything else, as a sentence.
    Said(String),
}

impl No {
    pub fn text(self) -> String {
        match self {
            Self::Refused(s) => refused(s),
            Self::Said(why) => why,
        }
    }
}

/// Whether the account says that it does not have this computer, as against one whose proof it could not check.
pub fn is_out(status: u16, said: &Value) -> bool {
    status == 401 && said["error"] == "unknown_computer"
}

/// Why the account refused what this computer asked for.
pub async fn refusal(res: reqwest::Response) -> No {
    let status = res.status().as_u16();
    if status == 401 {
        let said = tokio::time::timeout(STALL, stored::body(res, MAX_REFUSAL)).await;
        let said = said.ok().flatten();
        let said = said.and_then(|b| serde_json::from_slice(&b).ok());
        if is_out(status, &said.unwrap_or_default()) {
            return No::Said(NOT_IN.into());
        }
    }
    No::Refused(status)
}

impl From<String> for No {
    fn from(why: String) -> Self {
        Self::Said(why)
    }
}

/// Where a photo that was sent is now.
#[derive(Debug, PartialEq)]
pub enum Kept {
    There,
    /// For 24 hours only: the person's photo storage has no room for it.
    StorageFull,
}

/// What a 403 says where the request was about the photos in storage.
pub const NO_STORAGE: &str =
    "Your Editmamei plan does not include cloud photos now. Nothing on this computer was deleted.";

pub fn refused(status: u16) -> String {
    match status {
        401 => "The account did not accept this computer. Check that its clock is right.".into(),
        403 => {
            "Remote control comes with Editmamei Pro, which the account does not have now.".into()
        }
        429 => "Too many photos at once. Wait a minute, then try again.".into(),
        _ => "Editmamei Connect did not answer as expected. Try again.".into(),
    }
}

/// The folder for what arrives: a real one, not a link to somewhere else.
fn folder(output: &Path) -> Result<PathBuf, String> {
    const NO: &str = "The folder for photos from the account could not be made on this computer.";
    let real = |p: &Path| local_path(&p.to_string_lossy()).map_err(|_| NO.to_string());
    if real(output)? != output {
        return Err("The output folder on this computer has moved.".into());
    }
    let dir = output.join(FOLDER);
    match std::fs::create_dir(&dir) {
        Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return Err(NO.into()),
        _ => {}
    }
    let there = real(&dir)?;
    // Windows gives the name as it is on the disk, whatever its capitals.
    let same = there.parent() == Some(output)
        && there
            .file_name()
            .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(FOLDER));
    if !same || !there.is_dir() {
        return Err(NO.into());
    }
    Ok(there)
}

/// The kinds of HEIF that hold a photo as phones and cameras write it. AVIF is not one.
const HEIF: [&[u8; 4]; 6] = [b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1"];

/// The extensions a photo's first bytes allow, the usual one first.
fn kinds(head: &[u8]) -> Option<&'static [&'static str]> {
    let at = |i: usize, s: &[u8]| head.get(i..i + s.len()) == Some(s);
    if at(0, &[0xff, 0xd8, 0xff]) {
        Some(&["jpg", "jpeg"])
    } else if at(0, b"\x89PNG\r\n\x1a\n") {
        Some(&["png"])
    } else if at(0, b"RIFF") && at(8, b"WEBP") {
        Some(&["webp"])
    } else if at(0, b"II*\0") || at(0, b"MM\0*") {
        Some(&["tif", "tiff"])
    } else if at(0, b"8BPS\0\x01") {
        Some(&["psd"])
    } else if at(4, b"ftyp") && HEIF.iter().any(|b| at(8, *b)) {
        Some(&["heic", "heif", "hif"])
    } else {
        None
    }
}

/// Whether a file with this extension begins as a photo of that kind does.
pub fn is_photo(ext: &str, head: &[u8]) -> bool {
    if policy::is_raw(ext) {
        raw_kind(ext, head)
    } else {
        kinds(head).is_some()
    }
}

/// Whether these are the first bytes of a raw file with this extension, as its camera family writes them.
fn raw_kind(ext: &str, head: &[u8]) -> bool {
    let at = |i: usize, s: &[u8]| head.get(i..i + s.len()) == Some(s);
    let tiff = at(0, b"II*\0") || at(0, b"MM\0*");
    match ext {
        "cr3" => at(4, b"ftypcrx "),
        "raf" => at(0, b"FUJIFILMCCD-RAW"),
        "orf" => at(0, b"IIRO") || at(0, b"IIRS") || at(0, b"MMOR"),
        "rw2" => at(0, b"IIU\0"),
        "rwl" => at(0, b"IIU\0") || tiff,
        "crw" => at(0, b"II\x1a\0") && at(6, b"HEAPCCDR"),
        "mrw" => at(0, b"\0MRM"),
        _ => tiff,
    }
}

/// A file that is arriving. Gone again unless it is `done`.
struct New {
    file: Option<std::fs::File>,
    at: PathBuf,
    size: u64,
    max: u64,
    whole: bool,
}

impl New {
    /// `name`: what the account calls it. Its kind goes by its first bytes.
    fn create(dir: &Path, name: &str, head: &[u8], max: u64) -> Result<Self, String> {
        const KIND: &str = "That photo is of a kind that cannot be opened on this computer. JPEG, PNG, WebP, TIFF, HEIC, PSD and most raw camera files can.";
        let ext = name
            .rsplit_once('.')
            .map(|(_, e)| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !ext.is_empty() && !policy::opens(&ext) {
            return Err(KIND.into());
        }
        // Most raw files begin as a TIFF does: only the name tells them apart.
        let ext = if policy::is_raw(&ext) {
            raw_kind(&ext, head).then_some(ext.as_str()).ok_or(KIND)?
        } else {
            let kinds = kinds(head).ok_or(KIND)?;
            kinds.iter().find(|k| **k == ext).unwrap_or(&kinds[0])
        };
        const NO: &str = "The photo could not be saved on this computer.";
        for _ in 0..3 {
            let at = policy::free_file(name, ext, dir).ok_or(NO)?;
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            match options.open(&at) {
                Ok(f) => {
                    return Ok(Self {
                        file: Some(f),
                        at,
                        size: 0,
                        max,
                        whole: false,
                    });
                }
                // Someone else took the name in between.
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(_) => return Err(NO.into()),
            }
        }
        Err(NO.into())
    }

    fn write(&mut self, b: &[u8]) -> Result<(), String> {
        self.size += b.len() as u64;
        if self.size > self.max {
            return Err(TOO_LARGE.into());
        }
        let file = self.file.as_mut().expect("open until it is done");
        file.write_all(b)
            .map_err(|_| "The photo could not be saved: the disk may be full.".to_string())
    }

    fn done(mut self) -> Result<PathBuf, String> {
        let file = self.file.take().expect("open until it is done");
        file.sync_all()
            .map_err(|_| "The photo could not be saved: the disk may be full.".to_string())?;
        self.whole = true;
        Ok(self.at.clone())
    }
}

impl Drop for New {
    fn drop(&mut self) {
        // Closed first: Windows deletes no open file.
        drop(self.file.take());
        if !self.whole {
            let _ = std::fs::remove_file(&self.at);
        }
    }
}

/// An id for a photo that this computer sends: 32 hex digits, as every stored photo has, drawn here.
pub fn new_id() -> Result<String, String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|_| "The system could not make a random value.".to_string())?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

pub fn encoded(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

fn decoded(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%')
            .then(|| s.get(i + 1..i + 3))
            .flatten()
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        out.push(hex.unwrap_or(b[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Which files on this computer are photos of the account, or were made from one: what a finished photo goes back to.
/// Kept in a small file of the app's own, so it is still known after a restart.
#[derive(Default)]
pub struct Origins {
    all: Option<VecDeque<Origin>>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Origin {
    file: PathBuf,
    /// The photo of the account.
    id: String,
    /// It is that photo itself, as it arrived.
    #[serde(default)]
    itself: bool,
}

/// The oldest go first.
const MAX_ORIGINS: usize = 1000;

impl Origins {
    fn read(&mut self, own: &Path) -> &mut VecDeque<Origin> {
        self.all.get_or_insert_with(|| {
            std::fs::read(own)
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default()
        })
    }

    /// The photo of the account that `file` is, or was made from.
    pub fn of(&mut self, own: &Path, file: &Path) -> Option<String> {
        let all = self.read(own);
        all.iter().find(|o| o.file == file).map(|o| o.id.clone())
    }

    /// Where photo `id` was copied to, if it is still there.
    pub fn copy(&mut self, own: &Path, id: &str) -> Option<PathBuf> {
        let all = self.read(own);
        let o = all.iter().find(|o| o.itself && o.id == id)?;
        o.file.is_file().then(|| o.file.clone())
    }

    pub fn add(&mut self, own: &Path, file: &Path, id: &str, itself: bool) {
        let all = self.read(own);
        all.retain(|o| o.file != file);
        all.push_front(Origin {
            file: file.into(),
            id: id.into(),
            itself,
        });
        all.truncate(MAX_ORIGINS);
        // A disk that takes nothing does not stop the work: until the app ends, they are known here.
        let _ = super::activity::write_own(own, all);
    }
}

#[cfg(test)]
#[path = "photos_tests.rs"]
pub(super) mod tests;

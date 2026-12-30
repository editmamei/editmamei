//! What the person keeps in their account, for the window to show: the list, the small pictures, and whether their plan has
//! any of it. A photo also comes and goes from here: a copy to open where there is no photo folder, a copy where the person
//! wants one, and a photo they add.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use super::hash::Parts;
use super::photos::{self, CUT, Me, NO_STORAGE, No, UNREACHED, refusal, refused};
use super::policy;
use crate::connect::ConnectState;
use crate::files::local_path;

const PATH: &str = "/desktop/photos";
const INCLUDED: &str = "/desktop/included";
const ASK: Duration = Duration::from_secs(30);
/// Photos on one page of the list.
const PAGE: usize = 48;
const MAX_PAGE: usize = 1024 * 1024;
const MAX_SMALL: usize = 256 * 1024;
/// The most a photo may weigh to be fetched only for a small picture of it, as on the web page.
const MAX_DRAWN: u64 = 40 * 1000 * 1000;
/// The most a stored photo can weigh: the web page adds larger ones than this computer can.
const MAX_STORED: u64 = 2 * 1024 * 1024 * 1024;
/// The most one request can carry to the account.
const MAX_ADD: u64 = 100 * 1000 * 1000;
/// Someone waits for it, so it is tried again sooner, and less often, than a finished photo.
const ADD_AGAIN: [Duration; 2] = [Duration::from_secs(2), Duration::from_secs(10)];

#[derive(Deserialize, Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct Photo {
    pub id: String,
    pub name: String,
    pub bytes: u64,
    /// The photo it is an edited version of.
    pub original: Option<String>,
    /// Milliseconds since 1970.
    pub added_at: i64,
    /// It has a small picture.
    pub small: bool,
    /// The folder of its album, when it is in the photo folder on this computer.
    #[serde(skip_deserializing)]
    pub album: Option<String>,
    /// It is in the photo folder on this computer.
    #[serde(skip_deserializing)]
    pub here: bool,
}

/// One page, newest first.
#[derive(Deserialize, Serialize, Clone, PartialEq, Debug)]
pub struct Page {
    /// Their plan has storage, or there are photos in it.
    pub storage: bool,
    pub photos: Vec<Photo>,
    pub next: Option<String>,
}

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

/// Letters, digits and a few signs: the only thing of the window's that is ever put into an address.
fn is_cursor(c: &str) -> bool {
    let plain = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
    !c.is_empty() && c.len() <= 200 && c.bytes().all(plain)
}

pub fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

async fn get(me: &Me<'_>, path: &str, query: &str, max: usize) -> Result<Vec<u8>, String> {
    let res = me
        .ask_at(reqwest::Method::GET, path, query)?
        .timeout(ASK)
        .send()
        .await
        .map_err(|_| UNREACHED.to_string())?;
    match res.status().as_u16() {
        200 => body(res, max).await.ok_or_else(|| UNREACHED.into()),
        403 => Err(NO_STORAGE.into()),
        _ => Err(refusal(res).await.text()),
    }
}

pub async fn page(me: &Me<'_>, after: Option<&str>) -> Result<Page, String> {
    let query = match after {
        None => format!("?limit={PAGE}"),
        Some(c) if is_cursor(c) => format!("?limit={PAGE}&cursor={c}"),
        Some(_) => return Err("There is no such page.".into()),
    };
    let bytes = get(me, PATH, &query, MAX_PAGE).await?;
    let mut page: Page = serde_json::from_slice(&bytes)
        .map_err(|_| "Editmamei Connect did not answer as expected.")?;
    page.photos.retain(|p| is_id(&p.id));
    Ok(page)
}

const JPEG_URL: &str = "data:image/jpeg;base64,";

/// The small picture of a photo, as an address the window can draw.
pub async fn small(me: &Me<'_>, id: &str) -> Result<String, String> {
    const NONE: &str = "That photo has no small picture.";
    if !is_id(id) {
        return Err(NONE.into());
    }
    let jpeg = get(me, &format!("{PATH}/{id}/small"), "", MAX_SMALL).await?;
    if !jpeg.starts_with(&[0xff, 0xd8, 0xff]) {
        return Err(NONE.into());
    }
    Ok(format!("{JPEG_URL}{}", STANDARD.encode(jpeg)))
}

/// A whole photo, for the window to draw a small picture of: the account has none of it.
pub async fn whole(me: &Me<'_>, id: &str) -> Result<Vec<u8>, String> {
    if !is_id(id) {
        return Err(why(No::Refused(404)));
    }
    let (mut res, len) = me.begin(id, MAX_DRAWN).await.map_err(why)?;
    let mut all = Vec::with_capacity(len as usize);
    while let Some(b) = photos::piece(&mut res).await? {
        all.extend_from_slice(&b);
        if all.len() as u64 > len {
            break;
        }
    }
    if all.len() as u64 != len {
        return Err(CUT.into());
    }
    Ok(all)
}

/// Gives the account the small picture that the window drew of a photo. One that is there already stays. False: the account takes
/// none from this computer now, of any photo.
pub async fn draw(me: &Me<'_>, id: &str, picture: &str) -> Result<bool, String> {
    const NOT: &str = "That is not a small picture of a photo.";
    let jpeg = picture
        .strip_prefix(JPEG_URL)
        .filter(|b| b.len() <= MAX_SMALL.div_ceil(3) * 4)
        .and_then(|b| STANDARD.decode(b).ok())
        .filter(|b| b.len() <= MAX_SMALL && b.starts_with(&[0xff, 0xd8, 0xff]));
    let (Some(jpeg), true) = (jpeg, is_id(id)) else {
        return Err(NOT.into());
    };
    let ask = me.ask_at(reqwest::Method::PUT, &format!("{PATH}/{id}/small"), "")?;
    let res = photos::carrying(ask.timeout(ASK), jpeg.into())
        .send()
        .await
        .map_err(|_| UNREACHED.to_string())?;
    match res.status().as_u16() {
        200 => Ok(true),
        403 | 405 => Ok(false),
        _ => Err(why(refusal(res).await)),
    }
}

fn why(no: No) -> String {
    match no {
        No::Refused(403) => NO_STORAGE.into(),
        No::Refused(404) => "That photo is not in your account any more.".into(),
        no => no.text(),
    }
}

/// A copy of a photo in this folder, to be opened. It has to be of a kind that opens here.
pub async fn copy(me: &Me<'_>, id: &str, dir: &Path) -> Result<PathBuf, String> {
    if !is_id(id) {
        return Err(why(No::Refused(404)));
    }
    me.get_into(id, dir, MAX_STORED).await.map_err(why)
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
struct Part {
    file: Option<std::fs::File>,
    at: PathBuf,
}

impl Part {
    fn beside(to: &Path) -> Result<Self, String> {
        let at = to.with_file_name(format!(".editmamei-{}.part", photos::new_id()?));
        let mut options = std::fs::OpenOptions::new();
        let file = options.write(true).create_new(true).open(&at);
        let file = Some(file.map_err(|_| DISK)?);
        Ok(Self { file, at })
    }

    fn write(&mut self, b: &[u8]) -> Result<(), String> {
        let file = self.file.as_mut().expect("open until it is done");
        file.write_all(b).map_err(|_| DISK.into())
    }

    fn done(mut self, to: &Path) -> Result<(), String> {
        let file = self.file.take().expect("open until it is done");
        file.sync_all().map_err(|_| DISK)?;
        // Closed first: Windows moves no open file.
        drop(file);
        std::fs::rename(&self.at, to).map_err(|_| DISK.into())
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

/// Saves a photo as this file, whatever kind it is, and in place of what is there. That stays as it is until the photo is whole.
pub async fn save(me: &Me<'_>, id: &str, to: &Path) -> Result<(), String> {
    if !is_id(id) {
        return Err(why(No::Refused(404)));
    }
    let (mut res, len) = me.begin(id, MAX_STORED).await.map_err(why)?;
    let mut part = Part::beside(to)?;
    let mut size = 0;
    while let Some(b) = photos::piece(&mut res).await? {
        size += b.len() as u64;
        part.write(&b)?;
    }
    if size != len {
        return Err(CUT.into());
    }
    part.done(to)
}

/// A file that can go to the account.
pub struct Ready {
    name: String,
    bytes: Bytes,
    hash: String,
}

/// Reads a photo that the person picked or dropped on the page.
pub fn ready(raw: &str) -> Result<Ready, String> {
    const KIND: &str = "It is not a kind of photo that can be added. JPEG, PNG, WebP, TIFF, HEIC, PSD and most raw camera files can.";
    const LARGE: &str = "It is over 100 MB, the most the app can add. The Photos page of your account takes larger ones.";
    const READ: &str = "It could not be read. If it is on a network drive or only online, copy it to this computer first.";
    let at = local_path(raw).map_err(|_| READ)?;
    let ext = at.extension().map(|e| e.to_string_lossy().to_lowercase());
    let ext = ext.filter(|e| policy::opens(e)).ok_or(KIND)?;
    let size = match std::fs::metadata(&at) {
        Ok(m) if m.is_file() => m.len(),
        _ => return Err(READ.into()),
    };
    if size > MAX_ADD {
        return Err(LARGE.into());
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
        return Err(LARGE.into());
    }
    if !photos::is_photo(&ext, &bytes) {
        return Err(KIND.into());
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

/// Adds a photo to the person's storage. Its id there: that of the photo they have already, when it is the same one. It is kept
/// in storage or not at all, never for 24 hours.
pub async fn add(me: &Me<'_>, photo: &Ready) -> Result<String, String> {
    let id = photos::new_id()?;
    photos::again(&ADD_AGAIN, || add_once(me, &id, photo)).await
}

const FULL: &str =
    "There is no room for it in your photo storage, or your plan does not include storage now.";

async fn add_once(me: &Me<'_>, id: &str, photo: &Ready) -> Result<String, (String, bool)> {
    let ask = me
        .ask_at(reqwest::Method::PUT, &format!("{PATH}/{id}"), "")
        .map_err(|e| (e, true))?
        .header("x-auth-filename", photos::encoded(&photo.name))
        .header("x-photo-kind", "original")
        .header("x-photo-hash", &photo.hash)
        .timeout(photos::SEND);
    let res = photos::carrying(ask, photo.bytes.clone())
        .send()
        .await
        .map_err(|_| (UNREACHED.to_string(), false))?;
    match res.status().as_u16() {
        s @ (200 | 201) => {
            let said = body(res, MAX_SMALL).await.unwrap_or_default();
            let said: Value = serde_json::from_slice(&said).unwrap_or_default();
            let source = said["source"].as_str().unwrap_or_default();
            // Asked again under the same id, the account says once more where it is.
            let stored = source.strip_prefix("storage:").filter(|i| is_id(i));
            stored.map(str::to_string).ok_or((refused(s), false))
        }
        403 => Err((NO_STORAGE.into(), true)),
        413 => {
            let said = body(res, MAX_SMALL).await.unwrap_or_default();
            let said: Value = serde_json::from_slice(&said).unwrap_or_default();
            let why = if said["error"] == "storage_full" {
                FULL
            } else {
                "The account did not take it. It may be too large."
            };
            Err((why.into(), true))
        }
        415 => Err(("The account does not take that kind of file.".into(), true)),
        s @ (400 | 409 | 429 | 500..) => Err((refused(s), false)),
        _ => Err((refusal(res).await.text(), true)),
    }
}

/// Asked with the person's sign-in to the app itself, since a computer that is in no account has nothing to sign with. None
/// when it could not be asked.
pub async fn included(account: &ConnectState) -> Option<Included> {
    if !account.status().linked {
        return Some(Included::default());
    }
    let mut token = account.access_token().await.ok()?;
    for again in [false, true] {
        let ask = account.request(reqwest::Method::GET, INCLUDED);
        let res = ask.bearer_auth(&token).timeout(ASK).send().await.ok()?;
        match res.status().as_u16() {
            200 => {
                let said: Value = serde_json::from_slice(&body(res, MAX_SMALL).await?).ok()?;
                return serde_json::from_value(said).ok();
            }
            401 if !again => token = account.refresh(Some(&token)).await.ok()?,
            // A server that has nothing of this.
            404 => return Some(Included::default()),
            _ => return None,
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::super::photos::tests::{account, answer, claims, to, trickle};
    use super::*;
    use crate::connect::tests::{fake, linked, unlinked};
    use serde_json::json;
    use tokio::io::AsyncReadExt;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    fn said(v: &Value) -> Vec<u8> {
        let b = v.to_string();
        answer(200, "", b.len(), b.as_bytes())
    }

    fn photo(id: &str) -> Value {
        json!({ "id": id, "name": "Beach.jpg", "bytes": 5, "format": "jpeg", "width": 4, "height": 3, "original": null, "addedAt": 7, "takenAt": null, "small": true })
    }

    #[tokio::test]
    async fn a_page_of_the_list_is_asked_for_by_this_computer() {
        let last = format!("7.{ID}");
        let one = json!({ "storage": true, "photos": [photo(ID), photo("../../x")], "next": last });
        let a = account("stored", vec![said(&one)]).await;
        let first = page(&a.me(), None).await.unwrap();
        // Only what has an id of storage is ever asked for again.
        assert_eq!(first.photos.len(), 1);
        assert_eq!((first.photos[0].added_at, first.photos[0].here), (7, false));
        page(&a.me(), first.next.as_deref()).await.unwrap();
        let seen = a.seen.lock().unwrap();
        assert_eq!(seen[0].first, "GET /desktop/photos?limit=48 HTTP/1.1");
        assert!(seen[1].first.contains(&format!("limit=48&cursor={last} ")));
        // What is signed is the address without the question.
        assert_eq!(claims(&seen[1].proof)["htu"], "/desktop/photos");
    }

    #[tokio::test]
    async fn the_window_puts_nothing_else_into_an_address() {
        let a = account("stored-no", vec![answer(200, "", 0, b"")]).await;
        for bad in ["", "a&limit=9", "a b", "a/../b", "a#b", &"a".repeat(201)] {
            assert!(page(&a.me(), Some(bad)).await.is_err(), "{bad}");
        }
        for bad in ["", "../folder", &ID[..16], &ID.to_uppercase()] {
            assert!(small(&a.me(), bad).await.is_err(), "{bad}");
        }
        assert!(a.seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_small_picture_is_a_jpeg_of_a_sensible_size() {
        let jpeg = b"\xff\xd8\xff\xe0 small";
        let huge = vec![0xff; MAX_SMALL + 1];
        let answers = vec![
            answer(200, "", jpeg.len(), jpeg),
            answer(200, "", 5, b"<svg>"),
            answer(200, "", huge.len(), &huge),
            answer(404, "", 0, b""),
            answer(403, "", 0, b""),
        ];
        let a = account("stored-small", answers).await;
        let url = small(&a.me(), ID).await.unwrap();
        assert!(url.starts_with("data:image/jpeg;base64,/9j/"));
        for _ in 0..3 {
            assert!(small(&a.me(), ID).await.is_err());
        }
        assert_eq!(small(&a.me(), ID).await, Err(NO_STORAGE.into()));
        let first = &a.seen.lock().unwrap()[0].first;
        assert_eq!(*first, format!("GET /desktop/photos/{ID}/small HTTP/1.1"));
    }

    const JPEG: &[u8] = b"\xff\xd8\xff\xe0 the bytes of a photo";

    #[tokio::test]
    async fn a_whole_photo_comes_to_be_drawn_or_not_at_all() {
        let answers = vec![
            answer(200, "Beach.jpg", JPEG.len(), JPEG),
            answer(200, "Beach.jpg", JPEG.len() + 5, JPEG),
            answer(200, "Beach.jpg", MAX_DRAWN as usize + 1, JPEG),
            answer(404, "", 0, b""),
        ];
        let a = account("stored-whole", answers).await;
        assert_eq!(whole(&a.me(), ID).await.unwrap(), JPEG);
        assert_eq!(whole(&a.me(), ID).await, Err(CUT.into()));
        // By what it says it weighs, before any of it is read.
        let large = whole(&a.me(), ID).await.unwrap_err();
        assert!(large.contains("too large"), "{large}");
        let gone = "That photo is not in your account any more.";
        assert_eq!(whole(&a.me(), ID).await, Err(gone.into()));
        assert_eq!(whole(&a.me(), "../folder").await, Err(gone.into()));
        let seen = a.seen.lock().unwrap();
        assert_eq!(seen.len(), 4);
        assert_eq!(seen[0].first, format!("GET /desktop/photos/{ID} HTTP/1.1"));
    }

    #[tokio::test]
    async fn the_account_gets_the_small_picture_that_was_drawn_here() {
        let answers = [200, 405, 403, 404, 503].map(|s| answer(s, "", 0, b""));
        let a = account("stored-draw", answers.to_vec()).await;
        let url = |b: &[u8]| format!("{JPEG_URL}{}", STANDARD.encode(b));
        assert_eq!(draw(&a.me(), ID, &url(JPEG)).await, Ok(true));
        for _ in 0..2 {
            assert_eq!(draw(&a.me(), ID, &url(JPEG)).await, Ok(false));
        }
        // Of this photo, or at this moment, only.
        for _ in 0..2 {
            assert!(draw(&a.me(), ID, &url(JPEG)).await.is_err());
        }
        let mut huge = JPEG.to_vec();
        huge.resize(MAX_SMALL + 1, 0);
        let png = format!("data:image/png;base64,{}", STANDARD.encode(JPEG));
        for bad in [url(b"<svg>"), url(&huge), png, String::new()] {
            assert!(draw(&a.me(), ID, &bad).await.is_err());
        }
        assert!(draw(&a.me(), "../folder", &url(JPEG)).await.is_err());
        let seen = a.seen.lock().unwrap();
        assert_eq!(seen.len(), 5);
        let path = format!("/desktop/photos/{ID}/small");
        assert_eq!(seen[0].first, format!("PUT {path} HTTP/1.1"));
        assert_eq!(seen[0].body, JPEG);
        let signed = claims(&seen[0].proof);
        assert_eq!(
            (&signed["htm"], &signed["htu"]),
            (&json!("PUT"), &json!(path))
        );
    }

    fn in_dir(dir: &Path) -> Vec<String> {
        let mut all: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        all.sort();
        all
    }

    #[tokio::test]
    async fn a_photo_is_copied_here_to_be_opened_beside_one_of_that_name() {
        let a = account("copy", vec![answer(200, "Beach.jpg", JPEG.len(), JPEG)]).await;
        let first = copy(&a.me(), ID, &a.out).await.unwrap();
        let second = copy(&a.me(), ID, &a.out).await.unwrap();
        assert_ne!(first, second);
        assert_eq!(in_dir(&a.out), ["Beach (2).jpg", "Beach.jpg"]);
        assert_eq!(std::fs::read(second).unwrap(), JPEG);
        assert!(copy(&a.me(), "../folder", &a.out).await.is_err());
        assert_eq!(a.seen.lock().unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_saved_photo_takes_the_place_of_a_file_only_once_it_is_whole() {
        let answers = vec![
            answer(200, "", JPEG.len() + 5, JPEG),
            answer(403, "", 0, b""),
            answer(404, "", 0, b""),
            answer(200, "", JPEG.len(), JPEG),
        ];
        let a = account("save", answers).await;
        let to = a.out.join("mine.psb");
        std::fs::write(&to, b"before").unwrap();
        assert!(save(&a.me(), ID, &to).await.is_err());
        assert_eq!(save(&a.me(), ID, &to).await, Err(NO_STORAGE.into()));
        let gone = save(&a.me(), ID, &to).await.unwrap_err();
        assert!(gone.contains("not in your account any more"), "{gone}");
        assert_eq!(std::fs::read(&to).unwrap(), b"before");
        // Also a kind that does not open here.
        save(&a.me(), ID, &to).await.unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), JPEG);
        assert_eq!(in_dir(&a.out), ["mine.psb"]);
        // Nowhere to put it.
        assert!(
            save(&a.me(), ID, &a.out.join("no").join("a.jpg"))
                .await
                .is_err()
        );
    }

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

    fn file(dir: &Path, name: &str, bytes: &[u8]) -> String {
        let at = dir.join(name);
        std::fs::write(&at, bytes).unwrap();
        at.to_string_lossy().into_owned()
    }

    #[tokio::test]
    async fn an_added_photo_goes_to_storage_or_nowhere() {
        let there = format!("storage:{ID}");
        let a = account("add", vec![said(&json!({ "source": there }))]).await;
        let photo = ready(&file(&a.out, "Caf\u{e9} 1.jpg", JPEG)).unwrap();
        assert_eq!(add(&a.me(), &photo).await, Ok(ID.into()));
        let seen = a.seen.lock().unwrap();
        assert!(seen[0].first.starts_with("PUT /desktop/photos/"));
        assert_eq!(seen[0].name, "Caf%C3%A9%201.jpg");
        // What the account takes for storage alone, and by which it knows a photo it has.
        assert_eq!(
            (seen[0].kind.as_str(), seen[0].hash.len()),
            ("original", 64)
        );
        assert_eq!(seen[0].body, JPEG);
    }

    #[tokio::test]
    async fn a_photo_that_is_not_added_says_why_and_whether_to_try_again() {
        let full = br#"{"error":"storage_full"}"#;
        for (status, body, reason, last) in [
            (400, &b""[..], "did not answer as expected", false),
            (401, b"", "did not accept this computer", true),
            (
                401,
                br#"{"error":"unknown_computer"}"#,
                "not in the account any more",
                true,
            ),
            (403, b"", "does not include cloud photos", true),
            (404, b"", "did not answer as expected", true),
            (409, b"", "did not answer as expected", false),
            (413, full, "no room for it", true),
            (413, b"", "may be too large", true),
            (415, b"", "does not take that kind", true),
            (429, b"", "Too many photos at once", false),
            (503, b"", "did not answer as expected", false),
        ] {
            let a = account("add-no", vec![answer(status, "", body.len(), body)]).await;
            let photo = ready(&file(&a.out, "a.jpg", JPEG)).unwrap();
            let (why, no_use) = add_once(&a.me(), ID, &photo).await.unwrap_err();
            assert!(why.contains(reason), "{status}: {why}");
            assert_eq!(no_use, last, "{status}");
            let first = &a.seen.lock().unwrap()[0].first;
            assert_eq!(*first, format!("PUT /desktop/photos/{ID} HTTP/1.1"));
        }
        // Kept for a day is not kept.
        let day = json!({ "source": "upload:0011223344aabbcc" });
        let a = account("add-day", vec![said(&day)]).await;
        let photo = ready(&file(&a.out, "a.jpg", JPEG)).unwrap();
        assert!(add_once(&a.me(), ID, &photo).await.is_err());
    }

    #[tokio::test]
    async fn an_upload_that_is_stopped_sends_no_more_of_the_photo() {
        const LARGE: usize = 48 * 1024 * 1024;
        let (read, stopped) = (tokio::sync::Notify::new(), tokio::sync::Notify::new());
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        // Takes a little of it, and the rest only once nobody wants it to go any more.
        let arrives = async {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut tmp = vec![0u8; 64 * 1024];
            let mut all = sock.read(&mut tmp).await.unwrap();
            read.notify_one();
            stopped.notified().await;
            while let Ok(n @ 1..) = sock.read(&mut tmp).await {
                all += n;
            }
            all
        };
        let a = account("add-stop", vec![answer(200, "", 0, b"")]).await;
        let slow = to(&base);
        let me = Me {
            connect: &slow,
            ..a.me()
        };
        let photo = Ready {
            name: "a.jpg".into(),
            bytes: vec![0; LARGE].into(),
            hash: String::new(),
        };
        let stop = async {
            tokio::select! {
                _ = add_once(&me, ID, &photo) => panic!("it was not stopped"),
                _ = async {
                    read.notified().await;
                    tokio::time::sleep(photos::STALL / 5).await;
                } => {}
            }
            stopped.notify_one();
        };
        let both = async { tokio::join!(arrives, stop).0 };
        let all = tokio::time::timeout(photos::STALL * 20, both).await;
        // What the system had taken already still goes.
        let all = all.expect("the connection ends");
        assert!(all < LARGE / 2, "{all} of {LARGE} went");
    }

    #[tokio::test(start_paused = true)]
    async fn an_added_photo_is_tried_a_few_times_and_no_more_once_it_is_no_use() {
        for (last, tries) in [(false, 1 + ADD_AGAIN.len()), (true, 1)] {
            let mut n = 0;
            let all = photos::again(&ADD_AGAIN, || {
                n += 1;
                async move { Err::<(), _>(("no".to_string(), last)) }
            });
            assert_eq!(all.await, Err("no".into()));
            assert_eq!(n, tries);
        }
    }

    #[tokio::test]
    async fn a_download_that_stalls_ends_and_a_slow_one_does_not() {
        let a = account("stall", vec![answer(200, "", 0, b"")]).await;
        let to = a.out.join("a.jpg");
        std::fs::write(&to, b"before").unwrap();
        let first = answer(200, "a.jpg", JPEG.len() + 4, JPEG);
        // Each piece comes before the wait is over, and all of them take longer than it.
        let every = photos::STALL * 3 / 10;
        let slow = trickle(
            first.clone(),
            (b"1234").chunks(1).map(|b| (every, b)).collect(),
        )
        .await;
        let me = Me {
            connect: &slow,
            ..a.me()
        };
        save(&me, ID, &to).await.unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), [JPEG, b"1234"].concat());

        let silent = trickle(first, vec![(every, b"1")]).await;
        let me = Me {
            connect: &silent,
            ..a.me()
        };
        let limit = photos::STALL * 5;
        let ended = tokio::time::timeout(limit, save(&me, ID, &to)).await;
        assert_eq!(ended.expect("it ends"), Err(CUT.into()));
        assert_eq!(in_dir(&a.out), ["a.jpg"]);
    }

    #[tokio::test]
    async fn a_download_that_is_stopped_leaves_nothing_behind() {
        let a = account("save-stop", vec![answer(200, "", 0, b"")]).await;
        let open = trickle(answer(200, "a.jpg", JPEG.len() + 3, JPEG), vec![]).await;
        let me = Me {
            connect: &open,
            ..a.me()
        };
        let to = a.out.join("a.jpg");
        let cut = tokio::time::timeout(photos::STALL / 2, save(&me, ID, &to)).await;
        assert!(cut.is_err());
        assert!(in_dir(&a.out).is_empty());
    }

    #[tokio::test]
    async fn an_account_that_never_answers_is_not_waited_for() {
        let a = account("mute", vec![answer(200, "", 0, b"")]).await;
        let mute = trickle(vec![], vec![]).await;
        let me = Me {
            connect: &mute,
            ..a.me()
        };
        let ended = tokio::time::timeout(photos::STALL * 5, copy(&me, ID, &a.out)).await;
        assert_eq!(ended.expect("it ends"), Err(UNREACHED.into()));
        assert!(in_dir(&a.out).is_empty());
    }

    #[test]
    fn only_a_photo_of_a_size_that_can_be_sent_is_read() {
        let dir = std::env::temp_dir().join(format!("editmamei-ready-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let no = |raw: &str| ready(raw).err().unwrap_or_default();
        assert!(no(&file(&dir, "a.txt", JPEG)).contains("kind"));
        assert!(no(&file(&dir, "a.jpg", b"not a photo at all")).contains("kind"));
        assert!(no(&file(&dir, "a.cr3", JPEG)).contains("kind"));
        assert!(no(&dir.join("gone.jpg").to_string_lossy()).contains("could not be read"));
        std::fs::create_dir_all(dir.join("folder.jpg")).unwrap();
        assert!(no(&dir.join("folder.jpg").to_string_lossy()).contains("could not be read"));
        let large = file(&dir, "large.jpg", JPEG);
        let f = std::fs::OpenOptions::new()
            .write(true)
            .open(&large)
            .unwrap();
        f.set_len(MAX_ADD).unwrap();
        assert!(ready(&large).is_ok());
        f.set_len(MAX_ADD + 1).unwrap();
        assert!(no(&large).contains("100 MB"));
        drop(f);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn what_the_plan_has_is_asked_with_the_sign_in_of_the_app() {
        let nothing = Some(Included::default());
        let f = fake().await;
        assert_eq!(included(&unlinked(&f).0).await, nothing);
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

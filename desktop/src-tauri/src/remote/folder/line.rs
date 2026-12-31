//! The person's photo storage as the folder sees it: the list and its changes (`/desktop/folder`) and the photos themselves
//! (`/desktop/photos/<id>`), each request signed by this computer.

use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::future::Future;
use std::os::windows::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;

use super::hash::Parts;
use super::plan::{Cloud, Id, Photo, Place};
use super::sync::{Fail, Reader, Sending, There};
use crate::connect::ConnectState;
use crate::remote::jws::DeviceKey;
use crate::remote::photos::{self, Me, UNREACHED};
use crate::remote::{Identity, link};

const PATH: &str = "/desktop/folder";
/// How long the account may take to answer about the list.
const ASK: Duration = Duration::from_secs(60);
/// The most a page of the list may weigh.
const MAX_PAGE: usize = 4 * 1024 * 1024;
/// More pages than anyone's storage has.
const MAX_PAGES: usize = 1000;
/// What a 403 says.
const NO_STORAGE: &str =
    "Your Editmamei plan does not include cloud photos now. Nothing on this computer was deleted.";

#[derive(Deserialize)]
struct Page {
    rev: u64,
    #[serde(default)]
    room: u64,
    library: Option<String>,
    photos: Vec<Leaf>,
    albums: Vec<Album>,
    next: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Leaf {
    id: String,
    name: String,
    bytes: u64,
    original: Option<String>,
    hash: Option<String>,
    albums: Vec<String>,
    added_at: i64,
    taken_at: Option<i64>,
}

#[derive(Deserialize)]
struct Album {
    id: String,
    name: String,
}

/// This computer's own line to the account, for one switched-on folder.
#[derive(Clone)]
pub struct Line {
    pub connect: Arc<ConnectState>,
    pub identity: Identity,
    pub root: PathBuf,
    /// The folder is being switched off.
    pub quit: watch::Receiver<bool>,
    pub known: Option<u64>,
    /// Which storage the last list was of. It goes with every change, so that none is made to another one.
    pub library: Option<Id>,
}

/// 32 hex digits: the only thing that is ever put into an address.
pub fn is_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn refused(status: u16) -> Fail {
    Fail::Later(match status {
        404 => "Your account does not offer the photo folder yet.".into(),
        403 => NO_STORAGE.into(),
        s => photos::refused(s),
    })
}

/// A refusal that may say more than its status does.
async fn why(res: reqwest::Response) -> Fail {
    let status = res.status().as_u16();
    let said = body(res).await;
    let said: Value = said
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    not_done(status, &said)
}

fn not_done(status: u16, said: &Value) -> Fail {
    if status == 403 && said["error"] == "other_library" {
        return Fail::Other;
    }
    if photos::is_out(status, said) {
        return Fail::Out;
    }
    refused(status)
}

/// Waits for `f` on this thread, or until the folder is switched off.
fn wait<T>(
    quit: &watch::Receiver<bool>,
    f: impl Future<Output = Result<T, Fail>>,
) -> Result<T, Fail> {
    let mut quit = quit.clone();
    tauri::async_runtime::block_on(async {
        tokio::select! {
            biased;
            _ = link::asked(&mut quit) => Err(Fail::Stop),
            r = f => r,
        }
    })
}

async fn body(mut res: reqwest::Response) -> Option<Vec<u8>> {
    let mut all = Vec::new();
    while let Some(b) = res.chunk().await.ok()? {
        all.extend_from_slice(&b);
        if all.len() > MAX_PAGE {
            return None;
        }
    }
    Some(all)
}

impl Line {
    fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        query: &str,
    ) -> Result<reqwest::RequestBuilder, Fail> {
        let key = DeviceKey::from_text(&self.identity.key).map_err(Fail::Later)?;
        let me = Me {
            connect: &self.connect,
            key: &key,
            device: &self.identity.device_id,
            user: &self.identity.user,
        };
        me.ask_at(method, path, query).map_err(Fail::Later)
    }

    async fn page(&self, query: &str) -> Result<Page, Fail> {
        let ask = self.request(reqwest::Method::GET, PATH, query)?;
        let res = ask
            .timeout(ASK)
            .send()
            .await
            .map_err(|_| Fail::Later(UNREACHED.into()))?;
        match res.status().as_u16() {
            200 => {}
            _ => return Err(why(res).await),
        }
        let page: Option<Page> = body(res)
            .await
            .and_then(|b| serde_json::from_slice(&b).ok());
        // An id that is none would be taken for a missing one, and then for the storage that is known.
        page.filter(|p| p.library.as_deref().is_none_or(is_id))
            .ok_or_else(|| refused(200))
    }

    /// The whole list, from pages that are all of one moment. None: it is still the one of `known`.
    async fn tree(&self, known: Option<u64>, who: &Reader) -> Result<Option<(u64, Cloud)>, Fail> {
        let of = match who {
            Reader::Of(id) => Some(id.as_str()),
            Reader::New => Some("new"),
            Reader::Silent => None,
        };
        'again: for _ in 0..5 {
            let asked = query(&[
                ("known", known.map(|k| k.to_string()).as_deref()),
                ("library", of),
            ]);
            let mut page = self.page(&asked).await?;
            // Before its count, which can be the same in both.
            if let (Reader::Of(id), Some(is)) = (who, &page.library)
                && id != is
            {
                return Err(Fail::Other);
            }
            if Some(page.rev) == known {
                return Ok(None);
            }
            let (rev, room) = (page.rev, page.room);
            let library = page.library.take();
            let mut cloud = Cloud {
                room,
                library: library.clone(),
                ..Cloud::default()
            };
            cloud.albums = std::mem::take(&mut page.albums)
                .into_iter()
                .filter(|a| is_id(&a.id))
                .map(|a| (a.id, a.name))
                .collect();
            for _ in 0..MAX_PAGES {
                add(&mut cloud.photos, std::mem::take(&mut page.photos));
                let Some(after) = page.next.filter(|n| is_id(n)) else {
                    // A photo can be in an album that is not on the list only if the two are not of one moment.
                    let whole = cloud
                        .photos
                        .values()
                        .all(|p| p.albums.iter().all(|a| cloud.albums.contains_key(a)));
                    if !whole {
                        continue 'again;
                    }
                    return Ok(Some((rev, cloud)));
                };
                page = self
                    .page(&query(&[("after", Some(after.as_str())), ("library", of)]))
                    .await?;
                if page.rev != rev || page.library != library {
                    continue 'again;
                }
            }
            return Err(refused(200));
        }
        Err(Fail::Later(
            "Your photos are changing a lot just now. Trying again.".into(),
        ))
    }

    /// One change. What it answered.
    fn change(&self, change: Value) -> Result<Value, Fail> {
        wait(&self.quit, async {
            let asked = query(&[("library", self.library.as_deref())]);
            let ask = self.request(reqwest::Method::POST, PATH, &asked)?;
            let res = ask
                .timeout(ASK)
                .json(&change)
                .send()
                .await
                .map_err(|_| Fail::Later(UNREACHED.into()))?;
            let status = res.status().as_u16();
            let said: Value = body(res)
                .await
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            match (status, said["ok"].as_bool()) {
                (200, Some(true)) => Ok(said),
                (200, Some(false)) => match said["error"].as_str().unwrap_or_default() {
                    "busy" | "store_failed" | "closed" => Err(refused(503)),
                    why => Err(Fail::No(why.into())),
                },
                // It does not take such a request at all: asking again changes nothing.
                (400, _) => Err(Fail::No("invalid_request".into())),
                (s, _) => Err(not_done(s, &said)),
            }
        })
    }

    /// All bytes of a photo, a piece at a time, until `take` says that it has enough.
    pub fn read(
        &self,
        id: &str,
        size: u64,
        mut take: impl FnMut(&[u8]) -> bool,
    ) -> Result<(), Fail> {
        if !is_id(id) {
            return Err(Fail::Changed);
        }
        wait(&self.quit, async {
            let ask = self.request(reqwest::Method::GET, &format!("/desktop/photos/{id}"), "")?;
            let mut res = ask
                .send()
                .await
                .map_err(|_| Fail::Later(UNREACHED.into()))?;
            match res.status().as_u16() {
                200 if res.content_length() == Some(size) => {}
                200 | 404 => return Err(Fail::Changed),
                _ => {
                    let why = tokio::time::timeout(photos::STALL, why(res)).await;
                    return Err(why.unwrap_or_else(|_| Fail::Later(UNREACHED.into())));
                }
            }
            let mut have = 0;
            // A connection that brings nothing for so long is broken.
            while let Ok(piece) = tokio::time::timeout(Duration::from_secs(45), res.chunk()).await {
                match piece {
                    Ok(Some(b)) => {
                        have += b.len() as u64;
                        if !take(&b) {
                            return Ok(());
                        }
                    }
                    Ok(None) if have == size => return Ok(()),
                    _ => break,
                }
            }
            Err(Fail::Later(UNREACHED.into()))
        })
    }

    pub fn path(&self, at: &Place) -> PathBuf {
        path_in(&self.root, at)
    }
}

pub fn path_in(root: &std::path::Path, at: &Place) -> PathBuf {
    match &at.dir {
        Some(d) => root.join(d).join(&at.file),
        None => root.join(&at.file),
    }
}

/// Each value is a number, an id or a word of ours: nothing in it has to be written another way.
fn query(all: &[(&str, Option<&str>)]) -> String {
    let all: Vec<String> = all
        .iter()
        .filter_map(|(name, v)| Some(format!("{name}={}", (*v)?)))
        .collect();
    if all.is_empty() {
        return String::new();
    }
    format!("?{}", all.join("&"))
}

fn add(photos: &mut BTreeMap<Id, Photo>, page: Vec<Leaf>) {
    for p in page.into_iter().filter(|p| is_id(&p.id)) {
        let photo = Photo {
            name: p.name,
            bytes: p.bytes,
            at: p.taken_at.unwrap_or(p.added_at),
            original: p.original,
            hash: p.hash,
            albums: p.albums,
        };
        photos.insert(p.id, photo);
    }
}

fn text(v: &Value) -> Result<String, Fail> {
    v.as_str().map(str::to_string).ok_or_else(|| refused(200))
}

impl There for Line {
    fn look(&mut self, again: bool, who: &Reader) -> Result<Option<Cloud>, Fail> {
        // The counts of two storages can be the same number.
        let known = self.known.filter(|_| !again && *who != Reader::New);
        let quit = self.quit.clone();
        let Some((rev, cloud)) = wait(&quit, self.tree(known, who))? else {
            return Ok(None);
        };
        self.known = Some(rev);
        self.library = match who {
            Reader::Of(id) => Some(id.clone()),
            _ => cloud.library.clone(),
        };
        Ok(Some(cloud))
    }

    fn send(&mut self, s: Sending) -> Result<Id, Fail> {
        // Nobody may write to it while it is read, and it has to be the file whose hash goes with it.
        let mut options = std::fs::OpenOptions::new();
        let mut file = options
            .read(true)
            .share_mode(READ)
            .open(self.path(s.at))
            .map_err(|_| Fail::Changed)?;
        let mut bytes = Vec::with_capacity(s.was.0 as usize);
        std::io::Read::read_to_end(&mut file, &mut bytes).map_err(|_| Fail::Changed)?;
        if super::shell::state(&file) != Some(s.was) || bytes.len() as u64 != s.was.0 {
            return Err(Fail::Changed);
        }
        drop(file);
        let kind = if s.from.is_some() { "edit" } else { "original" };
        let headers = [
            ("x-photo-album", s.album),
            ("x-made-from", s.from),
            ("x-photo-hash", s.hash),
        ];
        wait(&self.quit, async {
            let mut ask = self
                .request(
                    reqwest::Method::PUT,
                    &format!("/desktop/photos/{}", s.id),
                    "",
                )?
                .header("x-auth-filename", photos::encoded(&s.at.file))
                .header("x-photo-kind", kind);
            for (name, value) in headers.into_iter().filter_map(|(n, v)| Some((n, v?))) {
                ask = ask.header(name, value);
            }
            let ask = ask.timeout(photos::SEND);
            let res = photos::carrying(ask, bytes.into()).send().await;
            let res = res.map_err(|_| Fail::Later(UNREACHED.into()))?;
            let status = res.status().as_u16();
            let said: Value = body(res)
                .await
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or_default();
            match status {
                200 | 201 => {
                    let id = said["source"]
                        .as_str()
                        .and_then(|s| s.strip_prefix("storage:"));
                    id.filter(|i| is_id(i))
                        .map(str::to_string)
                        .ok_or_else(|| refused(200))
                }
                413 if said["error"] == "storage_full" => Err(Fail::Full),
                411 | 413 | 415 => Err(Fail::No("refused".into())),
                s => Err(not_done(s, &said)),
            }
        })
    }

    fn rename(&mut self, id: &str, name: &str) -> Result<String, Fail> {
        text(&self.change(json!({ "op": "rename", "id": id, "name": name }))?["name"])
    }

    fn rearrange(&mut self, id: &str, from: Option<&str>, to: Option<&str>) -> Result<(), Fail> {
        let mut what = json!({ "op": "move", "id": id });
        for (k, v) in [("from", from), ("to", to)] {
            if let Some(v) = v {
                what[k] = v.into();
            }
        }
        self.change(what).map(|_| ())
    }

    fn trash(&mut self, ids: &[Id]) -> Result<(), Fail> {
        self.change(json!({ "op": "trash", "ids": ids }))
            .map(|_| ())
    }

    fn new_album(&mut self, name: &str) -> Result<(Id, String), Fail> {
        let said = self.change(json!({ "op": "album", "name": name }))?;
        let id = text(&said["id"])?;
        if !is_id(&id) {
            return Err(refused(200));
        }
        Ok((id, text(&said["name"])?))
    }

    fn rename_album(&mut self, album: &str, name: &str) -> Result<String, Fail> {
        text(&self.change(json!({ "op": "rename_album", "id": album, "name": name }))?["name"])
    }

    fn drop_album(&mut self, album: &str) -> Result<(), Fail> {
        self.change(json!({ "op": "drop_album", "id": album }))
            .map(|_| ())
    }

    fn new_id(&mut self) -> Result<Id, Fail> {
        photos::new_id().map_err(Fail::Later)
    }

    fn hash(&mut self, id: &str, bytes: u64) -> Result<String, Fail> {
        let mut parts = Parts::default();
        self.read(id, bytes, |b| {
            parts.add(b);
            true
        })?;
        Ok(parts.done())
    }

    fn stopped(&self) -> bool {
        *self.quit.borrow()
    }
}

/// Others may read the file meanwhile, and not write to it.
pub const READ: u32 = 1;

#[cfg(test)]
#[path = "line_tests.rs"]
mod tests;

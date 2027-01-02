//! The Photos page of the account inside the app. The page itself comes from Connect and is shown in a frame that can reach
//! nothing (src/lib/PhotosFrame.svelte): it asks the window by message, and the window asks here. So the page is the one that a
//! browser gets, and what it may do is this list.
//!
//! Everything goes with the person's sign-in to the app, which the window never sees. The computer itself need not be in the
//! account. What an answer says is passed on as it is; an error that the page has words for travels as the `code` of an
//! `AppError`, and the sentence of any other one is for the app to show.

use bytes::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager};

use super::photos::{self, STALL};
use super::stored::{self, ADD_AGAIN, MAX_STORED, NotReady, Part, Ready, is_id};
use super::{off_thread, policy};
use crate::connect::{ConnectState, SignIn};
use crate::error::AppError;

const LIBRARY: &str = "/desktop/library";
/// The messages that the frame and the window keep to. A page for other ones has another address.
const CONTRACT: u64 = 1;
const PAGE: &str = "/desktop/photos-page/1";
const MAX_PAGE: usize = 8 * 1024 * 1024;
const ASK: Duration = Duration::from_secs(60);
/// The ids of a whole library come in one answer.
const MAX_ANSWER: usize = 16 * 1024 * 1024;
const MAX_SMALL: usize = 256 * 1024;
/// The largest file that is brought to be shown on the page.
const MAX_SHOWN: u64 = 100 * 1000 * 1000;
/// Photos one question may be about.
const MAX_IDS: usize = 500;
const MAX_WORDS: usize = 1000;

/// The page's own words for what went wrong.
const NETWORK: &str = "network";
const TRY_AGAIN: &str = "try_again";
const SIGNED_OUT: &str = "signed_out";
const NOT_ALLOWED: &str = "not_allowed";
const BAD: &str = "bad_request";
/// The person closed the system's window.
const STOPPED: &str = "stopped";
/// The app is too old for the page there is now.
const OLD_APP: &str = "old_app";

fn no(code: &'static str) -> AppError {
    AppError::new(
        code,
        match code {
            NETWORK => "Editmamei could not be reached. Check your internet connection.",
            SIGNED_OUT => "Your sign-in has ended. Sign in again.",
            OLD_APP => "Your cloud photos need a newer version of Editmamei Desktop.",
            _ => "Your cloud photos did not answer as expected. Try again.",
        },
    )
}

/// The page, as Connect gives it.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Page {
    contract: u64,
    build: String,
    html: String,
}

/// What the page asks of the account, with every field that each question may have. Any other one is refused: a page that knows
/// more than this app would mean something else by it.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "do", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Asked {
    Summary {},
    List(View),
    Ids(View),
    Photo {
        id: String,
    },
    Trash {
        ids: Vec<String>,
    },
    Restore {
        ids: Vec<String>,
    },
    Remove {
        ids: Vec<String>,
    },
    EmptyTrash {},
    Rename {
        id: String,
        name: String,
    },
    Arrange {
        ids: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        to: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        from: Option<String>,
    },
    AlbumCreate {
        name: String,
    },
    AlbumRename {
        id: String,
        name: String,
    },
    AlbumDelete {
        id: String,
    },
    Settings {
        #[serde(rename = "saveExports")]
        save_exports: bool,
    },
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct View {
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    limit: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    order: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    trash: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
}

impl Asked {
    /// Whether every id is one, and no list or text is longer than the page makes them.
    fn sound(&self) -> bool {
        let short = |s: &String| s.len() <= MAX_WORDS;
        let id = |i: &Option<String>| i.as_deref().is_none_or(is_id);
        let many =
            |ids: &Vec<String>| (1..=MAX_IDS).contains(&ids.len()) && ids.iter().all(|i| is_id(i));
        match self {
            Self::Summary {} | Self::EmptyTrash {} | Self::Settings { .. } => true,
            Self::List(v) | Self::Ids(v) => {
                id(&v.album) && [&v.order, &v.search].into_iter().flatten().all(short)
            }
            Self::Photo { id } | Self::AlbumDelete { id } => is_id(id),
            Self::Trash { ids } | Self::Restore { ids } | Self::Remove { ids } => many(ids),
            Self::Arrange { ids, to, from } => many(ids) && id(to) && id(from),
            Self::Rename { id, name } | Self::AlbumRename { id, name } => is_id(id) && short(name),
            Self::AlbumCreate { name } => short(name),
        }
    }
}

/// Why there is no token: the sign-in is over, the keychain could not be read, or it could not be renewed just now.
fn unsigned(account: &SignIn<'_>) -> &'static str {
    if account.is_gone() {
        SIGNED_OUT
    } else if account.account().linked().is_none() {
        TRY_AGAIN
    } else {
        NETWORK
    }
}

/// One request with the person's sign-in, which is renewed once when the account does not take it. `more` adds what it carries.
async fn send(
    account: &SignIn<'_>,
    method: reqwest::Method,
    path: &str,
    wait: Duration,
    more: impl Fn(reqwest::RequestBuilder) -> reqwest::RequestBuilder,
) -> Result<reqwest::Response, &'static str> {
    let token = account.access_token().await;
    let mut token = token.map_err(|_| unsigned(account))?;
    for again in [false, true] {
        let ask = account.account().request(method.clone(), path);
        let ask = ask.bearer_auth(&token);
        // Only until the answer begins: a large file then takes as long as it takes.
        let res = tokio::time::timeout(wait, more(ask).send()).await;
        let res = res.ok().and_then(Result::ok).ok_or(NETWORK)?;
        match res.status().as_u16() {
            401 if !again => {
                let new = account.refresh(&token).await;
                token = new.map_err(|_| unsigned(account))?;
            }
            401 => break,
            403 => return Err(NOT_ALLOWED),
            429 | 500.. => return Err(TRY_AGAIN),
            _ => return Ok(res),
        }
    }
    Err(SIGNED_OUT)
}

/// All of an answer, unless it is larger than it can be or stops coming.
async fn whole(mut res: reqwest::Response, max: usize) -> Result<Vec<u8>, &'static str> {
    let mut all = Vec::new();
    while let Some(b) = photos::piece(&mut res).await.map_err(|_| NETWORK)? {
        all.extend_from_slice(&b);
        if all.len() > max {
            return Err(TRY_AGAIN);
        }
    }
    Ok(all)
}

/// An answer in the page's own form: `{ ok: true, ... }`, or `{ ok: false, error }`.
async fn said(res: reqwest::Response) -> Result<Value, &'static str> {
    let said: Value = serde_json::from_slice(&whole(res, MAX_ANSWER).await?).unwrap_or_default();
    if said["ok"].is_boolean() {
        Ok(said)
    } else {
        Err(TRY_AGAIN)
    }
}

async fn page(account: &ConnectState) -> Result<Page, &'static str> {
    // No sign-in: it is the same page for everyone.
    let ask = account.request(reqwest::Method::GET, PAGE).send();
    let res = tokio::time::timeout(ASK, ask).await;
    let res = res.ok().and_then(Result::ok).ok_or(NETWORK)?;
    match res.status().as_u16() {
        200 => {}
        404 | 410 => return Err(OLD_APP),
        _ => return Err(TRY_AGAIN),
    }
    let page = whole(res, MAX_PAGE).await?;
    let page: Page = serde_json::from_slice(&page).map_err(|_| TRY_AGAIN)?;
    if page.contract == CONTRACT {
        Ok(page)
    } else {
        Err(OLD_APP)
    }
}

async fn ask(account: &SignIn<'_>, asked: &Asked) -> Result<Value, &'static str> {
    if !asked.sound() {
        return Err(BAD);
    }
    let body = serde_json::to_value(asked).map_err(|_| BAD)?;
    let post = reqwest::Method::POST;
    said(send(account, post, LIBRARY, ASK, |r| r.json(&body)).await?).await
}

/// A photo's file or small picture as it comes, what the account calls it, and how many bytes there will be.
struct Coming {
    res: reqwest::Response,
    name: String,
    len: u64,
}

async fn begin(
    account: &SignIn<'_>,
    id: &str,
    part: &str,
    max: u64,
) -> Result<Coming, &'static str> {
    if !is_id(id) {
        return Err(BAD);
    }
    let path = format!("{LIBRARY}/{id}/{part}");
    let res = send(account, reqwest::Method::GET, &path, STALL, |r| r).await?;
    match res.status().as_u16() {
        200 => {}
        404 => return Err("not_found"),
        _ => return Err(TRY_AGAIN),
    }
    let len = res.content_length().ok_or(TRY_AGAIN)?;
    if len > max {
        return Err("too_large");
    }
    let name = photos::name_in(&res);
    Ok(Coming { res, name, len })
}

async fn bytes(
    account: &SignIn<'_>,
    id: &str,
    part: &str,
    max: u64,
) -> Result<Vec<u8>, &'static str> {
    let Coming { res, len, .. } = begin(account, id, part, max).await?;
    let all = whole(res, len as usize).await?;
    (all.len() as u64 == len).then_some(all).ok_or(NETWORK)
}

/// Gives a photo that has no small picture the one that the page made of it.
async fn set_small(account: &SignIn<'_>, id: &str, jpeg: Vec<u8>) -> Result<Value, &'static str> {
    let is = jpeg.starts_with(&[0xff, 0xd8, 0xff]) && jpeg.len() <= MAX_SMALL;
    if !is || !is_id(id) {
        return Err(BAD);
    }
    let jpeg = Bytes::from(jpeg);
    let path = format!("{LIBRARY}/{id}/small");
    let put = reqwest::Method::PUT;
    let carry = |r| photos::carrying(r, jpeg.clone());
    said(send(account, put, &path, ASK, carry).await?).await
}

/// Adds a photo, in this album or in none. The same id each time, so it is there once however often it arrives.
async fn add(account: &SignIn<'_>, photo: &Ready, album: Option<&str>) -> Result<Value, String> {
    let id = photos::new_id()?;
    photos::again(&ADD_AGAIN, || async {
        // What may be over in a moment is tried again, and the rest is not.
        let soon = |e: &str| [NETWORK, TRY_AGAIN, "busy", "incomplete"].contains(&e);
        let end = |e: &str| (e.to_string(), !soon(e));
        let path = format!("{LIBRARY}/{id}/file");
        let carry = |r: reqwest::RequestBuilder| {
            let r = r
                .header("x-auth-filename", photos::encoded(&photo.name))
                .header("x-photo-hash", &photo.hash);
            let r = match album {
                Some(a) => r.header("x-photo-album", a),
                None => r,
            };
            photos::carrying(r, photo.bytes.clone())
        };
        let put = reqwest::Method::PUT;
        let res = send(account, put, &path, photos::SEND, carry).await;
        let said = said(res.map_err(end)?).await.map_err(end)?;
        match said["error"].as_str() {
            Some(e) if soon(e) => Err(end(e)),
            _ => Ok(said),
        }
    })
    .await
}

const DISK: &str =
    "The photo could not be saved there. Choose another place, or make room on the disk.";

/// Writes a photo that is coming as this file, once all of it is there. It takes the place of what has that name.
async fn write(coming: Coming, to: &Path) -> Result<(), AppError> {
    let part = Part::beside(to)?;
    Ok(all_of(coming, part).await?.done(to)?)
}

/// The same in a folder, beside all that is there when it has come.
async fn write_new(coming: Coming, dir: &Path) -> Result<(), AppError> {
    let name = coming.name.clone();
    // What cannot be saved there is not brought.
    free(dir, &name)?;
    let part = Part::within(dir)?;
    all_of(coming, part).await?.done_new(|| free(dir, &name))?;
    Ok(())
}

async fn all_of(coming: Coming, mut part: Part) -> Result<Part, AppError> {
    let Coming { mut res, len, .. } = coming;
    let mut size = 0;
    while let Some(b) = photos::piece(&mut res).await.map_err(|_| no(NETWORK))? {
        size += b.len() as u64;
        part.write(&b)?;
    }
    if size != len {
        return Err(no(NETWORK));
    }
    Ok(part)
}

/// A name in this folder that is not taken, for a photo that the account calls `name`.
fn free(dir: &Path, name: &str) -> Result<PathBuf, AppError> {
    let name = policy::photo_file_name(name).ok_or_else(|| no("unsupported_file"))?;
    let (stem, ext) = name.rsplit_once('.').unwrap_or((&name, ""));
    let all = (1..=9999).map(|n| match n {
        1 => dir.join(&name),
        n => dir.join(format!("{stem} ({n}).{ext}")),
    });
    let mut free = all.filter(|p| {
        p.symlink_metadata()
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound)
    });
    free.next().ok_or_else(|| DISK.into())
}

/// What is wrong with one photo and says nothing of the others.
const ALONE: [&str; 3] = ["not_found", "too_large", "unsupported_file"];

/// Saves these photos in a folder, beside what is there. One that is gone, or is no photo, does not keep the others from it.
async fn save_all(account: &SignIn<'_>, ids: &[String], dir: &Path) -> Result<(), AppError> {
    let mut saved = 0;
    let mut why = None;
    for id in ids {
        let one = async {
            let coming = begin(account, id, "file", MAX_STORED).await.map_err(no)?;
            write_new(coming, dir).await
        };
        match one.await {
            Ok(()) => saved += 1,
            Err(e) => {
                let alone = ALONE.contains(&e.code);
                why = Some(e);
                if !alone {
                    break;
                }
            }
        }
    }
    match why {
        None => Ok(()),
        Some(e) if saved == 0 => Err(e),
        Some(e) if e.code == SIGNED_OUT => Err(e),
        Some(e) if ALONE.contains(&e.code) => Err(format!(
            "{saved} of {} photos were saved. Look in the folder which ones are missing, then try those again.",
            ids.len()
        )
        .into()),
        Some(e) => Err(format!(
            "{saved} of {} photos were saved. {}",
            ids.len(),
            e.message
        )
        .into()),
    }
}

// ---------------------------------------------------------------------------------------------
// What the window may ask
// ---------------------------------------------------------------------------------------------

/// Does this unless the sign-in is over meanwhile.
async fn while_signed_in<T>(
    account: &SignIn<'_>,
    work: impl Future<Output = Result<T, AppError>>,
) -> Result<T, AppError> {
    tokio::select! {
        biased;
        () = account.over() => Err(no(SIGNED_OUT)),
        r = work => r,
    }
}

/// The page that the frame shows.
#[tauri::command]
pub async fn library_page(app: AppHandle) -> Result<Page, AppError> {
    page(&app.state::<ConnectState>()).await.map_err(no)
}

/// One of the page's questions about the account, and its answer. `era` is of the sign-in it is for (`library_era`), if not the
/// one there is: a chat's turn asks with the one it began under.
#[tauri::command]
pub async fn library_ask(
    app: AppHandle,
    asked: Asked,
    era: Option<u64>,
) -> Result<Value, AppError> {
    let account = app.state::<ConnectState>();
    let account = account.sign_in_or_now(era);
    while_signed_in(&account, async { ask(&account, &asked).await.map_err(no) }).await
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
pub enum Which {
    Small,
    File,
}

/// A photo's small picture, or its file, for the page to draw.
#[tauri::command]
pub async fn library_bytes(
    app: AppHandle,
    id: String,
    which: Which,
) -> Result<tauri::ipc::Response, AppError> {
    let account = app.state::<ConnectState>();
    let account = account.sign_in();
    let (part, max) = match which {
        Which::Small => ("small", MAX_SMALL as u64),
        Which::File => ("file", MAX_SHOWN),
    };
    while_signed_in(&account, async {
        let bytes = bytes(&account, &id, part, max).await.map_err(no)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
}

/// The bytes come as the body, and the photo's id in a header. So does the sign-in it is for (`library_era`), if not the one there is.
#[tauri::command]
pub async fn library_set_small(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<Value, AppError> {
    let id = request.headers().get("photo").and_then(|v| v.to_str().ok());
    let tauri::ipc::InvokeBody::Raw(jpeg) = request.body() else {
        return Err(no(BAD));
    };
    let of = request.headers().get("era");
    let account = app.state::<ConnectState>();
    let account = match of.map(|v| v.to_str().ok().and_then(|v| v.parse().ok())) {
        Some(era) => account.sign_in_of(era.ok_or_else(|| no(BAD))?),
        None => account.sign_in(),
    };
    let (id, jpeg) = (id.unwrap_or_default().to_string(), jpeg.clone());
    while_signed_in(&account, async {
        set_small(&account, &id, jpeg).await.map_err(no)
    })
    .await
}

/// The number of the sign-in there is now. Work that waits in the window goes with it: photos (`library_add`) and the steps of a
/// chat's turn (`account_chat`, and its cloud photos).
// Off the main thread: a sign-in that is being saved holds it up.
#[tauri::command(async)]
pub fn library_era(app: AppHandle) -> u64 {
    app.state::<ConnectState>().sign_in().era()
}

/// Adds one photo that the person chose or dropped on the page. `era` is of the sign-in it was chosen under: none other takes it.
#[tauri::command]
pub async fn library_add(
    app: AppHandle,
    path: String,
    album: Option<String>,
    era: u64,
) -> Result<Value, AppError> {
    if album.as_deref().is_some_and(|a| !is_id(a)) {
        return Err(no(BAD));
    }
    let account = app.state::<ConnectState>();
    let account = account.sign_in_of(era);
    while_signed_in(&account, async {
        let photo = match off_thread(move || stored::ready(&path)).await? {
            Ok(photo) => photo,
            Err(why) => return Ok(refusal(why)),
        };
        let said = add(&account, &photo, album.as_deref()).await;
        Ok(said.unwrap_or_else(|e| json!({ "ok": false, "error": e })))
    })
    .await
}

fn refusal(why: NotReady) -> Value {
    let error = match why {
        NotReady::Kind => "unsupported_file",
        NotReady::Large => "file_too_large",
        NotReady::Unread => "unreadable",
    };
    json!({ "ok": false, "error": error })
}

/// Saves photos where the person says in the system's own window: one under a name, several in a folder.
#[tauri::command]
pub async fn library_save(
    app: AppHandle,
    window: tauri::WebviewWindow,
    ids: Vec<String>,
) -> Result<Value, AppError> {
    use tauri_plugin_dialog::DialogExt;
    if !(1..=MAX_IDS).contains(&ids.len()) || !ids.iter().all(|i| is_id(i)) {
        return Err(no(BAD));
    }
    let account = app.state::<ConnectState>();
    let account = account.sign_in();
    while_signed_in(&account, async {
        if let [id] = &ids[..] {
            let asked = Asked::Photo { id: id.clone() };
            let said = ask(&account, &asked).await.map_err(no)?;
            if said["ok"] != true {
                return Ok(said);
            }
            let name = said["photo"]["name"].as_str().unwrap_or_default();
            let name = policy::photo_file_name(name).ok_or_else(|| no("unsupported_file"))?;
            let suggested = name.clone();
            let chosen = off_thread(move || {
                window
                    .dialog()
                    .file()
                    .set_title("Download a photo")
                    .set_file_name(suggested)
                    .set_parent(&window)
                    .blocking_save_file()
                    .and_then(|p| p.into_path().ok())
            });
            let to = stored::target(chosen.await?.ok_or_else(|| no(STOPPED))?, &name)?;
            let coming = begin(&account, id, "file", MAX_STORED).await.map_err(no)?;
            write(coming, &to).await?;
        } else {
            let dir = super::pick_folder(window, "Where the photos go").await?;
            save_all(&account, &ids, &dir.ok_or_else(|| no(STOPPED))?).await?;
        }
        Ok(json!({ "ok": true, "saved": ids.len() }))
    })
    .await
}

/// The file that a photo is opened from.
#[derive(Serialize)]
pub struct Opened {
    path: PathBuf,
    /// It is the one in the photo folder, so an edit of it goes back to the account.
    here: bool,
}

/// The file of a photo in the photo folder, downloaded if it was not. Without the folder, a copy in the app's own folder.
/// `era` as for `library_ask`.
#[tauri::command]
pub async fn library_file(
    app: AppHandle,
    id: String,
    era: Option<u64>,
) -> Result<Opened, AppError> {
    if !is_id(&id) {
        return Err(no(BAD));
    }
    let account = app.state::<ConnectState>();
    let account = account.sign_in_or_now(era);
    while_signed_in(&account, async {
        let dir = match super::place_of(&app, &id).await? {
            super::Place::Here(path) => return Ok(Opened { path, here: true }),
            super::Place::CopyTo(dir) => dir,
        };
        let Coming { res, name, len } =
            begin(&account, &id, "file", MAX_STORED).await.map_err(no)?;
        let path = photos::arrive(res, &name, len, &dir, MAX_STORED).await;
        let path = path.map_err(|e| AppError::from(e.text()))?;
        Ok(Opened { path, here: false })
    })
    .await
}

#[cfg(test)]
#[path = "library_tests.rs"]
mod tests;

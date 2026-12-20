//! Saved chats, kept on this computer under the app data folder:
//! `chats/<id>/chat.json`, `chats/<id>/meta.json` and `chats/<id>/img/<sha256-hex-32>.<png|jpg|webp|gif>`.
//! The window never names a path: ids are made here, every command re-checks them, and image file names
//! come from the hash of the bytes. Writes go through a temp file and a rename; on unix files are 0600 and
//! folders 0700.

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

use crate::error::AppError;
use crate::util::now_secs;

/// Saving the 101st chat deletes the oldest.
const MAX_CHATS: usize = 100;
/// Decoded image bytes kept per chat; beyond it images are left out and a note is added.
const MAX_IMAGE_BYTES_PER_CHAT: u64 = 64 * 1024 * 1024;
/// The largest chat.json (and meta.json is far smaller).
const MAX_CHAT_JSON_BYTES: u64 = 16 * 1024 * 1024;
const MAX_META_BYTES: u64 = 64 * 1024;
const MAX_TITLE_CHARS: usize = 60;
const DEFAULT_TITLE: &str = "New chat";
const IMAGE_OMITTED_NOTE: &str = "[An image was not saved with this chat.]";

/// One command at a time touches the folder, so a prune never races a save.
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChatMeta {
    pub id: String,
    pub title: String,
    /// Unix seconds of the last save.
    pub updated: u64,
    pub messages: u64,
}

// --- names ------------------------------------------------------------------------------------

/// 32 lowercase hex characters: `^[0-9a-f]{32}$`.
fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// `<32 lowercase hex>.<png|jpg|webp|gif>`.
fn valid_image_name(name: &str) -> bool {
    let Some((stem, ext)) = name.split_once('.') else {
        return false;
    };
    valid_id(stem) && matches!(ext, "png" | "jpg" | "webp" | "gif")
}

fn new_id() -> Result<String, String> {
    let mut buf = [0u8; 16];
    getrandom::fill(&mut buf).map_err(|_| "A random id could not be made.".to_string())?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

fn chat_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err("That chat is not valid.".into());
    }
    Ok(root.join(id))
}

// --- files ------------------------------------------------------------------------------------

fn ensure_dir(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Writes through a temp file in the same folder, then renames it over the target.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let dir = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(std::io::ErrorKind::InvalidInput)?;
    let tmp = dir.join(format!(".{name}.tmp"));
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let written = (|| {
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

fn read_capped(path: &Path, cap: u64) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > cap {
        return None;
    }
    std::fs::read(path).ok()
}

// --- images -----------------------------------------------------------------------------------

/// The extension and MIME type from the file's first bytes; the claimed type is never trusted.
fn sniff_image(b: &[u8]) -> Option<(&'static str, &'static str)> {
    if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some(("png", "image/png"))
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(("jpg", "image/jpeg"))
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        Some(("gif", "image/gif"))
    } else if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some(("webp", "image/webp"))
    } else {
        None
    }
}

fn mime_of_ext(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" => "image/jpeg",
        "gif" => "image/gif",
        _ => "image/webp",
    }
}

fn image_name(bytes: &[u8], ext: &str) -> String {
    let digest = Sha256::digest(bytes);
    let hex: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
    format!("{hex}.{ext}")
}

/// The picture files a save will write: name, bytes.
type PendingImages = Vec<(String, Vec<u8>)>;

/// Replaces every inline image of the messages with a `{ref, mimeType}`, in memory only. An image that is not a
/// real picture, or that would take the chat past its image allowance, is dropped and the message's text gets one
/// note. Returns the names the saved chat refers to and the files to write; nothing touches the disk here, so a
/// save that is refused afterwards (too large) leaves nothing behind.
fn externalize_images(messages: &mut [Value]) -> (HashSet<String>, PendingImages) {
    let mut used: HashSet<String> = HashSet::new();
    let mut pending: PendingImages = Vec::new();
    let mut total: u64 = 0;
    for m in messages.iter_mut() {
        let Some(obj) = m.as_object_mut() else {
            continue;
        };
        let Some(Value::Array(images)) = obj.get_mut("images") else {
            continue;
        };
        let mut kept: Vec<Value> = Vec::new();
        let mut omitted = false;
        for img in std::mem::take(images) {
            let Some(data) = img.get("data").and_then(Value::as_str) else {
                omitted = true;
                continue;
            };
            let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) else {
                omitted = true;
                continue;
            };
            let Some((ext, mime)) = sniff_image(&bytes) else {
                omitted = true;
                continue;
            };
            let name = image_name(&bytes, ext);
            if !used.contains(&name) {
                if total + bytes.len() as u64 > MAX_IMAGE_BYTES_PER_CHAT {
                    omitted = true;
                    continue;
                }
                total += bytes.len() as u64;
                used.insert(name.clone());
                pending.push((name.clone(), bytes));
            }
            kept.push(json!({ "ref": name, "mimeType": mime }));
        }
        *images = kept;
        if omitted {
            let text = obj.get("text").and_then(Value::as_str).unwrap_or("");
            let note = if text.is_empty() {
                IMAGE_OMITTED_NOTE.to_string()
            } else {
                format!("{text}\n{IMAGE_OMITTED_NOTE}")
            };
            obj.insert("text".into(), Value::String(note));
        }
    }
    (used, pending)
}

/// Writes the pictures a save refers to. A file already there under its hash name is kept.
fn write_images(chat: &Path, pending: &PendingImages) -> std::io::Result<()> {
    if pending.is_empty() {
        return Ok(());
    }
    let img_dir = chat.join("img");
    ensure_dir(&img_dir)?;
    for (name, bytes) in pending {
        let path = img_dir.join(name);
        if !path.is_file() {
            write_atomic(&path, bytes)?;
        }
    }
    Ok(())
}

/// Puts the picture files back inline. A reference with a bad name, or a file that is gone, is dropped.
fn inline_images(chat: &Path, messages: &mut [Value]) {
    let img_dir = chat.join("img");
    for m in messages.iter_mut() {
        let Some(Value::Array(images)) = m.get_mut("images") else {
            continue;
        };
        let refs = std::mem::take(images);
        for r in refs {
            let Some(name) = r.get("ref").and_then(Value::as_str) else {
                continue;
            };
            if !valid_image_name(name) {
                continue;
            }
            let Some(bytes) = read_capped(&img_dir.join(name), MAX_IMAGE_BYTES_PER_CHAT) else {
                continue;
            };
            let ext = name.rsplit('.').next().unwrap_or("");
            let data = base64::engine::general_purpose::STANDARD.encode(bytes);
            images.push(json!({ "data": data, "mimeType": mime_of_ext(ext) }));
        }
    }
}

/// Deletes picture files the saved chat no longer refers to.
fn remove_unused_images(chat: &Path, used: &HashSet<String>) {
    let Ok(rd) = std::fs::read_dir(chat.join("img")) else {
        return;
    };
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if !used.contains(&name) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

// --- chats ------------------------------------------------------------------------------------

/// The title as stored: control characters and runs of spaces collapsed, at most 60 characters.
fn clean_title(title: &str) -> String {
    let flat: String = title
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    let t: String = flat.chars().take(MAX_TITLE_CHARS).collect();
    let t = t.trim().to_string();
    if t.is_empty() {
        DEFAULT_TITLE.to_string()
    } else {
        t
    }
}

fn read_meta(root: &Path, id: &str) -> Option<ChatMeta> {
    let bytes = read_capped(&root.join(id).join("meta.json"), MAX_META_BYTES)?;
    let meta: ChatMeta = serde_json::from_slice(&bytes).ok()?;
    (meta.id == id).then_some(meta)
}

/// Every chat with a readable meta.json, newest first. A damaged entry is skipped, never an error.
fn list(root: &Path) -> Vec<ChatMeta> {
    let Ok(rd) = std::fs::read_dir(root) else {
        return vec![];
    };
    let mut out: Vec<ChatMeta> = rd
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let id = e.file_name().to_str()?.to_string();
            valid_id(&id).then(|| read_meta(root, &id)).flatten()
        })
        .collect();
    out.sort_by(|a, b| b.updated.cmp(&a.updated).then_with(|| a.id.cmp(&b.id)));
    out
}

/// The ids to delete so that at most `max` chats stay, oldest first; `keep` is never chosen.
fn prune_victims(entries: &[(String, u64)], max: usize, keep: &str) -> Vec<String> {
    if entries.len() <= max {
        return vec![];
    }
    let mut by_age: Vec<&(String, u64)> = entries.iter().filter(|(id, _)| id != keep).collect();
    by_age.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));
    by_age
        .into_iter()
        .take(entries.len() - max)
        .map(|(id, _)| id.clone())
        .collect()
}

fn save(
    root: &Path,
    id: Option<&str>,
    title: &str,
    messages: Value,
    now: u64,
) -> Result<String, String> {
    let err = || "The chat could not be saved.".to_string();
    let Value::Array(mut msgs) = messages else {
        return Err("The chat could not be saved.".into());
    };
    // Only a new save (no id) creates a chat. A save naming an id needs that chat to still exist, so a save that was
    // queued when the user deleted the chat cannot bring it back.
    let (id, created) = match id {
        Some(id) => {
            chat_dir(root, id)?;
            if read_meta(root, id).is_none() {
                return Err("That chat was deleted, so it was not saved.".into());
            }
            (id.to_string(), false)
        }
        None => (new_id()?, true),
    };
    let dir = root.join(&id);
    // Everything that can refuse the save happens before anything is written.
    let (used, pending) = externalize_images(&mut msgs);
    let count = msgs.len() as u64;
    let body = serde_json::to_vec(&Value::Array(msgs)).map_err(|_| err())?;
    if body.len() as u64 > MAX_CHAT_JSON_BYTES {
        return Err("This chat is too large to save.".into());
    }
    let meta = ChatMeta {
        id: id.clone(),
        title: clean_title(title),
        updated: now,
        messages: count,
    };
    let meta_bytes = serde_json::to_vec(&meta).map_err(|_| err())?;
    // Pictures and chat.json first, meta.json last: a chat without a meta is not listed, so a half-written one stays
    // invisible. A new chat that fails part-way is removed whole, so nothing is left that no list or prune can see.
    let written = (|| -> std::io::Result<()> {
        ensure_dir(root)?;
        ensure_dir(&dir)?;
        write_images(&dir, &pending)?;
        write_atomic(&dir.join("chat.json"), &body)?;
        write_atomic(&dir.join("meta.json"), &meta_bytes)
    })();
    if written.is_err() {
        if created {
            let _ = std::fs::remove_dir_all(&dir);
        }
        return Err(err());
    }
    remove_unused_images(&dir, &used);
    let entries: Vec<(String, u64)> = list(root).into_iter().map(|m| (m.id, m.updated)).collect();
    for victim in prune_victims(&entries, MAX_CHATS, &id) {
        let _ = std::fs::remove_dir_all(root.join(victim));
    }
    Ok(id)
}

fn load(root: &Path, id: &str) -> Result<Value, String> {
    let dir = chat_dir(root, id)?;
    let missing = || "That chat could not be opened.".to_string();
    read_meta(root, id).ok_or_else(missing)?;
    let bytes = read_capped(&dir.join("chat.json"), MAX_CHAT_JSON_BYTES).ok_or_else(missing)?;
    let mut value: Value = serde_json::from_slice(&bytes).map_err(|_| missing())?;
    let Value::Array(msgs) = &mut value else {
        return Err(missing());
    };
    inline_images(&dir, msgs);
    Ok(value)
}

fn delete(root: &Path, id: &str) -> Result<(), String> {
    let dir = chat_dir(root, id)?;
    match std::fs::remove_dir_all(&dir) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("The chat could not be deleted.".into()),
    }
}

/// Removes every chat folder (named like an id); anything else in the folder is left alone.
fn delete_all(root: &Path) -> Result<(), String> {
    let Ok(rd) = std::fs::read_dir(root) else {
        return Ok(());
    };
    let mut failed = false;
    for e in rd.flatten() {
        let Some(name) = e.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if valid_id(&name) && e.file_type().is_ok_and(|t| t.is_dir()) {
            failed |= std::fs::remove_dir_all(e.path()).is_err();
        }
    }
    if failed {
        Err("Some chats could not be deleted.".into())
    } else {
        Ok(())
    }
}

// --- commands ---------------------------------------------------------------------------------

fn root_of(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_data_dir()
        .map(|d| d.join("chats"))
        .map_err(|_| "The app's data folder could not be found.".to_string())
}

/// Runs the work off the main thread, one at a time.
async fn blocking<T: Send + 'static>(
    app: AppHandle,
    f: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, AppError> {
    let root = root_of(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
        f(&root)
    })
    .await
    .map_err(|_| AppError::from("The chat task failed.".to_string()))?
    .map_err(AppError::from)
}

#[tauri::command]
pub async fn chats_list(app: AppHandle) -> Result<Vec<ChatMeta>, AppError> {
    blocking(app, |root| Ok(list(root))).await
}

#[tauri::command]
pub async fn chat_load(app: AppHandle, id: String) -> Result<Value, AppError> {
    blocking(app, move |root| load(root, &id)).await
}

/// Saves the conversation (a new chat when `id` is null) and returns its id.
#[tauri::command]
pub async fn chat_save(
    app: AppHandle,
    id: Option<String>,
    title: String,
    messages: Value,
) -> Result<String, AppError> {
    blocking(app, move |root| {
        save(root, id.as_deref(), &title, messages, now_secs())
    })
    .await
}

#[tauri::command]
pub async fn chat_delete(app: AppHandle, id: String) -> Result<(), AppError> {
    blocking(app, move |root| delete(root, &id)).await
}

#[tauri::command]
pub async fn chats_delete_all(app: AppHandle) -> Result<(), AppError> {
    blocking(app, delete_all).await
}

// --- the panel-isolation check (feature `ipc-probe`, tests only) ------------------------------

#[cfg(feature = "ipc-probe")]
pub fn titles(app: &AppHandle) -> Vec<String> {
    let Ok(root) = root_of(app) else {
        return vec![];
    };
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    list(&root).into_iter().map(|m| m.title).collect()
}

/// The chats whose titles start with `prefix`, each with its messages; every one is deleted.
#[cfg(feature = "ipc-probe")]
pub fn take_titled(app: &AppHandle, prefix: &str) -> Vec<(String, Value)> {
    let Ok(root) = root_of(app) else {
        return vec![];
    };
    let _guard = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    list(&root)
        .into_iter()
        .filter(|m| m.title.starts_with(prefix))
        .map(|m| {
            let messages = load(&root, &m.id).unwrap_or(Value::Null);
            let _ = delete(&root, &m.id);
            (m.title, messages)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("editmamei-chats-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn b64(b: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(b)
    }

    fn user(text: &str) -> Value {
        json!({ "role": "user", "text": text })
    }

    #[test]
    fn ids_and_image_names_are_checked() {
        let good = "0123456789abcdef0123456789abcdef";
        assert!(valid_id(good));
        for bad in [
            "",
            "0123456789ABCDEF0123456789ABCDEF",
            "0123456789abcdef0123456789abcde",
            "0123456789abcdef0123456789abcdef0",
            "../../../../../../etc/passwd",
            "0123456789abcdef0123456789abcde/",
            "0123456789abcdef0123456789abcde\\",
            "0123456789abcdef0123456789abcdé",
        ] {
            assert!(!valid_id(bad), "{bad}");
        }
        for ext in ["png", "jpg", "webp", "gif"] {
            assert!(valid_image_name(&format!("{good}.{ext}")));
        }
        for bad in [
            good.to_string(),
            format!("{good}.svg"),
            format!("{good}.png.exe"),
            format!("{good}.PNG"),
            format!("../{good}.png"),
            format!("a/{good}.png"),
            format!("{good}.jpeg"),
            ".png".to_string(),
        ] {
            assert!(!valid_image_name(&bad), "{bad}");
        }
    }

    #[test]
    fn commands_refuse_path_tricks() {
        let root = scratch("tricks");
        for bad in ["..", "../x", "a/b", r"..\x", "", "NOT-HEX"] {
            assert!(load(&root, bad).is_err(), "{bad}");
            assert!(delete(&root, bad).is_err(), "{bad}");
            assert!(
                save(&root, Some(bad), "t", json!([user("hi")]), 1).is_err(),
                "{bad}"
            );
        }
        assert!(!root.join("x").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_saved_chat_round_trips_with_its_images() {
        let root = scratch("roundtrip");
        let msgs = json!([
            { "role": "user", "text": "hello", "images": [{ "data": b64(PNG), "mimeType": "image/jpeg" }] },
            { "role": "tool", "callId": "c", "name": "ps_ping", "args": {}, "text": "ok", "images": [{ "data": b64(PNG), "mimeType": "image/png" }], "isError": false }
        ]);
        let id = save(&root, None, "hello", msgs, 10).unwrap();
        assert!(valid_id(&id));
        // The same picture twice is one file, named by its hash, and the claimed type is ignored.
        let files: Vec<_> = std::fs::read_dir(root.join(&id).join("img"))
            .unwrap()
            .collect();
        assert_eq!(files.len(), 1);
        let back = load(&root, &id).unwrap();
        assert_eq!(back[0]["images"][0]["data"], b64(PNG));
        assert_eq!(back[0]["images"][0]["mimeType"], "image/png");
        assert_eq!(back[1]["images"][0]["data"], b64(PNG));
        let metas = list(&root);
        assert_eq!(metas.len(), 1);
        assert_eq!(metas[0].title, "hello");
        assert_eq!(metas[0].messages, 2);
        // Saving again under the same id replaces it and drops pictures no longer used.
        save(&root, Some(&id), "hello", json!([user("only text")]), 11).unwrap();
        assert_eq!(
            std::fs::read_dir(root.join(&id).join("img"))
                .unwrap()
                .count(),
            0
        );
        assert_eq!(list(&root)[0].updated, 11);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_picture_that_is_not_one_is_left_out_with_a_note() {
        let root = scratch("magic");
        let msgs = json!([{ "role": "user", "text": "look", "images": [{ "data": b64(b"<svg onload=x>"), "mimeType": "image/png" }, { "data": "!!!not base64", "mimeType": "image/png" }] }]);
        let id = save(&root, None, "t", msgs, 1).unwrap();
        let back = load(&root, &id).unwrap();
        assert_eq!(back[0]["images"], json!([]));
        assert!(
            back[0]["text"]
                .as_str()
                .unwrap()
                .contains(IMAGE_OMITTED_NOTE)
        );
        assert!(back[0]["text"].as_str().unwrap().starts_with("look"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn images_past_the_allowance_become_a_note() {
        let root = scratch("imgcap");
        let dir = root.join("c");
        std::fs::create_dir_all(&dir).unwrap();
        let mut big = PNG.to_vec();
        big.resize(40 * 1024 * 1024, 7);
        let mut big2 = PNG.to_vec();
        big2.resize(40 * 1024 * 1024, 8);
        let mut msgs = vec![
            json!({ "role": "user", "text": "a", "images": [{ "data": b64(&big), "mimeType": "image/png" }] }),
            json!({ "role": "user", "text": "b", "images": [{ "data": b64(&big2), "mimeType": "image/png" }] }),
        ];
        let (used, pending) = externalize_images(&mut msgs);
        assert_eq!(used.len(), 1);
        assert_eq!(pending.len(), 1);
        // Nothing is written until the save commits.
        assert!(!dir.join("img").exists());
        assert_eq!(msgs[0]["images"].as_array().unwrap().len(), 1);
        assert_eq!(msgs[1]["images"], json!([]));
        assert!(
            msgs[1]["text"]
                .as_str()
                .unwrap()
                .contains(IMAGE_OMITTED_NOTE)
        );
        assert!(
            !msgs[0]["text"]
                .as_str()
                .unwrap()
                .contains(IMAGE_OMITTED_NOTE)
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_oversized_chat_is_refused_and_leaves_no_listing() {
        let root = scratch("bigjson");
        let huge = "x".repeat(MAX_CHAT_JSON_BYTES as usize + 1);
        let msgs = json!([
            { "role": "user", "text": huge, "images": [{ "data": b64(PNG), "mimeType": "image/png" }] }
        ]);
        assert!(save(&root, None, "t", msgs, 1).is_err());
        assert!(list(&root).is_empty());
        // Nothing was written: no hidden folder, no picture files.
        let left = std::fs::read_dir(&root).map(|rd| rd.count()).unwrap_or(0);
        assert_eq!(left, 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_save_for_a_deleted_chat_is_refused_and_creates_nothing() {
        let root = scratch("deleted");
        let id = save(&root, None, "t", json!([user("a")]), 1).unwrap();
        delete(&root, &id).unwrap();
        assert!(save(&root, Some(&id), "t", json!([user("a"), user("b")]), 2).is_err());
        assert!(!root.join(&id).exists());
        assert!(list(&root).is_empty());
        // The same after deleting everything.
        let id2 = save(&root, None, "t", json!([user("a")]), 3).unwrap();
        delete_all(&root).unwrap();
        assert!(save(&root, Some(&id2), "t", json!([user("a")]), 4).is_err());
        assert!(list(&root).is_empty());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_reference_with_a_bad_name_is_not_read_back() {
        let root = scratch("badref");
        let dir = root.join("c");
        std::fs::create_dir_all(dir.join("img")).unwrap();
        let outside = root.join("secret.png");
        std::fs::write(&outside, PNG).unwrap();
        let mut msgs = vec![json!({ "role": "user", "text": "x", "images": [
            { "ref": "../secret.png", "mimeType": "image/png" },
            { "ref": "0123456789abcdef0123456789abcdef.png", "mimeType": "image/png" }
        ] })];
        inline_images(&dir, &mut msgs);
        assert_eq!(msgs[0]["images"], json!([]));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn writes_are_atomic_and_leave_no_temp_file() {
        let root = scratch("atomic");
        let path = root.join("f.json");
        write_atomic(&path, b"one").unwrap();
        write_atomic(&path, b"two").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"two");
        let names: Vec<_> = std::fs::read_dir(&root)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        assert_eq!(names, vec!["f.json".to_string()]);
        // A target that cannot be written leaves the old file alone and no temp file behind.
        let blocked = root.join("dir");
        std::fs::create_dir(&blocked).unwrap();
        assert!(write_atomic(&blocked, b"x").is_err());
        assert!(!root.join(".dir.tmp").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_oldest_chats_go_first_and_the_one_just_saved_stays() {
        let e = |id: &str, t: u64| (id.to_string(), t);
        let entries = vec![e("c", 30), e("a", 10), e("b", 20), e("d", 40)];
        assert!(prune_victims(&entries, 4, "d").is_empty());
        assert_eq!(prune_victims(&entries, 3, "d"), vec!["a"]);
        assert_eq!(prune_victims(&entries, 2, "d"), vec!["a", "b"]);
        // Even when it is the oldest, the saved chat is kept.
        assert_eq!(prune_victims(&entries, 3, "a"), vec!["b"]);
    }

    #[test]
    fn saving_past_the_cap_deletes_the_oldest() {
        let root = scratch("cap");
        let first = save(&root, None, "first", json!([user("a")]), 1).unwrap();
        for i in 0..MAX_CHATS as u64 {
            save(&root, None, "n", json!([user("a")]), 2 + i).unwrap();
        }
        let metas = list(&root);
        assert_eq!(metas.len(), MAX_CHATS);
        assert!(metas.iter().all(|m| m.id != first));
        assert_eq!(metas[0].updated, 2 + MAX_CHATS as u64 - 1);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_damaged_chat_is_skipped_in_the_list() {
        let root = scratch("damaged");
        let ok = save(&root, None, "fine", json!([user("a")]), 5).unwrap();
        let bad = "ffffffffffffffffffffffffffffffff";
        std::fs::create_dir_all(root.join(bad)).unwrap();
        std::fs::write(root.join(bad).join("meta.json"), b"{ not json").unwrap();
        let wrong_id = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
        std::fs::create_dir_all(root.join(wrong_id)).unwrap();
        std::fs::write(
            root.join(wrong_id).join("meta.json"),
            format!(r#"{{"id":"{ok}","title":"x","updated":9,"messages":1}}"#),
        )
        .unwrap();
        std::fs::create_dir_all(root.join("not-an-id")).unwrap();
        std::fs::write(root.join("stray.txt"), b"x").unwrap();
        let metas = list(&root);
        assert_eq!(metas.len(), 1);
        assert_eq!(metas[0].id, ok);
        assert!(load(&root, bad).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_and_delete_all_touch_only_chat_folders() {
        let root = scratch("delete");
        let a = save(&root, None, "a", json!([user("a")]), 1).unwrap();
        let b = save(&root, None, "b", json!([user("b")]), 2).unwrap();
        delete(&root, &a).unwrap();
        delete(&root, &a).unwrap();
        assert_eq!(list(&root).len(), 1);
        std::fs::write(root.join("keep.txt"), b"x").unwrap();
        delete_all(&root).unwrap();
        assert!(list(&root).is_empty());
        assert!(!root.join(&b).exists());
        assert!(root.join("keep.txt").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn titles_are_one_clean_line_of_at_most_sixty_characters() {
        assert_eq!(clean_title("  hello \n  world  "), "hello world");
        assert_eq!(clean_title(""), DEFAULT_TITLE);
        assert_eq!(clean_title("\u{7}\u{0}"), DEFAULT_TITLE);
        let long = "é".repeat(90);
        assert_eq!(clean_title(&long).chars().count(), 60);
    }

    #[cfg(unix)]
    #[test]
    fn files_are_private_on_unix() {
        use std::os::unix::fs::PermissionsExt;
        let root = scratch("perms");
        let msgs = json!([{ "role": "user", "text": "x", "images": [{ "data": b64(PNG), "mimeType": "image/png" }] }]);
        let id = save(&root, None, "t", msgs, 1).unwrap();
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let dir = root.join(&id);
        assert_eq!(mode(&dir), 0o700);
        assert_eq!(mode(&dir.join("img")), 0o700);
        assert_eq!(mode(&dir.join("chat.json")), 0o600);
        assert_eq!(mode(&dir.join("meta.json")), 0o600);
        for e in std::fs::read_dir(dir.join("img")).unwrap() {
            assert_eq!(mode(&e.unwrap().path()), 0o600);
        }
        let _ = std::fs::remove_dir_all(&root);
    }
}

//! Files the chat touches on the person's own action: a path in a reply they click, and a file they drop on the chat.
//!
//! A click on a path written by the model must never start a program. So a click opens only kinds of file that open
//! in a viewer or an editor (photos, PSDs, videos, PDFs, text); anything else, a program, a script or a shortcut
//! included, is only shown in its folder. Network paths are refused outright: opening one can send the Windows
//! sign-in to another computer.

use base64::Engine as _;
use serde::Serialize;
use std::path::{Path, PathBuf};

use crate::error::AppError;

const MAX_PATH_LEN: usize = 1024;
/// A photo bigger than this is refused; the window shrinks the rest before the model sees them.
const MAX_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
/// Text past this is not something to paste into a conversation.
const MAX_TEXT_BYTES: u64 = 512 * 1024;

/// What a click opens in its own app. Everything else only shows in its folder (a CSV too: spreadsheet apps can
/// run what is in one).
const OPEN_EXTS: &[&str] = &[
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "psd", "psb", "heic", "heif",
    "avif", "xcf", "pdf", "mp4", "mov", "m4v", "webm", "txt", "md",
];
/// Photos the model can be shown.
const IMAGE_TYPES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("webp", "image/webp"),
    ("gif", "image/gif"),
];
/// Files whose text goes into the conversation.
const TEXT_EXTS: &[&str] = &[
    "txt", "md", "markdown", "csv", "tsv", "json", "yaml", "yml", "xml", "log", "ini", "toml",
    "html", "htm", "css", "js", "ts", "py", "svg",
];
/// Files the model is only told the path of, for the editor to open.
const EDITOR_EXTS: &[&str] = &[
    "psd", "psb", "tif", "tiff", "xcf", "bmp", "heic", "heif", "avif", "dng", "cr2", "cr3", "nef",
    "arw", "raf", "orf", "rw2", "pef", "srw",
];

fn ext_of(p: &Path) -> String {
    p.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// A path whose text already names another computer. Windows reads any two leading separators, in any
/// mix (`\\`, `//`, `/\`, `\/`), as a share; on a Mac, `/net/<host>` and `/Network/` mount one the moment
/// they are touched.
fn is_network_text(raw: &str) -> bool {
    let sep = |c: Option<char>| matches!(c, Some('\\' | '/'));
    let mut chars = raw.chars();
    let share = sep(chars.next()) && sep(chars.next());
    #[cfg(not(windows))]
    let share = share || under_automount(raw);
    share
}

/// The Mac's automount folders, judged on the path's parts rather than its text: `/./net/host` names the
/// same place as `/net/host`, and resolving it mounts it. (A `..` part is refused in check_raw.)
#[cfg_attr(windows, allow(dead_code))]
fn under_automount(raw: &str) -> bool {
    use std::path::Component;
    let first = Path::new(raw).components().find_map(|c| match c {
        Component::Normal(n) => Some(n.to_string_lossy().to_ascii_lowercase()),
        _ => None,
    });
    raw.starts_with('/') && matches!(first.as_deref(), Some("net" | "network"))
}

/// Checks the text of a path before anything touches the disk: absolute, short, no control characters, not a
/// network or device path.
fn check_raw(raw: &str) -> Result<&Path, String> {
    if raw.is_empty() || raw.len() > MAX_PATH_LEN || raw.chars().any(char::is_control) {
        return Err("That is not a file path the app can open.".into());
    }
    if is_network_text(raw) {
        return Err("Network paths are not opened from the chat.".into());
    }
    // A step up (`..`) can lead anywhere once resolved, so it is not judged by its text: refused.
    if Path::new(raw)
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("That is not a file path the app can open.".into());
    }
    // A colon past the drive names an NTFS stream (`photo.jpg:other`), never a plain file.
    #[cfg(windows)]
    if raw.get(2..).is_some_and(|rest| rest.contains(':')) {
        return Err("That is not a file path the app can open.".into());
    }
    let p = Path::new(raw);
    if !p.is_absolute() {
        return Err("That is not a full file path.".into());
    }
    Ok(p)
}

/// The resolved local path, or why not. A link that leads to a network share is refused like a network path.
pub(crate) fn local_path(raw: &str) -> Result<PathBuf, String> {
    let p = check_raw(raw)?;
    let canon = std::fs::canonicalize(p).map_err(|_| "That file is not there.".to_string())?;
    strip_verbatim(&canon)
}

/// Windows resolves a drive path to `\\?\C:\...` and a share to `\\?\UNC\...`: keep the first as a plain path.
#[cfg(windows)]
fn strip_verbatim(canon: &Path) -> Result<PathBuf, String> {
    let s = canon.to_string_lossy();
    let rest = s.strip_prefix(r"\\?\").unwrap_or(&s);
    let b = rest.as_bytes();
    if b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\' {
        Ok(PathBuf::from(rest))
    } else {
        Err("Network paths are not opened from the chat.".into())
    }
}

#[cfg(not(windows))]
fn strip_verbatim(canon: &Path) -> Result<PathBuf, String> {
    Ok(canon.to_path_buf())
}

#[derive(Debug, PartialEq)]
enum Action {
    Open,
    Show,
}

/// A folder opens in the file manager, except one with an extension: on a Mac that is a program (`Name.app`).
fn action_for(p: &Path, is_dir: bool) -> Action {
    if is_dir {
        return if p.extension().is_some() {
            Action::Show
        } else {
            Action::Open
        };
    }
    if OPEN_EXTS.contains(&ext_of(p).as_str()) {
        Action::Open
    } else {
        Action::Show
    }
}

/// Opens a path from the chat: a photo, video, document or folder in its app, anything else shown in its folder.
/// Returns "opened" or "shown".
#[tauri::command]
pub fn open_chat_path(path: String) -> Result<&'static str, AppError> {
    let p = local_path(&path)?;
    let meta = std::fs::metadata(&p).map_err(|_| "That file is not there.".to_string())?;
    match action_for(&p, meta.is_dir()) {
        Action::Open => {
            tauri_plugin_opener::open_path(&p, None::<&str>)
                .map_err(|_| "The file could not be opened.".to_string())?;
            Ok("opened")
        }
        Action::Show => {
            tauri_plugin_opener::reveal_item_in_dir(&p)
                .map_err(|_| "The file's folder could not be opened.".to_string())?;
            Ok("shown")
        }
    }
}

/// The path with its links followed, for the chat's folder grant: a call's files count as inside a folder the person
/// allowed only when their resolved paths are, so a link inside that folder cannot lead the grant somewhere else.
/// Refused when the path is not there or resolves off this computer's own drives.
/// Runs off the window's thread: resolving a path on a sleeping drive can take seconds.
#[tauri::command]
pub async fn real_path(path: String) -> Result<String, AppError> {
    tauri::async_runtime::spawn_blocking(move || local_path(&path))
        .await
        .map_err(|_| AppError::from("The path could not be resolved."))?
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(AppError::from)
}

/// Whether anything is at the path itself, a link included, whether or not it leads anywhere. The chat's save check
/// asks this when a path does not resolve: a dangling link counts as "there", because a save writes through it.
/// A path that cannot be checked counts as there too (the save then asks).
fn entry_at(raw: &str) -> bool {
    match check_raw(raw) {
        Ok(p) => match std::fs::symlink_metadata(p) {
            Ok(_) => true,
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
        },
        Err(_) => true,
    }
}

#[tauri::command]
pub async fn path_entry(path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || entry_at(&path))
        .await
        .unwrap_or(true)
}

/// Top-level Unix folders that hold the system, not a person's files. `/var` is judged apart (`/var/home` is a home).
const SYSTEM_TOP: &[&str] = &[
    "bin",
    "boot",
    "dev",
    "etc",
    "lib",
    "lib32",
    "lib64",
    "libx32",
    "proc",
    "sbin",
    "sys",
    "usr",
    "system",
    "library",
    "applications",
    "cores",
];

/// Whether `p` (resolved) is, or is inside, the operating system's own folders.
fn in_system_folder(p: &Path, windows_roots: &[PathBuf]) -> bool {
    let low = |s: &Path| s.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    if cfg!(windows) {
        let me = low(p);
        return windows_roots.iter().any(|r| {
            let r = low(r);
            let r = r.trim_end_matches('\\');
            me == r || me.starts_with(&format!("{r}\\"))
        });
    }
    let mut parts = p.components().filter_map(|c| match c {
        std::path::Component::Normal(n) => Some(n.to_string_lossy().to_ascii_lowercase()),
        _ => None,
    });
    match parts.next().as_deref() {
        Some("var") => parts.next().as_deref() != Some("home") && p.starts_with("/var"),
        // macOS resolves /tmp and /var/folders (where a person's temp files live) under /private.
        Some("private") if p.starts_with("/") => match parts.next().as_deref() {
            Some("tmp") => false,
            Some("var") => parts.next().as_deref() != Some("folders"),
            _ => true,
        },
        Some(first) => p.starts_with("/") && SYSTEM_TOP.contains(&first),
        None => false,
    }
}

/// The Windows folders that belong to the system (from the environment, with the usual defaults).
pub(crate) fn windows_system_roots() -> Vec<PathBuf> {
    let env = |k: &str, d: &str| PathBuf::from(std::env::var(k).unwrap_or_else(|_| d.to_string()));
    vec![
        env("SystemRoot", r"C:\Windows"),
        env("ProgramFiles", r"C:\Program Files"),
        env("ProgramFiles(x86)", r"C:\Program Files (x86)"),
        env("ProgramData", r"C:\ProgramData"),
    ]
}

/// Whether a folder can be saved as the working folder or the export folder: its text has no control character, it is
/// there and is a folder, and it is not a drive or system folder. The reason is a sentence for the person.
pub(crate) fn check_folder_at(raw: &str, windows_roots: &[PathBuf]) -> Result<(), String> {
    if raw.chars().any(char::is_control) {
        return Err(
            "That path has a line break or another hidden character in it. Type it again.".into(),
        );
    }
    let p = check_raw(raw).map_err(|_| "Type a full folder path.".to_string())?;
    let meta = std::fs::metadata(p).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "That folder does not exist. Make it first, or pick another.".to_string()
        } else {
            "That folder cannot be opened. Pick another.".to_string()
        }
    })?;
    if !meta.is_dir() {
        return Err("That is a file, not a folder.".into());
    }
    let canon = local_path(raw).map_err(|_| "Network folders cannot be used here.".to_string())?;
    let has_name = canon
        .components()
        .any(|c| matches!(c, std::path::Component::Normal(_)));
    if !has_name || in_system_folder(&canon, windows_roots) {
        return Err("That is a drive or system folder. Pick one of your own folders.".into());
    }
    Ok(())
}

/// Checks a folder before the window saves it as a setting.
#[tauri::command]
pub async fn check_folder(path: String) -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(move || check_folder_at(&path, &windows_system_roots()))
        .await
        .map_err(|_| AppError::from("The folder could not be checked.".to_string()))?
        .map_err(AppError::from)
}

/// A file attached to the chat. `kind` is "image" (with `mime` and base64 `data`), "text" (with `text`) or "file"
/// (only the path, for the editor to open).
#[derive(Debug, Serialize)]
pub struct Attachment {
    pub name: String,
    pub kind: &'static str,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mime: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// A document's page count, when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<u32>,
}

/// Reads at most `limit` bytes: a file that grew since its size was checked is refused, not read whole.
fn read_capped(p: &Path, limit: u64, name: &str, too_big: &str) -> Result<Vec<u8>, String> {
    use std::io::Read as _;
    let file = std::fs::File::open(p).map_err(|_| format!("{name} could not be read."))?;
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| format!("{name} could not be read."))?;
    if bytes.len() as u64 > limit {
        return Err(too_big.to_string());
    }
    Ok(bytes)
}

/// Text in UTF-8 (with or without a byte-order mark) or UTF-16 with a mark, as Windows Notepad saves it.
fn decode_text(bytes: &[u8]) -> Option<String> {
    let utf16 = |le: bool| {
        let units = bytes[2..].as_chunks::<2>().0.iter().map(|&pair| {
            if le {
                u16::from_le_bytes(pair)
            } else {
                u16::from_be_bytes(pair)
            }
        });
        char::decode_utf16(units)
            .collect::<Result<String, _>>()
            .ok()
    };
    match bytes {
        [0xEF, 0xBB, 0xBF, rest @ ..] => String::from_utf8(rest.to_vec()).ok(),
        [0xFF, 0xFE, ..] if bytes.len().is_multiple_of(2) => utf16(true),
        [0xFE, 0xFF, ..] if bytes.len().is_multiple_of(2) => utf16(false),
        _ => String::from_utf8(bytes.to_vec()).ok(),
    }
}

fn read_attachment_at(raw: &str) -> Result<Attachment, String> {
    let p = local_path(raw)?;
    let meta = std::fs::metadata(&p).map_err(|_| "That file is not there.".to_string())?;
    if !meta.is_file() {
        return Err("Only files can be attached, not folders.".into());
    }
    let name = p
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let path = p.to_string_lossy().into_owned();
    let ext = ext_of(&p);
    if let Some((_, mime)) = IMAGE_TYPES.iter().find(|(e, _)| *e == ext) {
        let too_big = format!("{name} is over 25 MB, too big to attach.");
        if meta.len() > MAX_IMAGE_BYTES {
            return Err(too_big);
        }
        crate::remote::bring(&p);
        let bytes = read_capped(&p, MAX_IMAGE_BYTES, &name, &too_big)?;
        return Ok(Attachment {
            name,
            kind: "image",
            path,
            mime: Some(mime),
            data: Some(base64::engine::general_purpose::STANDARD.encode(bytes)),
            text: None,
            pages: None,
        });
    }
    if TEXT_EXTS.contains(&ext.as_str()) {
        let too_big = format!("{name} is over 512 KB, too long to attach.");
        if meta.len() > MAX_TEXT_BYTES {
            return Err(too_big);
        }
        let bytes = read_capped(&p, MAX_TEXT_BYTES, &name, &too_big)?;
        let text = decode_text(&bytes).ok_or_else(|| format!("{name} is not plain text."))?;
        return Ok(Attachment {
            name,
            kind: "text",
            path,
            mime: None,
            data: None,
            text: Some(text),
            pages: None,
        });
    }
    if let Some(kind) = crate::documents::DocKind::of_ext(&ext) {
        let too_big = format!("{name} is over 20 MB, too big to attach.");
        if meta.len() > crate::documents::MAX_DOC_BYTES {
            return Err(too_big);
        }
        let bytes = read_capped(&p, crate::documents::MAX_DOC_BYTES, &name, &too_big)?;
        let doc = crate::documents::read_document_bytes(&name, kind, &bytes)?;
        return Ok(Attachment {
            name,
            kind: "document",
            path,
            mime: doc.pdf.is_some().then_some("application/pdf"),
            data: doc.pdf,
            text: Some(doc.text),
            pages: doc.pages,
        });
    }
    if EDITOR_EXTS.contains(&ext.as_str()) {
        return Ok(Attachment {
            name,
            kind: "file",
            path,
            mime: None,
            data: None,
            text: None,
            pages: None,
        });
    }
    Err(format!(
        "{name} can't be attached. Attach photos, PDFs, Word documents, text or Markdown files, or files your editor opens (PSD, TIFF, raw)."
    ))
}

/// Reads a file the person dropped on the chat, off the window's thread.
#[tauri::command]
pub async fn read_attachment(path: String) -> Result<Attachment, AppError> {
    tauri::async_runtime::spawn_blocking(move || read_attachment_at(&path))
        .await
        .map_err(|_| AppError::from("The file could not be read."))?
        .map_err(AppError::from)
}

/// Makes `dir` (and its parents) and leaves it readable by this user alone. A link in its place is refused, so the
/// folder can't be pointed somewhere else.
pub(crate) fn private_dir(dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let meta = std::fs::symlink_metadata(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    if !meta.is_dir() {
        return Err(format!("{} is not a folder", dir.display()));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    Ok(dir.to_path_buf())
}

/// The chat's folder for temporary files: `work` in the app's cache folder, readable by this user alone on every
/// platform (Linux's `/tmp` is shared by every account). Not `$XDG_RUNTIME_DIR`: the GIMP Flatpak can't see it.
#[tauri::command]
pub fn chat_work_dir(app: tauri::AppHandle) -> Result<String, AppError> {
    use tauri::Manager;
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| AppError::from("The app's cache folder is unknown."))?;
    private_dir(&cache.join("work"))
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(AppError::from)
}

/// The chat's paperclip: the system's file picker, over the window. It answers only the paths the person chose
/// (none when they cancel), the same as a drop: each one is then read through `read_attachment` and its rules.
/// The window takes no argument here, so it cannot steer the picker to a folder or a file.
#[tauri::command]
pub async fn pick_attachments(window: tauri::WebviewWindow) -> Result<Vec<String>, AppError> {
    use tauri_plugin_dialog::DialogExt;
    tauri::async_runtime::spawn_blocking(move || {
        window
            .dialog()
            .file()
            .set_title("Attach files")
            .set_parent(&window)
            .blocking_pick_files()
    })
    .await
    .map_err(|_| AppError::from("The file picker could not be opened."))
    .map(|picked| {
        picked
            .unwrap_or_default()
            .into_iter()
            .filter_map(|p| p.into_path().ok())
            .map(|p| p.to_string_lossy().into_owned())
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_setting_must_be_a_real_folder_with_clean_text() {
        let root = std::env::temp_dir().join(format!("em-folder-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = root.join("ok");
        std::fs::create_dir_all(&dir).unwrap();
        let file = root.join("file.txt");
        std::fs::write(&file, "x").unwrap();
        let none: Vec<PathBuf> = vec![];
        let check = |p: &Path| check_folder_at(&p.to_string_lossy(), &none);
        assert!(check(&dir).is_ok());
        assert!(check(&file).unwrap_err().contains("file, not a folder"));
        assert!(
            check(&root.join("missing"))
                .unwrap_err()
                .contains("does not exist")
        );
        // A control character is refused, never turned into a space.
        let with_newline = format!("{}\n{}", dir.to_string_lossy(), "x");
        assert!(
            check_folder_at(&with_newline, &none)
                .unwrap_err()
                .contains("hidden character")
        );
        assert!(check_folder_at("relative/path", &none).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_drive_root_or_system_folder_is_refused() {
        let root = std::env::temp_dir().join(format!("em-sysfolder-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let sys = root.join("WinLike").join("System32");
        std::fs::create_dir_all(&sys).unwrap();
        let roots =
            vec![strip_verbatim(&std::fs::canonicalize(root.join("WinLike")).unwrap()).unwrap()];
        if cfg!(windows) {
            assert!(
                check_folder_at(&sys.to_string_lossy(), &roots)
                    .unwrap_err()
                    .contains("system folder")
            );
            assert!(check_folder_at(&root.join("WinLike").to_string_lossy(), &roots).is_err());
            assert!(
                check_folder_at("C:\\", &[])
                    .unwrap_err()
                    .contains("drive or system folder")
            );
        } else {
            assert!(
                check_folder_at("/", &[])
                    .unwrap_err()
                    .contains("drive or system folder")
            );
            assert!(check_folder_at("/usr", &[]).is_err());
            assert!(check_folder_at("/etc", &[]).is_err());
        }
        assert!(!in_system_folder(Path::new("/var/home/me/Pictures"), &[]) || cfg!(windows));
        if !cfg!(windows) {
            // macOS keeps temp files under /private; the system parts of it stay refused.
            for ok in ["/private/tmp/x", "/private/var/folders/ab/cd/T/x"] {
                assert!(!in_system_folder(Path::new(ok), &[]), "{ok}");
            }
            for bad in [
                "/private",
                "/private/etc",
                "/private/etc/x",
                "/private/var",
                "/private/var/db",
            ] {
                assert!(in_system_folder(Path::new(bad), &[]), "{bad}");
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_work_folder_is_made_private_and_a_link_is_refused() {
        let root = std::env::temp_dir().join(format!("em-work-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let dir = root.join("cache").join("work");
        assert_eq!(private_dir(&dir).unwrap(), dir);
        assert!(dir.is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
            private_dir(&dir).unwrap();
            let mode = std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700);
            let link = root.join("link");
            std::os::unix::fs::symlink(&dir, &link).unwrap();
            assert!(private_dir(&link).is_err());
        }
        std::fs::write(root.join("file"), b"x").unwrap();
        assert!(private_dir(&root.join("file")).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_entry_is_there_when_a_file_or_any_link_is() {
        let dir = std::env::temp_dir().join(format!("em-entry-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.png");
        std::fs::write(&file, b"x").unwrap();
        assert!(entry_at(&file.to_string_lossy()));
        assert!(!entry_at(&dir.join("new.png").to_string_lossy()));
        assert!(
            entry_at("relative/a.png"),
            "a path that cannot be checked counts as there"
        );
        let link = dir.join("dangling.png");
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(dir.join("missing-target.png"), &link).is_ok();
        #[cfg(windows)]
        let made =
            std::os::windows::fs::symlink_file(dir.join("missing-target.png"), &link).is_ok();
        if made {
            assert!(std::fs::canonicalize(&link).is_err());
            assert!(
                entry_at(&link.to_string_lossy()),
                "a dangling link is there"
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn network_device_and_relative_paths_are_refused_before_the_disk() {
        for raw in [
            r"\\server\share\photo.jpg",
            "//server/share/photo.jpg",
            r"/\server\share\photo.jpg",
            r"\/server/share/photo.jpg",
            r"\\?\C:\photo.jpg",
            r"\\?\UNC\server\share\photo.jpg",
            "photo.jpg",
            "",
            "C:\\a\u{0007}b.jpg",
        ] {
            assert!(check_raw(raw).is_err(), "{raw:?} was accepted");
        }
        assert!(check_raw(&"a".repeat(2000)).is_err());
        for raw in [r"/\server\share\a.jpg", r"\/server/share/a.jpg"] {
            assert!(check_raw(raw).unwrap_err().contains("Network"), "{raw:?}");
        }
        for raw in [r"C:\Users\..\..\x\a.jpg", "/Users/../x/a.jpg"] {
            assert!(check_raw(raw).is_err(), "{raw:?} was accepted");
        }
    }

    #[test]
    fn automount_folders_are_found_by_their_parts() {
        for raw in [
            "/net/h/a.jpg",
            "/./net/h/a.jpg",
            "/././Network/S/x/a.jpg",
            "/NET/h",
        ] {
            assert!(under_automount(raw), "{raw:?}");
        }
        for raw in [
            "/Users/me/net/a.jpg",
            "/Users/me/network/a.jpg",
            "net/h/a.jpg",
            r"C:\net\a.jpg",
        ] {
            assert!(!under_automount(raw), "{raw:?}");
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn mac_automount_paths_are_network_paths() {
        for raw in [
            "/net/evil.example/export/a.jpg",
            "/Network/Servers/x/a.jpg",
            "/NET/host/a.jpg",
            "/./net/evil.example/a.jpg",
            "/././Network/Servers/x/a.jpg",
        ] {
            assert!(check_raw(raw).unwrap_err().contains("Network"), "{raw:?}");
        }
        assert!(check_raw("/Users/../net/evil.example/a.jpg").is_err());
        assert!(check_raw("/Users/me/network/a.jpg").is_ok());
    }

    #[cfg(windows)]
    #[test]
    fn streams_are_refused_and_only_drive_paths_survive_resolving() {
        assert!(check_raw(r"C:\x\evil.exe:a.jpg").is_err());
        assert!(check_raw(r"C:\x\photo.jpg").is_ok());
        assert_eq!(
            strip_verbatim(Path::new(r"\\?\C:\a\b.jpg")).unwrap(),
            PathBuf::from(r"C:\a\b.jpg")
        );
        for canon in [
            r"\\?\UNC\srv\share\a.jpg",
            r"\\?\GLOBALROOT\Device\HarddiskVolume1\a.jpg",
            r"\\?\Volume{0b1c2d3e-0000-0000-0000-000000000000}\a.jpg",
            r"\\srv\share\a.jpg",
        ] {
            assert!(strip_verbatim(Path::new(canon)).is_err(), "{canon:?}");
        }
    }

    #[test]
    fn programs_scripts_and_shortcuts_are_only_shown() {
        for name in [
            "setup.exe",
            "run.bat",
            "x.cmd",
            "a.ps1",
            "s.lnk",
            "u.url",
            "page.html",
            "x.svg",
            "x.js",
            "sheet.csv",
            "noext",
        ] {
            assert_eq!(action_for(Path::new(name), false), Action::Show, "{name}");
        }
        for name in ["photo.JPG", "edit.psd", "clip.mp4", "doc.pdf", "notes.md"] {
            assert_eq!(action_for(Path::new(name), false), Action::Open, "{name}");
        }
        assert_eq!(action_for(Path::new("Photos"), true), Action::Open);
        assert_eq!(action_for(Path::new("Evil.app"), true), Action::Show);
    }

    fn temp_file(name: &str, bytes: &[u8]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("editmamei-files-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join(name);
        std::fs::write(&p, bytes).unwrap();
        p
    }

    #[test]
    fn attachments_by_kind() {
        let png = temp_file("a.png", &[0x89, b'P', b'N', b'G']);
        let a = read_attachment_at(&png.to_string_lossy()).unwrap();
        assert_eq!((a.kind, a.mime), ("image", Some("image/png")));
        assert_eq!(a.data.as_deref(), Some("iVBORw=="));

        let md = temp_file("n.md", "# Notes\nhello".as_bytes());
        let a = read_attachment_at(&md.to_string_lossy()).unwrap();
        assert_eq!(
            (a.kind, a.text.as_deref()),
            ("text", Some("# Notes\nhello"))
        );

        let psd = temp_file("e.psd", b"8BPS");
        let a = read_attachment_at(&psd.to_string_lossy()).unwrap();
        assert_eq!(a.kind, "file");
        assert!(a.data.is_none() && a.text.is_none());

        let exe = temp_file("x.exe", b"MZ");
        assert!(read_attachment_at(&exe.to_string_lossy()).is_err());

        let bin = temp_file("b.txt", &[0xff, 0xfe, 0x00]);
        assert!(
            read_attachment_at(&bin.to_string_lossy())
                .unwrap_err()
                .contains("not plain text")
        );

        // Notepad's UTF-16 and UTF-8 with a byte-order mark are text too.
        let mut utf16 = vec![0xFF, 0xFE];
        utf16.extend("hé".encode_utf16().flat_map(u16::to_le_bytes));
        let a = read_attachment_at(&temp_file("w.txt", &utf16).to_string_lossy()).unwrap();
        assert_eq!(a.text.as_deref(), Some("hé"));
        let a = read_attachment_at(&temp_file("bom.csv", b"\xEF\xBB\xBFa,b").to_string_lossy())
            .unwrap();
        assert_eq!(a.text.as_deref(), Some("a,b"));

        let dir = png.parent().unwrap().to_path_buf();
        assert!(
            read_attachment_at(&dir.to_string_lossy())
                .unwrap_err()
                .contains("not folders")
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_read_stops_at_the_limit() {
        let dir = std::env::temp_dir().join(format!("editmamei-files-cap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("big.txt");
        std::fs::write(&p, vec![b'a'; 11]).unwrap();
        assert_eq!(
            read_capped(&p, 10, "big.txt", "too big").unwrap_err(),
            "too big"
        );
        assert_eq!(read_capped(&p, 11, "big.txt", "too big").unwrap().len(), 11);
        let _ = std::fs::remove_dir_all(dir);
    }
}

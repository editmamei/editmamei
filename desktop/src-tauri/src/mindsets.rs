//! Mindsets are `.mindset` files in `~/.editmamei/mindsets`, kept and read by the engine. Importing or sharing one is
//! copying the file in or out of that folder, so the window only asks to see the folder: a fixed path, created when it
//! is missing, opened in the system file manager. The window names no path and gets no file or opener permission.

use base64::Engine as _;
use std::path::{Path, PathBuf};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

use crate::error::AppError;

/// The folder the engine keeps the user's own mindsets in.
fn mindsets_dir(home: &Path) -> PathBuf {
    home.join(".editmamei").join("mindsets")
}

/// Creates the folder when it is missing and opens it in the file manager. Returns its path, to show in the window.
#[tauri::command]
pub fn mindsets_open_folder(app: AppHandle) -> Result<String, AppError> {
    let home = app
        .path()
        .home_dir()
        .map_err(|_| "Your home folder could not be found.".to_string())?;
    let dir = mindsets_dir(&home);
    std::fs::create_dir_all(&dir)
        .map_err(|_| "The mindsets folder could not be created.".to_string())?;
    tauri_plugin_opener::open_path(&dir, None::<&str>)
        .map_err(|_| "The folder could not be opened.".to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// The teaser catalog and its pictures are made at build time (`scripts/mindset-teasers.mjs`) and bundled as resources;
/// they are not in the source tree. A Free user's Mindsets preview reads them; a build without them shows an empty preview.
const TEASERS_DIR: &str = "teasers";
const CATALOG_FILE: &str = "mindsets.json";
const MAX_CATALOG_BYTES: u64 = 1024 * 1024;
const MAX_IMAGE_BYTES: u64 = 3 * 1024 * 1024;

/// The catalog's JSON text, or `None` when this build has none.
#[tauri::command]
pub fn mindset_teasers(app: AppHandle) -> Result<Option<String>, AppError> {
    let path = app
        .path()
        .resolve(
            format!("{TEASERS_DIR}/{CATALOG_FILE}"),
            BaseDirectory::Resource,
        )
        .map_err(|_| "The mindset previews could not be found.".to_string())?;
    Ok(read_capped(&path, MAX_CATALOG_BYTES))
}

/// One before or after picture of the catalog, as a data URL. Only a plain file name in the teasers folder.
#[tauri::command]
pub fn mindset_teaser_image(app: AppHandle, file: String) -> Result<Option<String>, AppError> {
    let mime =
        image_mime(&file).ok_or_else(|| "That picture is not one of the previews.".to_string())?;
    let path = app
        .path()
        .resolve(
            format!("{TEASERS_DIR}/images/{file}"),
            BaseDirectory::Resource,
        )
        .map_err(|_| "The mindset previews could not be found.".to_string())?;
    let Some(bytes) = read_bytes_capped(&path, MAX_IMAGE_BYTES) else {
        return Ok(None);
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(Some(format!("data:{mime};base64,{b64}")))
}

fn read_bytes_capped(path: &Path, cap: u64) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > cap {
        return None;
    }
    std::fs::read(path).ok()
}

fn read_capped(path: &Path, cap: u64) -> Option<String> {
    String::from_utf8(read_bytes_capped(path, cap)?).ok()
}

/// The MIME type for a bare file name (letters, digits, `-`, `_`, one extension of png, jpg or webp); `None` for anything else.
fn image_mime(file: &str) -> Option<&'static str> {
    let (stem, ext) = file.rsplit_once('.')?;
    if stem.is_empty()
        || !stem
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_picture_names_are_served() {
        assert_eq!(
            image_mime("darkroom_printer-before.jpg"),
            Some("image/jpeg")
        );
        assert_eq!(image_mime("a-after.PNG"), Some("image/png"));
        assert_eq!(image_mime("x.webp"), Some("image/webp"));
        for bad in [
            "../x.png",
            "a/b.png",
            r"a\b.png",
            ".png",
            "x.svg",
            "x",
            "x.png.exe",
            "x y.png",
            "C:x.png",
            "",
        ] {
            assert_eq!(image_mime(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_missing_or_oversize_file_reads_as_none() {
        let dir = std::env::temp_dir().join(format!("editmamei-teasers-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("mindsets.json");
        assert_eq!(read_capped(&file, 100), None);
        std::fs::write(&file, "{\"mindsets\":[]}").unwrap();
        assert_eq!(
            read_capped(&file, 100).as_deref(),
            Some("{\"mindsets\":[]}")
        );
        assert_eq!(read_capped(&file, 4), None);
        assert_eq!(read_capped(&dir, 100), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_folder_is_the_engines_own() {
        let dir = mindsets_dir(Path::new("home"));
        assert_eq!(dir, Path::new("home").join(".editmamei").join("mindsets"));
    }
}

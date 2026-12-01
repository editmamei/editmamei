//! Mindsets are `.mindset` files in `~/.editmamei/mindsets`, kept and read by the engine. Importing or sharing one is
//! copying the file in or out of that folder, so the window only asks to see the folder: a fixed path, created when it
//! is missing, opened in the system file manager. The window names no path and gets no file or opener permission.

use std::path::{Path, PathBuf};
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folder_is_the_engines_own() {
        let dir = mindsets_dir(Path::new("home"));
        assert_eq!(dir, Path::new("home").join(".editmamei").join("mindsets"));
    }
}

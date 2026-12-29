//! Opens a photo in the window of GIMP or PhotoCraft, as a double-click on it would. For an AI app and the chat the engine
//! works in a copy of these two that may have no window, so a photo that a person opens to edit by hand does not go that
//! way. Photoshop is not here: the engine uses the one the person has open.
//!
//! The window names one of the two editors and a photo. Which program that is comes from the engine's own search.

use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::error::AppError;

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Editor {
    Gimp,
    Photocraft,
}

impl Editor {
    fn id(self) -> &'static str {
        match self {
            Self::Gimp => "gimp",
            Self::Photocraft => "photocraft",
        }
    }
    fn name(self) -> &'static str {
        match self {
            Self::Gimp => "GIMP",
            Self::Photocraft => "PhotoCraft",
        }
    }
}

/// Where the engine found the program it runs, from its status report.
fn found(report: &str, editor: Editor) -> Option<String> {
    let v: serde_json::Value = serde_json::from_str(report.trim()).ok()?;
    let at = v["editors"][editor.id()]["path"].as_str()?;
    (!at.is_empty()).then(|| at.to_string())
}

/// The program with a window that belongs to the one at `at`, and what goes before the photo. None when it is not there.
fn windowed(
    editor: Editor,
    at: &str,
    mac: bool,
    there: impl Fn(&str) -> bool,
) -> Option<(String, Vec<String>)> {
    if editor == Editor::Gimp && (at == "flatpak" || at.ends_with("/org.gimp.GIMP")) {
        return Some(("flatpak".into(), vec!["run".into(), "org.gimp.GIMP".into()]));
    }
    if let Some(end) = at.find(".app/Contents/").filter(|_| mac) {
        let app = &at[..end + ".app".len()];
        return Some(("/usr/bin/open".into(), vec!["-a".into(), app.into()]));
    }
    let cut = at.rfind(['/', '\\']).map_or(0, |i| i + 1);
    let (dir, file) = at.split_at(cut);
    let file = match editor {
        Editor::Gimp => file.replacen("gimp-console", "gimp", 1),
        // An AppImage opens its window unless it is asked for the other program in it.
        Editor::Photocraft => file.replacen("photocraft-cli", "photocraft", 1),
    };
    let program = format!("{dir}{file}");
    there(&program).then_some((program, vec![]))
}

/// The photo, when it is one on this computer.
fn photo(raw: &str) -> Result<PathBuf, String> {
    let at = crate::files::local_path(raw)
        .map_err(|_| "The photo could not be found on this computer.".to_string())?;
    if !at.is_file() || !crate::remote::is_photo(&at) {
        return Err("That is not a photo.".into());
    }
    Ok(at)
}

fn start(editor: Editor, program: &str, before: &[String], photo: &Path) -> Result<(), String> {
    let no = |_| format!("{} could not be started.", editor.name());
    let mut child = Command::new(program)
        .args(before)
        .arg(photo)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(no)?;
    if program == "/usr/bin/open" {
        // It ends at once, and says whether the app took the photo.
        let took = child.wait().map_err(no)?;
        return if took.success() {
            Ok(())
        } else {
            Err(format!("{} could not open the photo.", editor.name()))
        };
    }
    // Someone has to ask how it ended, or it stays in the list of programs of a Mac or Linux after that.
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[tauri::command]
pub async fn open_in_window(
    app: tauri::AppHandle,
    path: String,
    editor: Editor,
) -> Result<(), AppError> {
    let report = crate::cli::status_json(app).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let photo = photo(&path)?;
        let at = found(&report.stdout, editor);
        let program = at.and_then(|at| {
            windowed(editor, &at, cfg!(target_os = "macos"), |p| {
                Path::new(p).is_file()
            })
        });
        let (program, before) =
            program.ok_or_else(|| format!("{} was not found on this computer.", editor.name()))?;
        start(editor, &program, &before, &photo)
    })
    .await
    .map_err(|_| "The photo could not be opened. Try again.".to_string())?
    .map_err(AppError::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(editor: Editor, path: &str, mac: bool) -> Option<String> {
        windowed(editor, path, mac, |_| true)
            .map(|(p, before)| [vec![p], before].concat().join(" | "))
    }

    #[test]
    fn the_program_with_a_window_is_the_one_beside_what_the_engine_runs() {
        use Editor::*;
        for (editor, path, mac, program) in [
            (
                Gimp,
                r"C:\Sample\GIMP 3\bin\gimp-console-3.2.exe",
                false,
                r"C:\Sample\GIMP 3\bin\gimp-3.2.exe",
            ),
            (
                Gimp,
                r"C:\Sample\GIMP 3\bin\gimp-console-3.exe",
                false,
                r"C:\Sample\GIMP 3\bin\gimp-3.exe",
            ),
            (Gimp, "/usr/bin/gimp-console", false, "/usr/bin/gimp"),
            (
                Gimp,
                "/opt/gimp-console/bin/gimp-console-3.2",
                false,
                "/opt/gimp-console/bin/gimp-3.2",
            ),
            (Gimp, "flatpak", false, "flatpak | run | org.gimp.GIMP"),
            (
                Gimp,
                "/var/lib/flatpak/app/org.gimp.GIMP",
                false,
                "flatpak | run | org.gimp.GIMP",
            ),
            (
                Gimp,
                "/Applications/GIMP.app/Contents/MacOS/gimp-console-3.2",
                true,
                "/usr/bin/open | -a | /Applications/GIMP.app",
            ),
            (
                Photocraft,
                r"C:\Sample\ArtCraft\PhotoCraft\photocraft-cli.exe",
                false,
                r"C:\Sample\ArtCraft\PhotoCraft\photocraft.exe",
            ),
            (
                Photocraft,
                "/usr/bin/photocraft-cli",
                false,
                "/usr/bin/photocraft",
            ),
            (
                Photocraft,
                "/home/sample/Applications/PhotoCraft.AppImage",
                false,
                "/home/sample/Applications/PhotoCraft.AppImage",
            ),
            (
                Photocraft,
                "/Users/sample/Applications/PhotoCraft.app/Contents/MacOS/photocraft-cli",
                true,
                "/usr/bin/open | -a | /Users/sample/Applications/PhotoCraft.app",
            ),
        ] {
            assert_eq!(at(editor, path, mac).as_deref(), Some(program), "{path}");
        }
    }

    #[test]
    fn a_program_that_is_not_there_is_not_started() {
        let cli = "/usr/bin/photocraft-cli";
        assert_eq!(windowed(Editor::Photocraft, cli, false, |p| p == cli), None);
    }

    #[test]
    fn where_it_is_comes_from_the_status_report() {
        let report = r#"{"editors":{"gimp":{"found":true,"path":"/usr/bin/gimp-console"},"photocraft":{"found":false}}}"#;
        assert_eq!(
            found(report, Editor::Gimp).as_deref(),
            Some("/usr/bin/gimp-console")
        );
        assert_eq!(found(report, Editor::Photocraft), None);
        assert_eq!(found("no report", Editor::Gimp), None);
    }

    #[test]
    fn only_a_photo_on_this_computer_is_opened() {
        let dir = std::env::temp_dir().join(format!("editmamei-window-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("folder.jpg")).unwrap();
        let file = |name: &str| {
            let at = dir.join(name);
            std::fs::write(&at, b"x").unwrap();
            at.to_string_lossy().into_owned()
        };
        assert!(photo(&file("a b.JPG")).is_ok());
        assert!(photo(&file("a.nef")).is_ok());
        for no in [
            file("a.exe"),
            file("a.scm"),
            file("a"),
            dir.join("folder.jpg").to_string_lossy().into_owned(),
            dir.join("gone.jpg").to_string_lossy().into_owned(),
            "a.jpg".into(),
            "--version.jpg".into(),
            "//sample/share/a.jpg".into(),
        ] {
            assert!(photo(&no).is_err(), "{no}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_window_can_name_these_two_editors_only() {
        assert_eq!(
            serde_json::from_str::<Editor>(r#""gimp""#).unwrap(),
            Editor::Gimp
        );
        assert_eq!(
            serde_json::from_str::<Editor>(r#""photocraft""#).unwrap(),
            Editor::Photocraft
        );
        for no in ["photoshop", "GIMP", "/bin/sh", ""] {
            assert!(serde_json::from_value::<Editor>(no.into()).is_err(), "{no}");
        }
    }
}

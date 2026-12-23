//! "Start with Windows": the person's own list of programs to start when they sign in to the computer. Off until they
//! switch it on. The entry has the product's name, which is the one the uninstaller removes.

/// The start is Windows' own: no window opens, and remote control turns itself on.
pub const FLAG: &str = "--background";
/// The same for the photo folder alone, which has an entry of its own.
pub const PHOTOS_FLAG: &str = "--cloud-photos";

#[cfg(all(windows, feature = "remote"))]
mod imp {
    use std::path::PathBuf;
    use windows_registry::{CURRENT_USER, Key};

    const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    /// Where Task Manager and Settings note that the person switched an entry off.
    const APPROVED: &str =
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    /// Quoted: the path has spaces.
    fn command(flag: &str) -> Option<String> {
        let exe = std::env::current_exe().ok()?;
        Some(format!("\"{}\" {}", exe.to_str()?, flag))
    }

    pub(super) fn is_on_at(root: &Key, name: &str, command: &str) -> bool {
        let entry = root.open(RUN).and_then(|k| k.get_string(name));
        entry.is_ok_and(|e| e == command) && !switched_off_at(root, name)
    }

    pub(super) fn switched_off_at(root: &Key, name: &str) -> bool {
        let there = root.open(RUN).is_ok_and(|k| k.get_type(name).is_ok());
        let mark = root.open(APPROVED).and_then(|k| k.get_value(name));
        there && mark.is_ok_and(|v| v.first().is_some_and(|b| b & 1 == 1))
    }

    pub(super) fn set_at(root: &Key, name: &str, command: &str, on: bool) -> Result<(), String> {
        const NO: &str = "Windows did not save that choice.";
        let run = root.create(RUN).map_err(|_| NO)?;
        if on {
            run.set_string(name, command).map_err(|_| NO)?;
            if let Ok(k) = root.options().read().write().open(APPROVED) {
                let _ = k.remove_value(name);
            }
        } else {
            let _ = run.remove_value(name);
        }
        let ok = if on {
            is_on_at(root, name, command)
        } else {
            run.get_type(name).is_err()
        };
        ok.then_some(()).ok_or_else(|| NO.into())
    }

    /// The person's Startup folder, as its real path: where Windows says it is, and where it is when nobody moved it.
    pub fn startup_folders() -> Vec<PathBuf> {
        const FOLDERS: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders";
        let said = CURRENT_USER
            .open(FOLDERS)
            .and_then(|k| k.get_string("Startup"))
            .ok();
        let usual = std::env::var("APPDATA")
            .ok()
            .map(|d| format!(r"{d}\Microsoft\Windows\Start Menu\Programs\Startup"));
        [said, usual]
            .into_iter()
            .flatten()
            .filter_map(|p| crate::files::local_path(&p).ok())
            .collect()
    }

    /// None where the app cannot do it.
    pub fn is_on(name: &str, flag: &str) -> Option<bool> {
        Some(is_on_at(CURRENT_USER, name, &command(flag)?))
    }

    /// The person switched it off in Task Manager or in Settings.
    pub fn switched_off(name: &str) -> bool {
        switched_off_at(CURRENT_USER, name)
    }

    pub fn set(name: &str, flag: &str, on: bool) -> Result<(), String> {
        let command = command(flag).ok_or("The app's own path is unknown.")?;
        set_at(CURRENT_USER, name, &command, on)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn it_is_on_only_for_this_app_and_while_windows_agrees() {
            // A key of the test's own, never the real list.
            let path = format!(r"Software\editmamei-test-{}", std::process::id());
            let root = CURRENT_USER.create(&path).unwrap();
            let (name, mine) = ("Sample App", r#""C:\Sample App\app.exe" --background"#);
            assert!(!is_on_at(&root, name, mine));
            set_at(&root, name, mine, false).unwrap();
            set_at(&root, name, mine, true).unwrap();
            assert!(is_on_at(&root, name, mine));
            // Another copy of the app, somewhere else.
            assert!(!is_on_at(&root, name, r#""D:\app.exe" --background"#));
            // Switched off in Task Manager, then on again here.
            let approved = root.create(APPROVED).unwrap();
            let mark = |b: u8| {
                let bytes = [b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
                approved.set_bytes(name, windows_registry::Type::Bytes, &bytes)
            };
            mark(2).unwrap();
            assert!(is_on_at(&root, name, mine));
            assert!(!switched_off_at(&root, name));
            mark(3).unwrap();
            assert!(!is_on_at(&root, name, mine) && switched_off_at(&root, name));
            set_at(&root, name, mine, true).unwrap();
            assert!(is_on_at(&root, name, mine) && !switched_off_at(&root, name));
            set_at(&root, name, mine, false).unwrap();
            assert!(!is_on_at(&root, name, mine));
            CURRENT_USER.remove_tree(&path).unwrap();
        }

        #[test]
        fn windows_is_given_a_quoted_path() {
            let c = command(crate::remote::at_login::FLAG).unwrap();
            assert!(c.starts_with('"') && c.ends_with("\" --background"), "{c}");
        }
    }
}

#[cfg(not(all(windows, feature = "remote")))]
mod imp {
    /// Only Windows opens whatever lies in a folder.
    pub fn startup_folders() -> Vec<std::path::PathBuf> {
        Vec::new()
    }

    pub fn is_on(_: &str, _: &str) -> Option<bool> {
        None
    }

    pub fn set(_: &str, _: &str, _: bool) -> Result<(), String> {
        Err("This version cannot start by itself when you sign in to the computer.".into())
    }
}

#[cfg(all(windows, feature = "remote"))]
pub use imp::switched_off;
pub use imp::{is_on, set, startup_folders};

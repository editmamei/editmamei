//! "Start with Windows", and the same on a Mac: the person's own list of programs to start when they sign in to the
//! computer. Off until they switch it on. On Windows the entry has the product's name, which is the one the uninstaller
//! removes. On a Mac it is a file in their LaunchAgents folder, named after the app's identifier.

/// The start is the system's own: no window opens, and remote control turns itself on. `starts_in_background` decides
/// whether to believe it.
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

#[cfg(all(target_os = "macos", feature = "remote"))]
mod imp {
    use objc2::rc::autoreleasepool;
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSString, NSURL};
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock};
    use tauri::AppHandle;

    #[link(name = "ServiceManagement", kind = "framework")]
    unsafe extern "C" {}

    fn agents() -> Option<PathBuf> {
        std::env::home_dir().map(|h| h.join("Library").join("LaunchAgents"))
    }

    /// `name`: the app's identifier.
    fn label(name: &str, flag: &str) -> String {
        format!("{name}.{}", flag.trim_start_matches('-'))
    }

    /// The entry's file and what is in it, for the app that is at `exe`.
    pub(super) fn entry(
        dir: &Path,
        exe: &Path,
        name: &str,
        flag: &str,
    ) -> Option<(PathBuf, String)> {
        let label = label(name, flag);
        let text = text(&label, name, exe.to_str()?, flag);
        Some((dir.join(format!("{label}.plist")), text))
    }

    /// None where the app's own path or the person's home folder is unknown.
    fn own_entry(name: &str, flag: &str) -> Option<(PathBuf, String)> {
        entry(&agents()?, &std::env::current_exe().ok()?, name, flag)
    }

    fn escaped(s: &str) -> String {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    }

    /// Interactive: macOS slows down other programs that it starts this way. AbandonProcessGroup: macOS leaves alone what the
    /// app has started when the app ends, which can be a new copy of itself. `is_written` wants exactly this text, so
    /// a change to it has to rewrite the entries that people have.
    pub(super) fn text(label: &str, app: &str, exe: &str, flag: &str) -> String {
        let [label, app, exe, flag] = [label, app, exe, flag].map(escaped);
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{label}</string>
	<key>AssociatedBundleIdentifiers</key>
	<string>{app}</string>
	<key>ProgramArguments</key>
	<array>
		<string>{exe}</string>
		<string>{flag}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>LimitLoadToSessionType</key>
	<string>Aqua</string>
	<key>ProcessType</key>
	<string>Interactive</string>
	<key>AbandonProcessGroup</key>
	<true/>
</dict>
</plist>
"#
        )
    }

    /// Whether the file is there with exactly this in it: not another copy's, and no link to elsewhere.
    pub(super) fn is_written(file: &Path, text: &str) -> bool {
        std::fs::symlink_metadata(file).is_ok_and(|m| m.is_file())
            && std::fs::read_to_string(file).is_ok_and(|t| t == text)
    }

    fn removed(file: &Path) -> std::io::Result<()> {
        match std::fs::remove_file(file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }

    /// In one step: the entry is the old one or the new one, never half of it. None: it is taken away.
    pub(super) fn write(file: &Path, text: Option<&str>) -> std::io::Result<()> {
        // Not a .plist, so macOS takes no notice of it.
        let new = file.with_extension("new");
        let Some(text) = text else {
            let gone = removed(file);
            // What was left half written starts nothing, so it does not stand in the way.
            let _ = removed(&new);
            return gone;
        };
        removed(&new)?;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let written = (|| {
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                // macOS does not start what others may write to.
                .mode(0o644)
                .open(&new)?;
            f.write_all(text.as_bytes())?;
            f.sync_all()?;
            std::fs::rename(&new, file)
        })();
        written.inspect_err(|_| {
            let _ = std::fs::remove_file(&new);
        })
    }

    /// What macOS says of an entry (`SMAppService.Status`). None where it cannot be asked.
    pub(super) fn standing(file: &Path) -> Option<isize> {
        let service = AnyClass::get(c"SMAppService")?;
        let file = file.to_str()?;
        Some(autoreleasepool(|_| {
            let url = NSURL::fileURLWithPath(&NSString::from_str(file));
            // SAFETY: a class method that takes an NSURL and gives an NSInteger, since macOS 13.
            unsafe { msg_send![service, statusForLegacyURL: &*url] }
        }))
    }

    /// `SMAppServiceStatusRequiresApproval`: the person switched it off in System Settings. Only they can switch it on again
    /// there. Any other answer, or none, says nothing against an entry that is there.
    pub(super) fn switched_off(standing: Option<isize>) -> bool {
        standing == Some(2)
    }

    /// The person's folder of programs that macOS starts, as its real path.
    pub fn startup_folders() -> Vec<PathBuf> {
        agents()
            .and_then(|d| crate::files::local_path(d.to_str()?).ok())
            .into_iter()
            .collect()
    }

    /// None where the app cannot do it.
    pub fn is_on(name: &str, flag: &str) -> Option<bool> {
        let (file, text) = own_entry(name, flag)?;
        Some(is_written(&file, &text) && !switched_off(standing(&file)))
    }

    pub fn set(name: &str, flag: &str, on: bool) -> Result<(), String> {
        let exe = std::env::current_exe().unwrap_or_default();
        set_at(own_entry(name, flag), &exe, on)
    }

    pub(super) fn set_at(
        entry: Option<(PathBuf, String)>,
        exe: &Path,
        on: bool,
    ) -> Result<(), String> {
        const NO: &str = "macOS did not save that choice.";
        let (file, text) = entry.ok_or("The app's own path is unknown.")?;
        if on && crate::util::transient_mac_launcher(&exe.to_string_lossy()) {
            return Err(
                "Move Editmamei Desktop to Applications first, so your Mac can start it.".into(),
            );
        }
        write(&file, on.then_some(&text)).map_err(|_| NO)?;
        if on && !is_written(&file, &text) {
            return Err(NO.into());
        }
        if on && switched_off(standing(&file)) {
            return Err("This is switched off in System Settings. Open General, then Login Items, and allow Editmamei Desktop there.".into());
        }
        Ok(())
    }

    /// Where macOS names the entry to the program it starts from it.
    const JOB: &str = "XPC_SERVICE_NAME";
    static STARTED_BY: OnceLock<Option<String>> = OnceLock::new();

    /// First of all, while nothing else runs: keeps what macOS said of this start, for this process alone. A copy that the
    /// app starts itself, after an update, is given the same words, and the person is there then.
    pub fn remember_the_start() {
        let _ = STARTED_BY.set(std::env::var(JOB).ok());
        // SAFETY: the caller is the first line of `main`, so no other thread can read the environment.
        unsafe { std::env::remove_var(JOB) };
    }

    /// Whether macOS started this process from the entry.
    pub fn is_by_the_system(name: &str, flag: &str) -> bool {
        let job = STARTED_BY.get().and_then(Option::as_deref);
        is_job(job, name, flag)
    }

    pub(super) fn is_job(job: Option<&str>, name: &str, flag: &str) -> bool {
        job == Some(&label(name, flag))
    }

    /// Held from asking macOS about the entry until `is_the_only_start` has the answer.
    pub static ASKING: Mutex<()> = Mutex::new(());

    /// macOS opens an app again that was running when the person signed out. Not this one while its entry is on: the two
    /// would start together, and the one with a window leaves remote control off.
    pub fn is_the_only_start(app: &AppHandle, on: bool) {
        static NOW: AtomicBool = AtomicBool::new(false);
        let _ = app.run_on_main_thread(move || {
            if NOW.swap(on, Ordering::SeqCst) == on {
                return;
            }
            // SAFETY: this is the main thread, and the app exists. The two calls count, and are made in pairs.
            unsafe {
                let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                if on {
                    let () = msg_send![app, disableRelaunchOnLogin];
                } else {
                    let () = msg_send![app, enableRelaunchOnLogin];
                }
            }
        });
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::process::Command;

        const APP: &str = "com.example.sample";

        fn folder(name: &str) -> PathBuf {
            let dir =
                std::env::temp_dir().join(format!("editmamei-login-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            dir
        }

        #[test]
        fn it_is_on_only_for_this_app() {
            let file = folder("mine").join("LaunchAgents").join("a.plist");
            let mine = text("a", APP, "/Applications/Sample.app/Contents/MacOS/s", "--x");
            let other = text("a", APP, "/Users/sample/Sample.app/Contents/MacOS/s", "--x");
            assert!(!is_written(&file, &mine));
            write(&file, None).unwrap();
            // The folder is not there on a new Mac.
            write(&file, Some(&mine)).unwrap();
            assert!(is_written(&file, &mine) && !is_written(&file, &other));
            write(&file, Some(&other)).unwrap();
            assert!(!is_written(&file, &mine) && is_written(&file, &other));
            write(&file, None).unwrap();
            assert!(!is_written(&file, &other));

            // A link is taken away. What it leads to is not touched.
            let target = file.with_file_name("target");
            std::fs::write(&target, &mine).unwrap();
            std::os::unix::fs::symlink(&target, &file).unwrap();
            assert!(!is_written(&file, &mine));
            write(&file, Some(&other)).unwrap();
            assert!(is_written(&file, &other));
            assert_eq!(std::fs::read_to_string(&target).unwrap(), mine);

            // One that was left half written is in nobody's way, and does not stay.
            for text in [Some(&*mine), None] {
                std::fs::write(file.with_extension("new"), "half").unwrap();
                write(&file, text).unwrap();
                assert!(!file.with_extension("new").exists());
                assert_eq!(is_written(&file, &mine), text.is_some());
            }
            write(&file, Some(&other)).unwrap();
            let stuck = file.with_extension("new");
            std::fs::create_dir_all(&stuck).unwrap();
            write(&file, None).unwrap();
            assert!(!file.exists());
            std::fs::remove_dir(&stuck).unwrap();
            write(&file, Some(&other)).unwrap();

            // One that cannot be put in its place leaves nothing beside it.
            let taken = file.with_file_name("b.plist");
            std::fs::create_dir_all(taken.join("inside")).unwrap();
            assert!(write(&taken, Some(&mine)).is_err());
            let mut names: Vec<_> = std::fs::read_dir(file.parent().unwrap())
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            assert_eq!(names, ["a.plist", "b.plist", "target"]);
            let _ = std::fs::remove_dir_all(folder("mine"));
        }

        #[test]
        fn an_app_on_a_disk_image_is_not_started_from_there() {
            let dir = folder("image");
            let exe = |at: &str| PathBuf::from(at).join("Sample.app/Contents/MacOS/s");
            let set = |at: &str, on| {
                let entry = entry(&dir, &exe(at), APP, "--background");
                set_at(entry, &exe(at), on)
            };
            let why = set("/Volumes/Sample", true).unwrap_err();
            assert!(why.contains("Applications") && !dir.exists(), "{why}");
            set("/Applications", true).unwrap();
            let file = dir.join("com.example.sample.background.plist");
            assert!(file.exists());
            // Off again works from anywhere.
            set("/Volumes/Sample", false).unwrap();
            assert!(!file.exists());
            assert!(set_at(None, &exe("/Applications"), true).is_err());
            let _ = std::fs::remove_dir_all(&dir);
        }

        #[test]
        fn only_a_start_by_the_system_is_one() {
            let is = |job| is_job(job, APP, "--background");
            assert!(is(Some("com.example.sample.background")));
            // As macOS names an app that was opened, by the person or after an update.
            assert!(!is(Some("application.com.example.sample.1.2")));
            assert!(!is(Some("com.example.sample.remote.background")));
            assert!(!is(Some("0")) && !is(None));
        }

        /// macOS itself reads the file and runs what it names. The entry is a sample's, from a folder of the test's own, and
        /// is gone afterwards.
        #[test]
        fn macos_starts_what_the_entry_names() {
            let dir = folder("real & <own>");
            let label = format!("com.example.editmamei-test-{}", std::process::id());
            let file = dir.join(format!("{label}.plist"));
            let program = dir.join("a program.sh");
            let done = dir.join("done");
            std::fs::create_dir_all(&dir).unwrap();
            let script = format!("#!/bin/sh\necho \"$1 ${JOB}\" > '{}'\n", done.display());
            std::fs::write(&program, script).unwrap();
            Command::new("/bin/chmod")
                .arg("755")
                .arg(&program)
                .status()
                .unwrap();
            let text = text(&label, APP, program.to_str().unwrap(), "--background");
            write(&file, Some(&text)).unwrap();

            // SAFETY: it only gives a number.
            let session = format!("gui/{}", unsafe { libc::getuid() });
            /// The job is gone from macOS whatever becomes of the test.
            struct Gone(String);
            impl Drop for Gone {
                fn drop(&mut self) {
                    let _ = Command::new("/bin/launchctl")
                        .args(["bootout", &self.0])
                        .output();
                }
            }
            let _gone = Gone(format!("{session}/{label}"));

            let run = |program: &str, args: &[&str]| {
                let out = Command::new(program)
                    .args(args)
                    .arg(&file)
                    .output()
                    .unwrap();
                let said = [out.stdout, out.stderr].concat();
                (
                    out.status.success(),
                    String::from_utf8_lossy(&said).into_owned(),
                )
            };
            let (ok, said) = run("/usr/bin/plutil", &["-lint"]);
            assert!(ok, "{said}");
            let (ok, said) = run("/bin/launchctl", &["bootstrap", &session]);
            assert!(ok, "{said}");
            let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
            while !done.exists() && std::time::Instant::now() < until {
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
            let got = std::fs::read_to_string(&done);
            let _ = std::fs::remove_dir_all(&dir);
            assert_eq!(got.unwrap(), format!("--background {label}\n"));
        }

        #[test]
        fn it_is_off_only_when_macos_says_the_person_switched_it_off() {
            assert!(switched_off(Some(2)));
            // Not known, on, not there, and no answer.
            for other in [Some(0), Some(1), Some(3), None] {
                assert!(!switched_off(other), "{other:?}");
            }
            let none = folder("none").join("none.plist");
            let said = standing(&none).expect("this Mac has SMAppService");
            assert!((0..=3).contains(&said) && said != 2, "{said}");
        }
    }
}

#[cfg(not(all(any(windows, target_os = "macos"), feature = "remote")))]
mod imp {
    /// Only Windows and macOS open whatever lies in a folder.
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

/// Elsewhere the system leaves no sign of its own.
#[cfg(not(all(target_os = "macos", feature = "remote")))]
pub fn is_by_the_system(_: &str, _: &str) -> bool {
    true
}

#[cfg(all(windows, feature = "remote"))]
pub use imp::switched_off;
#[cfg(all(target_os = "macos", feature = "remote"))]
pub use imp::{ASKING, is_by_the_system, is_the_only_start, remember_the_start};
pub use imp::{is_on, set, startup_folders};

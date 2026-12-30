//! Finds the staged engine folder relative to an executable.
//! Shared by the app and the launcher (`#[path]`-included, so it has no dependencies).
//!
//! Windows installs keep one engine folder per install under `engine/` (`engine/0.11.8/`, ...), and `engine/current`
//! names the one this install put there. An AI app can keep an older engine running across an update: Windows won't
//! replace a running program, so the installer never writes into a folder an engine may be running from. Old folders
//! are removed once nothing runs them ([`remove_unused_engines`]). macOS and dev builds use one `engine/` folder.

use std::path::{Path, PathBuf};

/// Names the folder under `engine/` that the latest install put there.
pub const CURRENT_FILE: &str = "current";
/// Where the Windows installer copies the engine before moving it under `engine/`.
pub const STAGED_DIR: &str = "engine-new";
const TRASH_PREFIX: &str = ".trash-";
/// What an engine folder from before per-install folders (0.11.7 and earlier) held directly in `engine/`.
const FLAT_ENTRIES: [&str; 4] = ["node.exe", "dist", "node_modules", "package.json"];

/// The app's name, which is the name of its folder in a Linux package (`productName` in `tauri.conf.json`).
const PRODUCT: &str = "Editmamei Desktop";

/// The app's folder for a launcher in `/usr/bin`: a .deb or .rpm puts a copy of the launcher there, for a terminal, and
/// everything else in `/usr/lib/<productName>/`.
fn package_dir(exe: &Path) -> Option<PathBuf> {
    let dir = exe.parent()?;
    let bin = dir.file_name().is_some_and(|n| n == "bin");
    bin.then(|| dir.parent().map(|p| p.join("lib").join(PRODUCT)))?
}

/// Engine folders to probe, relative to the directory of `exe`, in priority order:
/// installed layout (`engine/` beside the exe), a `resources/` subfolder, the macOS app bundle
/// (`Contents/MacOS/<exe>` with the engine in `Contents/Resources/engine`), a Linux package's folder for a launcher in
/// `/usr/bin`, and (debug builds) the `cargo tauri dev` layout (`target/<profile>/` under `src-tauri/`).
pub fn candidates(exe: &Path) -> Vec<PathBuf> {
    let dir = match exe.parent() {
        Some(d) => d,
        None => return vec![],
    };
    let mut out = installed_engines(&dir.join("engine"));
    out.push(dir.join("engine"));
    // Last of the installed layouts: an engine only runs from here if an install stopped before moving it, and one
    // running here keeps the next install from moving it.
    out.push(dir.join(STAGED_DIR));
    out.push(dir.join("resources").join("engine"));
    if let Some(contents) = dir.parent() {
        out.push(contents.join("Resources").join("engine"));
    }
    out.extend(package_dir(exe).map(|d| d.join("engine")));
    // Dev layout (debug builds only): <repo>/desktop/src-tauri/target/<profile>/exe -> src-tauri/resources/engine
    #[cfg(debug_assertions)]
    if let Some(src_tauri) = dir.parent().and_then(|p| p.parent()) {
        out.push(src_tauri.join("resources").join("engine"));
    }
    out
}

/// The per-install folders under `root`: the one `current` names first, then the rest, newest version first.
fn installed_engines(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(name) = current_name(root) {
        out.push(root.join(name));
    }
    let mut rest: Vec<String> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(is_real_dir)
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_install_folder_name(n))
        .collect();
    rest.sort_by_key(|n| std::cmp::Reverse(version_key(n)));
    out.extend(rest.into_iter().map(|n| root.join(n)));
    out
}

/// The folder name `engine/current` holds, if it is one an install could have written.
pub fn current_name(root: &Path) -> Option<String> {
    let name = std::fs::read_to_string(root.join(CURRENT_FILE)).ok()?;
    let name = name.trim();
    is_install_folder_name(name).then(|| name.to_string())
}

/// Folder names the installer creates under `engine/`: `<version>[.<n>]` (a digit first) or `orphan.<n>` (an
/// `engine-new` left by an install that stopped part way). Nothing else there is ever removed.
fn is_install_folder_name(name: &str) -> bool {
    let ok_chars = !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'));
    // Windows drops a trailing dot from a path, so "0." would name a different folder.
    ok_chars
        && !name.ends_with('.')
        && (name.starts_with(|c: char| c.is_ascii_digit()) || name.starts_with("orphan."))
}

/// A folder itself, not a link or junction to one somewhere else.
fn is_real_dir(entry: &std::fs::DirEntry) -> bool {
    entry.file_type().is_ok_and(|t| t.is_dir())
}

/// How long a folder stays untouched after an install wrote it: an install copies the engine, moves it under
/// `engine/` and only then updates `current`, so a launcher that read `current` earlier must not take the new folder
/// for an old one.
const NEW_FOLDER_GRACE: std::time::Duration = std::time::Duration::from_secs(600);

fn is_recent(path: &Path, grace: std::time::Duration) -> bool {
    let Ok(meta) = std::fs::metadata(path) else {
        return true;
    };
    let newest = [meta.created().ok(), meta.modified().ok()]
        .into_iter()
        .flatten()
        .max();
    match newest.map(|t| t.elapsed()) {
        Some(Ok(age)) => age < grace,
        // A time in the future, or none at all: leave it alone.
        _ => true,
    }
}

/// Numeric dot segments for ordering (`0.11.10` after `0.11.9`); anything else sorts as 0.
fn version_key(name: &str) -> Vec<u64> {
    name.split(['.', '-', '+'])
        .map(|s| s.parse().unwrap_or(0))
        .collect()
}

/// A folder is a usable engine if it holds node and the entry script.
pub fn is_engine_dir(dir: &Path) -> bool {
    dir.join("node.exe").is_file() && dir.join("dist").join("index.js").is_file()
        || dir.join("node").is_file() && dir.join("dist").join("index.js").is_file()
}

pub fn find_engine(exe: &Path) -> Option<PathBuf> {
    candidates(exe).into_iter().find(|c| is_engine_dir(c))
}

/// Removes engine folders that nothing runs any more, next to the launcher `exe`, and launcher and render helper
/// copies an install renamed aside because they were running (`<name>.old<n>`). Windows only: there a running
/// program can't be deleted, so a folder whose `node.exe` deletes is one no engine runs from. Only folders this
/// install layout creates are touched, and only when `engine/current` names a usable engine. Errors are ignored:
/// whatever is still in use is tried again the next time an engine starts.
pub fn remove_unused_engines(exe: &Path) {
    if !cfg!(windows) {
        return;
    }
    let Some(dir) = exe.parent() else { return };
    let root = dir.join("engine");
    let Some(current) = current_name(&root) else {
        return;
    };
    if !is_engine_dir(&root.join(&current)) {
        return;
    }
    remove_unused_in(&root, &current, NEW_FOLDER_GRACE);
    for name in ["editmamei-engine.exe", "editmamei-render.exe"] {
        remove_renamed_aside(dir, name);
    }
}

/// `current` is what `engine/current` named when this started; if an install changes it meanwhile, this stops.
/// Folders newer than `grace` are left for a later start.
fn remove_unused_in(root: &Path, current: &str, grace: std::time::Duration) {
    // An engine from before per-install folders, directly in engine/: its node.exe goes first, and only then the rest.
    if node_is_free(&root.join("node.exe")) {
        for name in &FLAT_ENTRIES[1..] {
            let p = root.join(name);
            if p.is_dir() {
                let _ = std::fs::remove_dir_all(&p);
            } else {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let path = entry.path();
        if !is_real_dir(&entry) {
            continue;
        }
        if name.starts_with(TRASH_PREFIX) {
            let _ = std::fs::remove_dir_all(&path);
            continue;
        }
        if name == current || !is_install_folder_name(&name) || is_recent(&path, grace) {
            continue;
        }
        // Read again right before deleting anything: an install may have finished since this started.
        if current_name(root).as_deref() != Some(current) {
            return;
        }
        if node_is_free(&path.join("node.exe")) {
            // Rename first, so two launchers starting together don't both empty it, and a half-removed folder is
            // never mistaken for an engine.
            let trash = root.join(format!("{TRASH_PREFIX}{}-{name}", std::process::id()));
            if std::fs::rename(&path, &trash).is_ok() {
                let _ = std::fs::remove_dir_all(&trash);
            }
        }
    }
}

/// True when no program runs from `node`: it was deleted just now, or is not there.
fn node_is_free(node: &Path) -> bool {
    match std::fs::remove_file(node) {
        Ok(()) => true,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

fn remove_renamed_aside(dir: &Path, name: &str) {
    let prefix = format!("{name}.old");
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if let Ok(n) = entry.file_name().into_string()
            && n.starts_with(&prefix)
            && n[prefix.len()..].chars().all(|c| c.is_ascii_digit())
        {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The render helper's file name on this platform.
pub fn render_helper_name() -> &'static str {
    if cfg!(windows) {
        "editmamei-render.exe"
    } else {
        "editmamei-render"
    }
}

/// The bundled render helper near `exe`: beside it (the Windows install folder, and the macOS bundle's
/// `Contents/Resources`, where the launcher itself lives), in a `resources/` subfolder, in `Contents/Resources`
/// when `exe` is the app in `Contents/MacOS`, or in a Linux package's folder for a launcher in `/usr/bin`.
pub fn find_render_helper(exe: &Path) -> Option<PathBuf> {
    let dir = exe.parent()?;
    let name = render_helper_name();
    let mut tried = vec![dir.join(name), dir.join("resources").join(name)];
    if let Some(contents) = dir.parent() {
        tried.push(contents.join("Resources").join(name));
    }
    tried.extend(package_dir(exe).map(|d| d.join(name)));
    tried.into_iter().find(|p| p.is_file())
}

pub fn node_path(engine: &Path) -> PathBuf {
    let exe = engine.join("node.exe");
    if exe.is_file() {
        exe
    } else {
        engine.join("node")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn make_engine(dir: &Path) {
        make_engine_with(dir, "node.exe");
    }

    fn make_engine_with(dir: &Path, node: &str) {
        fs::create_dir_all(dir.join("dist")).unwrap();
        fs::write(dir.join(node), b"").unwrap();
        fs::write(dir.join("dist").join("index.js"), b"").unwrap();
    }

    const NO_GRACE: std::time::Duration = std::time::Duration::ZERO;

    fn set_current(root: &Path, name: &str) {
        fs::write(root.join(CURRENT_FILE), name).unwrap();
    }

    fn scratch(name: &str) -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("editmamei-locate-{}-{}", name, std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn installed_layout_engine_beside_exe() {
        let root = scratch("installed");
        make_engine(&root.join("engine"));
        let exe = root.join("editmamei-engine.exe");
        assert_eq!(find_engine(&exe), Some(root.join("engine")));
    }

    #[test]
    fn linux_package_layout_resolves_engine_and_helper() {
        // A .deb/.rpm puts everything under /usr/lib/<productName>/ (the name has a space), launcher and helper side by
        // side with one engine/ folder.
        let root = scratch("linux-pkg").join("Editmamei Desktop");
        make_engine_with(&root.join("engine"), "node");
        fs::write(root.join("editmamei-engine"), b"").unwrap();
        fs::write(root.join(render_helper_name()), b"").unwrap();
        let exe = root.join("editmamei-engine");
        assert_eq!(find_engine(&exe), Some(root.join("engine")));
        assert_eq!(
            find_render_helper(&exe),
            Some(root.join(render_helper_name()))
        );
    }

    #[test]
    fn a_launcher_in_usr_bin_finds_the_package_folder() {
        let usr = scratch("usr-bin");
        let app = usr.join("lib").join(PRODUCT);
        make_engine_with(&app.join("engine"), "node");
        fs::write(app.join(render_helper_name()), b"").unwrap();
        let exe = usr.join("bin").join("editmamei-engine");
        assert_eq!(find_engine(&exe), Some(app.join("engine")));
        assert_eq!(
            find_render_helper(&exe),
            Some(app.join(render_helper_name()))
        );
        // From any other folder it is not looked for.
        let other = usr.join("tools").join("editmamei-engine");
        assert_eq!(find_engine(&other), None);
        assert_eq!(find_render_helper(&other), None);
    }

    #[test]
    fn the_package_folder_has_the_name_of_the_app() {
        let conf = include_str!("../tauri.conf.json");
        assert!(conf.contains(&format!("\"productName\": \"{PRODUCT}\"")));
    }

    #[test]
    fn current_names_the_engine_and_wins_over_a_newer_folder() {
        let root = scratch("current");
        make_engine(&root.join("engine").join("0.11.8"));
        make_engine(&root.join("engine").join("0.11.9"));
        fs::write(root.join("engine").join(CURRENT_FILE), "0.11.8\r\n").unwrap();
        let exe = root.join("editmamei-engine.exe");
        assert_eq!(find_engine(&exe), Some(root.join("engine").join("0.11.8")));
    }

    #[test]
    fn without_current_the_newest_folder_then_flat_then_staged() {
        let root = scratch("newest");
        let exe = root.join("editmamei-engine.exe");
        make_engine(&root.join(STAGED_DIR));
        assert_eq!(find_engine(&exe), Some(root.join(STAGED_DIR)));
        make_engine(&root.join("engine"));
        assert_eq!(find_engine(&exe), Some(root.join("engine")));
        make_engine(&root.join("engine").join("0.11.9"));
        make_engine(&root.join("engine").join("0.11.10"));
        assert_eq!(find_engine(&exe), Some(root.join("engine").join("0.11.10")));
        // A current that names something else, or a broken folder, is passed over.
        fs::write(root.join("engine").join(CURRENT_FILE), "..\\elsewhere").unwrap();
        assert_eq!(find_engine(&exe), Some(root.join("engine").join("0.11.10")));
        fs::write(root.join("engine").join(CURRENT_FILE), "0.12.0").unwrap();
        assert_eq!(find_engine(&exe), Some(root.join("engine").join("0.11.10")));
    }

    #[test]
    fn install_folder_names() {
        for ok in ["0.11.8", "0.11.8.1", "1.0.0-beta.2", "orphan.3"] {
            assert!(is_install_folder_name(ok), "{ok}");
        }
        for bad in [
            "dist",
            "node_modules",
            "",
            "..",
            "..\\x",
            "a/b",
            ".trash-1-0.11.8",
            "orphan",
            "0.",
            "0.11.8.",
        ] {
            assert!(!is_install_folder_name(bad), "{bad}");
        }
    }

    #[test]
    fn removes_only_unused_install_folders() {
        let root = scratch("cleanup").join("engine");
        make_engine(&root.join("0.11.8"));
        make_engine(&root.join("0.11.7"));
        make_engine(&root.join("orphan.1"));
        fs::create_dir_all(root.join(".trash-9-0.11.6")).unwrap();
        fs::create_dir_all(root.join("notes")).unwrap();
        set_current(&root, "0.11.8");
        remove_unused_in(&root, "0.11.8", NO_GRACE);
        assert!(is_engine_dir(&root.join("0.11.8")));
        assert!(!root.join("0.11.7").exists());
        assert!(!root.join("orphan.1").exists());
        assert!(!root.join(".trash-9-0.11.6").exists());
        assert!(
            root.join("notes").exists(),
            "a folder the installer never makes is left alone"
        );
    }

    #[test]
    fn removes_a_flat_engine_from_before_install_folders() {
        let root = scratch("flat").join("engine");
        make_engine(&root);
        fs::create_dir_all(root.join("node_modules").join("x")).unwrap();
        fs::write(root.join("package.json"), b"{}").unwrap();
        make_engine(&root.join("0.11.8"));
        set_current(&root, "0.11.8");
        remove_unused_in(&root, "0.11.8", NO_GRACE);
        for name in FLAT_ENTRIES {
            assert!(!root.join(name).exists(), "{name}");
        }
        assert!(is_engine_dir(&root.join("0.11.8")));
    }

    #[test]
    fn leaves_a_folder_an_install_just_wrote() {
        let root = scratch("grace").join("engine");
        make_engine(&root.join("0.11.8"));
        make_engine(&root.join("0.11.9"));
        set_current(&root, "0.11.8");
        remove_unused_in(&root, "0.11.8", std::time::Duration::from_secs(600));
        assert!(
            is_engine_dir(&root.join("0.11.9")),
            "a new folder waits out the grace period"
        );
    }

    #[test]
    fn stops_when_an_install_changes_current_meanwhile() {
        // The launcher read 0.11.8; an install has since moved 0.11.9 in and named it.
        let root = scratch("stale").join("engine");
        make_engine(&root.join("0.11.8"));
        make_engine(&root.join("0.11.9"));
        set_current(&root, "0.11.9");
        remove_unused_in(&root, "0.11.8", NO_GRACE);
        assert!(is_engine_dir(&root.join("0.11.9")));
        assert!(is_engine_dir(&root.join("0.11.8")));
    }

    #[test]
    fn removes_nothing_without_a_usable_current() {
        let dir = scratch("nocurrent");
        let exe = dir.join("editmamei-engine.exe");
        let root = dir.join("engine");
        make_engine(&root);
        make_engine(&root.join("0.11.7"));
        fs::write(dir.join("editmamei-engine.exe.old1"), b"").unwrap();
        remove_unused_engines(&exe);
        set_current(&root, "0.11.8"); // names a folder that is not there
        remove_unused_engines(&exe);
        assert!(is_engine_dir(&root));
        assert!(is_engine_dir(&root.join("0.11.7")));
        assert!(dir.join("editmamei-engine.exe.old1").exists());
    }

    #[cfg(windows)]
    #[test]
    fn keeps_a_folder_an_engine_still_runs_from() {
        // A copy of a system program stands in for node.exe; while it runs, Windows refuses to delete it.
        let root = scratch("running").join("engine");
        make_engine(&root.join("0.11.8"));
        make_engine(&root.join("0.11.7"));
        make_engine(&root);
        set_current(&root, "0.11.8");
        let system = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let ping = Path::new(&system).join("System32").join("PING.EXE");
        for node in [root.join("0.11.7").join("node.exe"), root.join("node.exe")] {
            fs::copy(&ping, &node).unwrap();
        }
        let mut running: Vec<_> = [root.join("0.11.7").join("node.exe"), root.join("node.exe")]
            .iter()
            .map(|n| {
                std::process::Command::new(n)
                    .args(["-n", "30", "127.0.0.1"])
                    .stdout(std::process::Stdio::null())
                    .spawn()
                    .unwrap()
            })
            .collect();
        std::thread::sleep(std::time::Duration::from_millis(300));
        remove_unused_in(&root, "0.11.8", NO_GRACE);
        assert!(
            is_engine_dir(&root.join("0.11.7")),
            "a running engine's folder is kept whole"
        );
        assert!(is_engine_dir(&root), "a running flat engine is kept whole");
        for child in &mut running {
            let _ = child.kill();
            let _ = child.wait();
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
        remove_unused_in(&root, "0.11.8", NO_GRACE);
        assert!(!root.join("0.11.7").exists());
        assert!(!root.join("dist").exists());
        assert!(is_engine_dir(&root.join("0.11.8")));
    }

    #[test]
    fn renamed_aside_copies_are_removed_by_pattern_only() {
        let dir = scratch("aside");
        for n in [
            "editmamei-engine.exe.old",
            "editmamei-engine.exe.old3",
            "editmamei-engine.exe.oldx",
            "editmamei-engine.exe",
        ] {
            fs::write(dir.join(n), b"").unwrap();
        }
        remove_renamed_aside(&dir, "editmamei-engine.exe");
        assert!(!dir.join("editmamei-engine.exe.old").exists());
        assert!(!dir.join("editmamei-engine.exe.old3").exists());
        assert!(dir.join("editmamei-engine.exe.oldx").exists());
        assert!(dir.join("editmamei-engine.exe").exists());
    }

    #[test]
    fn resources_subfolder_layout() {
        let root = scratch("resources");
        make_engine(&root.join("resources").join("engine"));
        let exe = root.join("editmamei-engine.exe");
        let found = find_engine(&exe).unwrap();
        assert!(found.ends_with(Path::new("resources").join("engine")));
    }

    #[test]
    fn render_helper_beside_the_launcher_or_in_the_bundle_resources() {
        let root = scratch("helper");
        fs::create_dir_all(&root).unwrap();
        assert_eq!(find_render_helper(&root.join("editmamei-engine")), None);
        fs::write(root.join(render_helper_name()), b"x").unwrap();
        assert_eq!(
            find_render_helper(&root.join("editmamei-engine")),
            Some(root.join(render_helper_name()))
        );

        let contents = scratch("helper-bundle")
            .join("Editmamei Desktop.app")
            .join("Contents");
        fs::create_dir_all(contents.join("MacOS")).unwrap();
        fs::create_dir_all(contents.join("Resources")).unwrap();
        fs::write(contents.join("Resources").join(render_helper_name()), b"x").unwrap();
        assert_eq!(
            find_render_helper(&contents.join("MacOS").join("editmamei-desktop")),
            Some(contents.join("Resources").join(render_helper_name()))
        );
    }

    #[test]
    fn macos_bundle_layout_from_contents_macos() {
        let root = scratch("bundle");
        let contents = root.join("Editmamei Desktop.app").join("Contents");
        let engine = contents.join("Resources").join("engine");
        make_engine_with(&engine, "node");
        fs::create_dir_all(contents.join("MacOS")).unwrap();
        let exe = contents.join("MacOS").join("editmamei-desktop");
        assert_eq!(find_engine(&exe), Some(engine.clone()));
        assert_eq!(node_path(&engine), engine.join("node"));
    }

    #[test]
    fn dev_layout_from_target_profile() {
        let root = scratch("dev");
        make_engine(&root.join("resources").join("engine"));
        let profile = root.join("target").join("debug");
        fs::create_dir_all(&profile).unwrap();
        let exe = profile.join("editmamei-engine.exe");
        assert!(find_engine(&exe).is_some());
    }

    #[test]
    fn missing_engine_returns_none() {
        let root = scratch("missing");
        assert_eq!(find_engine(&root.join("editmamei-engine.exe")), None);
    }

    #[test]
    fn incomplete_engine_dir_is_skipped() {
        let root = scratch("incomplete");
        fs::create_dir_all(root.join("engine")).unwrap();
        fs::write(root.join("engine").join("node.exe"), b"").unwrap();
        assert_eq!(find_engine(&root.join("editmamei-engine.exe")), None);
    }
}

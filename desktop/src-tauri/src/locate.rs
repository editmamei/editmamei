//! Finds the staged engine folder relative to an executable.
//! Shared by the app and the launcher (`#[path]`-included, so it has no dependencies).

use std::path::{Path, PathBuf};

/// Engine folders to probe, relative to the directory of `exe`, in priority order:
/// installed layout (`engine/` beside the exe), a `resources/` subfolder, the macOS app bundle
/// (`Contents/MacOS/<exe>` with the engine in `Contents/Resources/engine`), and (debug builds) the
/// `cargo tauri dev` layout (`target/<profile>/` under `src-tauri/`).
pub fn candidates(exe: &Path) -> Vec<PathBuf> {
    let dir = match exe.parent() {
        Some(d) => d,
        None => return vec![],
    };
    #[allow(unused_mut)]
    let mut out = vec![dir.join("engine"), dir.join("resources").join("engine")];
    if let Some(contents) = dir.parent() {
        out.push(contents.join("Resources").join("engine"));
    }
    // Dev layout (debug builds only): <repo>/desktop/src-tauri/target/<profile>/exe -> src-tauri/resources/engine
    #[cfg(debug_assertions)]
    if let Some(src_tauri) = dir.parent().and_then(|p| p.parent()) {
        out.push(src_tauri.join("resources").join("engine"));
    }
    out
}

/// A folder is a usable engine if it holds node and the entry script.
pub fn is_engine_dir(dir: &Path) -> bool {
    dir.join("node.exe").is_file() && dir.join("dist").join("index.js").is_file()
        || dir.join("node").is_file() && dir.join("dist").join("index.js").is_file()
}

pub fn find_engine(exe: &Path) -> Option<PathBuf> {
    candidates(exe).into_iter().find(|c| is_engine_dir(c))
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
    fn resources_subfolder_layout() {
        let root = scratch("resources");
        make_engine(&root.join("resources").join("engine"));
        let exe = root.join("editmamei-engine.exe");
        let found = find_engine(&exe).unwrap();
        assert!(found.ends_with(Path::new("resources").join("engine")));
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

//! The fonts compose pages may use ship inside the app (`resources/fonts`, the files `fonts.lock` pins). The engine looks
//! for each one in `~/.editmamei/fonts` and checks its sum there before it downloads anything, so the bundled copies are
//! put in place before the engine starts and compose works offline and on networks that block the download. Best effort:
//! a file that cannot be copied is fetched by the engine as before.

use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Larger than any pinned file: a bigger one is not a font this app shipped.
const MAX_FILE: u64 = 10 * 1024 * 1024;
const LICENSES: [&str; 3] = ["ofl", "apache", "ufl"];

fn family_ok(name: &str) -> bool {
    (1..=60).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

fn file_ok(name: &str) -> bool {
    (name.ends_with(".ttf") || name.ends_with(".txt"))
        && name.len() <= 220
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-[],.".contains(&b))
        && !name.starts_with('.')
}

/// The real directories and plain files of `dir` (links are never followed), by name.
fn entries(dir: &Path, want_dirs: bool) -> Vec<(String, PathBuf)> {
    let Ok(read) = std::fs::read_dir(dir) else {
        return vec![];
    };
    read.flatten()
        .filter(|e| {
            e.file_type()
                .is_ok_and(|t| if want_dirs { t.is_dir() } else { t.is_file() })
        })
        .filter_map(|e| Some((e.file_name().into_string().ok()?, e.path())))
        .collect()
}

fn copy_one(from: &Path, to: &Path, size: u64) -> bool {
    if std::fs::metadata(to).is_ok_and(|m| m.is_file() && m.len() == size) {
        return false;
    }
    let Some(parent) = to.parent() else {
        return false;
    };
    let part = to.with_extension(format!("{}.part", std::process::id()));
    let ok = std::fs::create_dir_all(parent).is_ok()
        && std::fs::copy(from, &part).is_ok()
        && std::fs::rename(&part, to).is_ok();
    if !ok {
        let _ = std::fs::remove_file(&part);
    }
    ok
}

/// Copies each bundled file (`<license>/<family>/<file>`, the layout `fonts.lock` uses) that is missing from `dest` or has
/// a different size. Anything else in `src` is left alone. Returns how many files were copied.
pub(crate) fn seed(src: &Path, dest: &Path) -> usize {
    let mut copied = 0;
    for (license, lic_dir) in entries(src, true) {
        if !LICENSES.contains(&license.as_str()) {
            continue;
        }
        for (family, fam_dir) in entries(&lic_dir, true) {
            if !family_ok(&family) {
                continue;
            }
            for (file, path) in entries(&fam_dir, false) {
                let Ok(meta) = std::fs::metadata(&path) else {
                    continue;
                };
                if !file_ok(&file) || meta.len() == 0 || meta.len() > MAX_FILE {
                    continue;
                }
                if copy_one(
                    &path,
                    &dest.join(&license).join(&family).join(&file),
                    meta.len(),
                ) {
                    copied += 1;
                }
            }
        }
    }
    copied
}

fn bundled_dir(app: &AppHandle) -> Option<PathBuf> {
    let mut tried = vec![];
    if let Ok(res) = app.path().resource_dir() {
        tried.push(res.join("fonts"));
    }
    // The source tree's fetched copy: development builds only, never an installed app.
    #[cfg(debug_assertions)]
    tried.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("fonts"),
    );
    tried.into_iter().find(|p| p.is_dir())
}

/// Puts the bundled fonts where the engine looks first. Quick when they are already there (one size check per file).
pub(crate) fn seed_for(app: &AppHandle) {
    let (Some(src), Ok(home)) = (bundled_dir(app), app.path().home_dir()) else {
        return;
    };
    seed(&src, &home.join(".editmamei").join("fonts"));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn tmp(name: &str) -> Tmp {
        let p = std::env::temp_dir().join(format!("em-fonts-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }
    fn put(root: &Path, rel: &str, body: &[u8]) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, body).unwrap();
    }

    #[test]
    fn copies_missing_and_changed_files_and_keeps_the_rest() {
        let t = tmp("seed");
        let (src, dest) = (t.0.join("src"), t.0.join("dest"));
        put(&src, "ofl/inter/Inter[opsz,wght].ttf", b"font-bytes");
        put(&src, "ofl/inter/OFL.txt", b"license");
        put(&src, "apache/roboto/Roboto-Bold.ttf", b"roboto");
        put(&dest, "ofl/inter/OFL.txt", b"license");
        put(&dest, "apache/roboto/Roboto-Bold.ttf", b"bad");

        assert_eq!(seed(&src, &dest), 2);
        assert_eq!(
            fs::read(dest.join("ofl/inter/Inter[opsz,wght].ttf")).unwrap(),
            b"font-bytes"
        );
        assert_eq!(
            fs::read(dest.join("apache/roboto/Roboto-Bold.ttf")).unwrap(),
            b"roboto"
        );
        // A second run finds everything in place.
        assert_eq!(seed(&src, &dest), 0);
        let leftovers: Vec<_> = fs::read_dir(dest.join("ofl/inter"))
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".part"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[test]
    fn takes_only_the_lock_layout() {
        let t = tmp("layout");
        let (src, dest) = (t.0.join("src"), t.0.join("dest"));
        put(&src, "placeholder.txt", b"x");
        put(&src, "ofl/stray.ttf", b"x");
        put(&src, "other/inter/Inter.ttf", b"x");
        put(&src, "ofl/Inter/Inter.ttf", b"x");
        put(&src, "ofl/inter/run.exe", b"x");
        put(&src, "ofl/inter/.hidden.ttf", b"x");
        put(&src, "ofl/inter/empty.ttf", b"");
        put(&src, "ofl/inter/deep/Inter.ttf", b"x");
        assert_eq!(seed(&src, &dest), 0);
        assert!(!dest.exists());
    }

    #[test]
    fn a_missing_bundle_does_nothing() {
        let t = tmp("missing");
        assert_eq!(seed(&t.0.join("nope"), &t.0.join("dest")), 0);
        assert!(!t.0.join("dest").exists());
    }

    #[test]
    fn names_match_the_lock() {
        assert!(family_ok("pressstart2p"));
        assert!(!family_ok("Inter") && !family_ok("") && !family_ok("a/b"));
        assert!(file_ok("Inter-Italic[opsz,wght].ttf") && file_ok("OFL.txt"));
        assert!(!file_ok("a.otf") && !file_ok("..ttf") && !file_ok("a b.ttf"));
    }
}

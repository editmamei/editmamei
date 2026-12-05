//! An install made with Nix runs from the read-only Nix store, a path that changes with every version and is deleted
//! once nothing uses it. Nix updates such an install, not the app, and the AI apps are pointed at the profile's link to
//! the launcher, which follows each update, never at the store path.

use std::path::{Path, PathBuf};

/// Whether the program at `exe` was installed with Nix.
pub fn installed_with_nix(exe: &Path) -> bool {
    exe.starts_with("/nix/store")
}

/// Where Nix profiles link their programs, most specific first: the user's own profile, the per-user profile NixOS and
/// Home Manager fill, then the system's.
fn profile_bins(home: Option<&Path>, user: Option<&str>) -> Vec<PathBuf> {
    let mut out = vec![];
    if let Some(home) = home {
        out.push(home.join(".nix-profile/bin"));
        out.push(home.join(".local/state/nix/profile/bin"));
    }
    if let Some(user) = user.filter(|u| !u.is_empty() && !u.contains('/')) {
        out.push(Path::new("/etc/profiles/per-user").join(user).join("bin"));
    }
    out.push(PathBuf::from("/run/current-system/sw/bin"));
    out
}

/// For a launcher in the Nix store, the first profile link named like it that leads to this same launcher. `None`
/// outside Nix, or when no profile holds this version (run from `nix run`, or from a store path directly).
pub fn stable_launcher(
    launcher: &Path,
    home: Option<&Path>,
    user: Option<&str>,
) -> Option<PathBuf> {
    if !installed_with_nix(launcher) {
        return None;
    }
    link_to(launcher, &profile_bins(home, user))
}

/// The first link in `bins`, named like `program`, that leads to `program` itself.
fn link_to(program: &Path, bins: &[PathBuf]) -> Option<PathBuf> {
    let name = program.file_name()?;
    let target = std::fs::canonicalize(program).ok()?;
    bins.iter()
        .map(|bin| bin.join(name))
        .find(|link| std::fs::canonicalize(link).is_ok_and(|t| t == target))
}

/// `stable_launcher` for the person running the app.
pub fn stable_launcher_here(launcher: &Path) -> Option<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let user = std::env::var("USER").ok();
    stable_launcher(launcher, home.as_deref(), user.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_store_path_is_a_nix_install() {
        assert!(installed_with_nix(Path::new(
            "/nix/store/abc-editmamei-desktop-0.11.15/bin/.editmamei-desktop-wrapped"
        )));
        assert!(!installed_with_nix(Path::new("/usr/bin/editmamei-desktop")));
        assert!(!installed_with_nix(Path::new("/home/a/nix/store/x")));
        assert!(!installed_with_nix(Path::new("/nix/storefront/x")));
    }

    #[test]
    fn profiles_are_tried_user_first_and_a_strange_user_name_is_skipped() {
        let bins = profile_bins(Some(Path::new("/home/a")), Some("a"));
        assert_eq!(
            bins,
            [
                "/home/a/.nix-profile/bin",
                "/home/a/.local/state/nix/profile/bin",
                "/etc/profiles/per-user/a/bin",
                "/run/current-system/sw/bin"
            ]
            .map(PathBuf::from)
        );
        assert_eq!(
            profile_bins(None, Some("../x")),
            [PathBuf::from("/run/current-system/sw/bin")]
        );
    }

    #[test]
    fn outside_the_store_the_launcher_is_used_as_it_is() {
        assert_eq!(
            stable_launcher(
                Path::new("/usr/lib/Editmamei Desktop/editmamei-engine"),
                Some(Path::new("/home/a")),
                Some("a")
            ),
            None
        );
    }

    /// A profile's link is chosen only when it leads to this very launcher, never to another install's.
    #[cfg(unix)]
    #[test]
    fn only_a_link_to_this_launcher_is_chosen() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(format!("nix-links-{}", std::process::id()));
        let (store, other, mine) = (
            root.join("store"),
            root.join("other/bin"),
            root.join("mine/bin"),
        );
        for d in [&store, &other, &mine] {
            std::fs::create_dir_all(d).unwrap();
        }
        let launcher = store.join("editmamei-engine");
        std::fs::write(&launcher, b"").unwrap();
        std::fs::write(store.join("older"), b"").unwrap();
        symlink(store.join("older"), other.join("editmamei-engine")).unwrap();
        let bins = [other.clone(), mine.clone()];
        assert_eq!(link_to(&launcher, &bins), None);
        symlink(&launcher, mine.join("editmamei-engine")).unwrap();
        assert_eq!(
            link_to(&launcher, &bins),
            Some(mine.join("editmamei-engine"))
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}

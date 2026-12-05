//! Small helpers the command modules share.

use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

/// The service name every secret in the system keychain is stored under.
pub const KEY_SERVICE: &str = "Editmamei Desktop";

/// Runs a child process without a console window flashing up (Windows only).
#[cfg(windows)]
pub fn no_window(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
}
#[cfg(not(windows))]
pub fn no_window(_cmd: &mut Command) {}

/// Seconds since the Unix epoch (0 if the clock is before it).
pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Whether a URL host is this computer: `127.0.0.1`, `localhost` or `::1`.
pub fn is_loopback_host(host: Option<&str>) -> bool {
    matches!(host, Some("127.0.0.1" | "localhost" | "[::1]" | "::1"))
}

/// Whether `path`, as written, is under `/Volumes/` (also spelled `/System/Volumes/Data/Volumes/`) or holds an
/// `/AppTranslocation/` folder, in any case (APFS is usually case-insensitive, so `/VOLUMES/x` is the same place).
fn looks_transient(path: &str) -> bool {
    let p = path.to_ascii_lowercase();
    let p = p.strip_prefix("/system/volumes/data").unwrap_or(p.as_str());
    p.starts_with("/volumes/") || p.contains("/apptranslocation/")
}

/// Whether a macOS launcher is somewhere that goes away: a mounted disk image (anything under `/Volumes/`, where a
/// later disk with the same name could take its place), or the random folder macOS runs an app from when it was
/// opened unmoved from Downloads (App Translocation, under `/private/var/folders/…`). The path is tested as written
/// and again with every link resolved, so a link that leads into either place counts too.
pub fn transient_mac_launcher(launcher: &str) -> bool {
    looks_transient(launcher)
        || std::fs::canonicalize(launcher).is_ok_and(|p| looks_transient(&p.to_string_lossy()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_places_on_a_mac_that_go_away_in_any_case() {
        for gone in [
            "/Volumes/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/VOLUMES/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/volumes/x/editmamei-engine",
            "/System/Volumes/Data/Volumes/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/system/volumes/data/volumes/x/editmamei-engine",
            "/private/var/folders/xy/abc/T/AppTranslocation/0F1E-4B5A/d/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/private/var/folders/xy/abc/T/apptranslocation/0F1E-4B5A/d/x/editmamei-engine",
            "/private/var/folders/xy/abc/T/APPTRANSLOCATION/0F1E-4B5A/d/x/editmamei-engine",
        ] {
            assert!(transient_mac_launcher(gone), "{gone}");
        }
        for stays in [
            "/Applications/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/Users/a/Applications/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "/Users/a/Volumes/x/editmamei-engine",
            "/Users/a/AppTranslocationNotes/editmamei-engine",
            "/System/Volumes/Data/Users/a/Applications/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
            "",
        ] {
            assert!(!transient_mac_launcher(stays), "{stays}");
        }
    }

    /// A link whose own path looks fine but leads into a translocated folder counts as that folder.
    #[cfg(unix)]
    #[test]
    fn a_link_into_a_place_that_goes_away_counts_as_that_place() {
        let dir = std::env::temp_dir().join(format!("editmamei-util-{}", std::process::id()));
        let real = dir.join("T").join("AppTranslocation").join("ABC").join("d");
        std::fs::create_dir_all(&real).unwrap();
        let launcher = real.join("editmamei-engine");
        std::fs::write(&launcher, "").unwrap();
        let link = dir.join("Applications");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let through = link.join("editmamei-engine");
        assert!(!looks_transient(&through.to_string_lossy()));
        assert!(transient_mac_launcher(&through.to_string_lossy()));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn loopback_hosts_are_this_computer_only() {
        for h in ["127.0.0.1", "localhost", "[::1]", "::1"] {
            assert!(is_loopback_host(Some(h)), "{h}");
        }
        for h in ["localhost.evil.com", "10.0.0.1", "example.com", "127.0.0.2"] {
            assert!(!is_loopback_host(Some(h)), "{h}");
        }
        assert!(!is_loopback_host(None));
    }

    #[test]
    fn the_clock_is_after_2020() {
        assert!(now_secs() > 1_577_836_800);
    }
}

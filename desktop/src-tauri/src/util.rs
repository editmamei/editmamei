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

#[cfg(test)]
mod tests {
    use super::*;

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

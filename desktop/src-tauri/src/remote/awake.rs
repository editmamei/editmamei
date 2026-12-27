//! What this app asks of the system while AI apps work here, so that a computer nobody sits at goes on answering.

use std::time::Duration;

/// For as long as an edit runs, the computer does not go to sleep by itself: the person at work is somewhere else, and it
/// would look idle. The screen may still turn off. On Linux this does nothing.
pub async fn stay_awake() {
    #[cfg(all(target_os = "macos", feature = "remote"))]
    let _asked = mac::Asked::to_stay_awake("An AI app is editing photos");
    loop {
        #[cfg(windows)]
        {
            #[link(name = "kernel32")]
            unsafe extern "system" {
                fn SetThreadExecutionState(flags: u32) -> u32;
            }
            const ES_SYSTEM_REQUIRED: u32 = 1;
            // SAFETY: it takes a number, and only starts the system's idle time over.
            unsafe { SetThreadExecutionState(ES_SYSTEM_REQUIRED) };
        }
        tokio::time::sleep(Duration::from_secs(30)).await;
    }
}

/// For as long as the answer is kept, macOS does not slow this app down because its window is closed (App Nap), which
/// would hold up the line. The computer may go to sleep.
#[cfg(all(target_os = "macos", feature = "remote"))]
pub fn keep_answering() -> impl Send {
    mac::Asked::to_keep_answering("Remote control is on")
}

#[cfg(all(target_os = "macos", feature = "remote"))]
mod mac {
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    /// Something asked of macOS, until this is dropped. The system lists it under its reason (`pmset -g assertions`).
    pub struct Asked(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    // SAFETY: it is a token that is only kept, and given back to `NSProcessInfo`, which can be used from any thread.
    unsafe impl Send for Asked {}

    impl Asked {
        pub fn to_stay_awake(why: &str) -> Self {
            Self::new(NSActivityOptions::UserInitiated, why)
        }

        pub fn to_keep_answering(why: &str) -> Self {
            Self::new(NSActivityOptions::UserInitiatedAllowingIdleSystemSleep, why)
        }

        fn new(what: NSActivityOptions, why: &str) -> Self {
            autoreleasepool(|_| {
                let why = NSString::from_str(why);
                Self(NSProcessInfo::processInfo().beginActivityWithOptions_reason(what, &why))
            })
        }
    }

    impl Drop for Asked {
        fn drop(&mut self) {
            // SAFETY: the token is one that `beginActivity` gave, and is given back once.
            autoreleasepool(|_| unsafe { NSProcessInfo::processInfo().endActivity(&self.0) });
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::time::{Duration, Instant};

        /// The line in which macOS itself says that it does not go to sleep, and why.
        fn listed(why: &str) -> Option<String> {
            let out = std::process::Command::new("/usr/bin/pmset")
                .args(["-g", "assertions"])
                .output()
                .unwrap();
            let all = String::from_utf8_lossy(&out.stdout).into_owned();
            assert!(all.contains("PreventUserIdleSystemSleep"), "{all}");
            let line = all.lines().find(|l| l.contains(why));
            line.map(str::to_string)
        }

        fn soon(why: &str, there: bool) -> bool {
            let until = Instant::now() + Duration::from_secs(10);
            while Instant::now() < until {
                if listed(why).is_some() == there {
                    return true;
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            false
        }

        #[test]
        fn macos_is_kept_awake_for_as_long_as_it_is_asked_and_no_longer() {
            let why = format!("editmamei test awake {}", std::process::id());
            assert!(listed(&why).is_none());
            let asked = Asked::to_stay_awake(&why);
            assert!(soon(&why, true));
            let line = listed(&why).unwrap();
            assert!(line.contains("PreventUserIdleSystemSleep"), "{line}");
            // Given back on another thread, as an edit may end on one.
            std::thread::spawn(move || drop(asked)).join().unwrap();
            assert!(soon(&why, false));
        }

        #[test]
        fn a_computer_that_only_waits_for_an_edit_may_go_to_sleep() {
            let why = format!("editmamei test answering {}", std::process::id());
            let _asked = Asked::to_keep_answering(&why);
            std::thread::sleep(Duration::from_secs(1));
            let line = listed(&why).unwrap_or_default();
            assert!(!line.contains("SystemSleep"), "{line}");
        }
    }
}

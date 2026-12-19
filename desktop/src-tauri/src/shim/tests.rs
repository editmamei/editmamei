//! Each test makes its own home folder under the system temp folder and runs the shim with `/bin/sh`, as an AI app
//! would. The Nix case needs no Nix: the launcher is reached through a link that is moved to a new target, the way
//! `nix profile upgrade` moves the profile's link to a new store path.

use super::unix::{check_dir, check_file, write_shim_as};
use super::*;
use std::io::ErrorKind;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

static NEXT: AtomicUsize = AtomicUsize::new(0);

fn uid() -> u32 {
    // SAFETY: geteuid has no preconditions.
    unsafe { libc::geteuid() }
}

/// A fresh, empty home folder.
fn home() -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "editmamei-shim-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Starts `cmd`, waiting for up to 10 seconds while its file is still open for writing. Linux refuses to run such a file
/// ("Text file busy"), and a test that starts a program while another test writes one holds a copy of that write handle
/// until its own program is running. A file that has started once has no copy left, so it can't be refused again.
fn start(cmd: &mut Command) -> Child {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        match cmd.spawn() {
            Err(e) if e.kind() == ErrorKind::ExecutableFileBusy && Instant::now() < until => {
                std::thread::sleep(Duration::from_millis(5));
            }
            started => return started.unwrap(),
        }
    }
}

/// An executable `sh` script at `path` that prints `label`, its args (one per line) and `$EDITMAMEI_TEST_ENV`. It is run
/// once here, so the shim, which cannot wait for it, never finds it busy.
fn script(path: &Path, label: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(
        path,
        format!(
            "#!/bin/sh\necho {label}\nfor a in \"$@\"; do printf '[%s]\\n' \"$a\"; done\n\
             printf 'env=[%s]\\n' \"$EDITMAMEI_TEST_ENV\"\n"
        ),
    )
    .unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut once = Command::new(path);
    once.stdin(Stdio::null()).stdout(Stdio::null());
    assert!(start(&mut once).wait().unwrap().success());
}

/// Saves `clients` the way the engine does (`{"v":1,"clients":{id:{"entry":...}}}`).
fn save_previous(home: &Path, clients: serde_json::Value) {
    let dir = editmamei_dir(home);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(
        dir.join(PREVIOUS_ENTRIES_FILE),
        serde_json::json!({ "v": 1, "clients": clients }).to_string(),
    )
    .unwrap();
}

struct Ran {
    code: i32,
    out: String,
    err: String,
}

/// Runs the shim as an AI app would, failing the test if it has not ended within 10 seconds.
fn run(shim: &Path, args: &[&str]) -> Ran {
    let mut child = start(
        Command::new(shim)
            .args(args)
            .env_remove("EDITMAMEI_TEST_ENV")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    );
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        if child.try_wait().unwrap().is_some() {
            break;
        }
        if Instant::now() > until {
            let _ = child.kill();
            panic!("the shim did not end within 10 seconds");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let out = child.wait_with_output().unwrap();
    Ran {
        code: out.status.code().unwrap_or(-1),
        out: String::from_utf8_lossy(&out.stdout).into_owned(),
        err: String::from_utf8_lossy(&out.stderr).into_owned(),
    }
}

#[test]
fn runs_the_launcher_with_the_apps_other_args() {
    let h = home();
    let launcher = h.join("Editmamei Desktop.app/Contents/MacOS/editmamei-engine");
    script(&launcher, "launcher");
    let shim = write_shim(&h, launcher.to_str().unwrap()).unwrap();
    assert_eq!(shim, shim_path(&h));
    let r = run(&shim, &["--client", "cursor", "x y"]);
    assert_eq!(r.code, 0, "{}", r.err);
    assert_eq!(r.out, "launcher\n[x y]\nenv=[]\n");
    // No --client at all: every arg goes to the launcher.
    assert_eq!(run(&shim, &["a"]).out, "launcher\n[a]\nenv=[]\n");
}

#[test]
fn the_file_and_its_folder_are_the_users_alone() {
    let h = home();
    // A folder made earlier with looser permissions is tightened.
    let bin = editmamei_dir(&h).join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    save_previous(
        &h,
        serde_json::json!({ "cursor": { "entry": { "command": "npx", "env": { "EDITMAMEI_LICENSE_KEY": "k-secret" } } } }),
    );
    let shim = write_shim(&h, "/nowhere/editmamei-engine").unwrap();
    let file = std::fs::metadata(&shim).unwrap();
    let dir = std::fs::metadata(&bin).unwrap();
    assert_eq!(file.mode() & 0o777, 0o700);
    assert_eq!(dir.mode() & 0o777, 0o700);
    assert_eq!(file.uid(), uid());
    assert_eq!(dir.uid(), uid());
    // The key is in the file (it must be replayed), which only this user can open.
    assert!(std::fs::read_to_string(&shim).unwrap().contains("k-secret"));
    // No temporary file is left behind.
    let names: Vec<_> = std::fs::read_dir(&bin)
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(names, [SHIM_NAME]);
}

#[test]
fn a_missing_folder_is_made_private_with_its_parent() {
    let h = home();
    let shim = write_shim(&h, "/nowhere/editmamei-engine").unwrap();
    for dir in [editmamei_dir(&h), editmamei_dir(&h).join("bin")] {
        assert_eq!(std::fs::metadata(dir).unwrap().mode() & 0o777, 0o700);
    }
    assert!(shim.exists());
}

#[test]
fn replays_the_earlier_entry_exactly_when_the_launcher_is_gone() {
    let h = home();
    let earlier = h.join("tools/earlier engine");
    script(&earlier, "earlier");
    let odd = "it's \"$HOME\" `id` $(id) \\ ; & | * ?\nsecond line";
    save_previous(
        &h,
        serde_json::json!({
            "cursor": { "entry": { "command": earlier, "args": ["-y", odd], "env": { "EDITMAMEI_TEST_ENV": odd } } },
            "codex": { "entry": null }
        }),
    );
    let shim = write_shim(&h, h.join("gone/editmamei-engine").to_str().unwrap()).unwrap();
    let r = run(&shim, &["--client", "cursor"]);
    assert_eq!(r.code, 0, "{}", r.err);
    assert_eq!(r.out, format!("earlier\n[-y]\n[{odd}]\nenv=[{odd}]\n"));
}

#[test]
fn says_what_happened_and_exits_1_when_there_is_nothing_to_run() {
    let h = home();
    save_previous(&h, serde_json::json!({ "codex": { "entry": null } }));
    let shim = write_shim(&h, h.join("gone/editmamei-engine").to_str().unwrap()).unwrap();
    for args in [
        &["--client", "codex"][..],
        &["--client", "cursor"],
        &["--client"],
        &[],
    ] {
        let r = run(&shim, args);
        assert_eq!(r.code, 1);
        assert_eq!(r.out, "");
        assert_eq!(r.err, format!("{GONE_MESSAGE}\n"));
    }
}

#[test]
fn moving_the_app_or_dragging_it_to_the_trash_falls_back_until_it_starts_again() {
    let h = home();
    let apps = h.join("Applications");
    let app = apps.join("Editmamei Desktop.app");
    let launcher = |app: &Path| app.join("Contents/MacOS/editmamei-engine");
    script(&launcher(&app), "launcher");
    let earlier = h.join("bin/npx");
    script(&earlier, "earlier");
    save_previous(
        &h,
        serde_json::json!({ "cursor": { "entry": { "command": earlier, "args": ["-y", "editmamei"] } } }),
    );
    let shim = write_shim(&h, launcher(&app).to_str().unwrap()).unwrap();
    assert!(
        run(&shim, &["--client", "cursor"])
            .out
            .starts_with("launcher\n")
    );

    // Moved to another folder: the earlier setup runs until the app starts from its new place.
    let moved = h.join("Elsewhere/Editmamei Desktop.app");
    std::fs::create_dir_all(moved.parent().unwrap()).unwrap();
    std::fs::rename(&app, &moved).unwrap();
    assert_eq!(
        run(&shim, &["--client", "cursor"]).out,
        "earlier\n[-y]\n[editmamei]\nenv=[]\n"
    );
    write_shim(&h, launcher(&moved).to_str().unwrap()).unwrap();
    assert!(
        run(&shim, &["--client", "cursor"])
            .out
            .starts_with("launcher\n")
    );

    // Dragged to the Trash: the earlier setup runs, and an app with none says what happened.
    let trash = h.join(".Trash");
    std::fs::create_dir_all(&trash).unwrap();
    std::fs::rename(&moved, trash.join("Editmamei Desktop.app")).unwrap();
    assert!(
        run(&shim, &["--client", "cursor"])
            .out
            .starts_with("earlier\n")
    );
    let r = run(&shim, &["--client", "claude-desktop"]);
    assert_eq!((r.code, r.err), (1, format!("{GONE_MESSAGE}\n")));
}

#[test]
fn follows_a_nix_profile_link_to_each_new_store_path() {
    let h = home();
    let store_a = h.join("nix/store/aaa-editmamei-desktop-0.11.17/bin/editmamei-engine");
    let store_b = h.join("nix/store/bbb-editmamei-desktop-0.11.18/bin/editmamei-engine");
    script(&store_a, "version a");
    script(&store_b, "version b");
    let link = h.join(".nix-profile/bin/editmamei-engine");
    std::fs::create_dir_all(link.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink(&store_a, &link).unwrap();
    let shim = write_shim(&h, link.to_str().unwrap()).unwrap();
    assert!(run(&shim, &[]).out.starts_with("version a\n"));
    // The upgrade moves the link and removes the old store path; the shim is not rewritten in between.
    std::fs::remove_file(&link).unwrap();
    std::os::unix::fs::symlink(&store_b, &link).unwrap();
    std::fs::remove_dir_all(h.join("nix/store/aaa-editmamei-desktop-0.11.17")).unwrap();
    assert!(run(&shim, &[]).out.starts_with("version b\n"));
}

#[test]
fn refuses_a_linked_folder_and_never_writes_through_it() {
    let h = home();
    let elsewhere = h.join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::fs::create_dir_all(editmamei_dir(&h)).unwrap();
    std::os::unix::fs::symlink(&elsewhere, editmamei_dir(&h).join("bin")).unwrap();
    let err = write_shim(&h, "/nowhere/editmamei-engine").unwrap_err();
    assert!(err.contains("is a link"), "{err}");
    assert_eq!(std::fs::read_dir(&elsewhere).unwrap().count(), 0);
}

#[test]
fn refuses_a_linked_shim_and_leaves_what_it_points_at_alone() {
    let h = home();
    let bin = editmamei_dir(&h).join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let victim = h.join("victim");
    std::fs::write(&victim, "keep").unwrap();
    std::os::unix::fs::symlink(&victim, bin.join(SHIM_NAME)).unwrap();
    let err = write_shim(&h, "/nowhere/editmamei-engine").unwrap_err();
    assert!(err.contains("is a link"), "{err}");
    assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");
    assert!(
        std::fs::symlink_metadata(bin.join(SHIM_NAME))
            .unwrap()
            .file_type()
            .is_symlink()
    );
}

#[test]
fn refuses_a_folder_or_shim_that_belongs_to_another_user() {
    let h = home();
    let bin = editmamei_dir(&h).join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let other = uid().wrapping_add(1);
    let dir = std::fs::symlink_metadata(&bin).unwrap();
    assert_eq!(check_dir(&dir, other), Err("belongs to another user"));
    assert_eq!(check_dir(&dir, uid()), Ok(()));
    let err = write_shim_as(&h, "/nowhere/editmamei-engine", other).unwrap_err();
    assert!(err.contains("belongs to another user"), "{err}");
    assert!(!bin.join(SHIM_NAME).exists());

    write_shim(&h, "/nowhere/editmamei-engine").unwrap();
    let file = std::fs::symlink_metadata(bin.join(SHIM_NAME)).unwrap();
    assert_eq!(check_file(&file, other), Err("belongs to another user"));
    assert_eq!(check_file(&dir, uid()), Err("is not a file"));
}

#[test]
fn rewrites_only_when_something_changed() {
    let h = home();
    let shim = write_shim(&h, "/a/editmamei-engine").unwrap();
    let before = std::fs::metadata(&shim).unwrap().ino();
    write_shim(&h, "/a/editmamei-engine").unwrap();
    assert_eq!(std::fs::metadata(&shim).unwrap().ino(), before);
    write_shim(&h, "/b/editmamei-engine").unwrap();
    assert!(
        std::fs::read_to_string(&shim)
            .unwrap()
            .contains("launcher='/b/editmamei-engine'")
    );
}

#[test]
fn never_replays_desktops_own_programs_or_what_sh_cannot_run_exactly() {
    let e = |command: &str| Entry {
        command: command.into(),
        args: vec![],
        env: BTreeMap::new(),
    };
    let mut bad_env = e("npx");
    bad_env.env.insert("NOT-A-NAME".into(), "v".into());
    let mut nul = e("npx");
    nul.args.push("a\0b".into());
    for entry in [
        e("/home/a/.editmamei/bin/editmamei-desktop-engine"),
        e("/Applications/Old.app/Contents/MacOS/editmamei-engine"),
        e("  "),
        bad_env,
        nul,
    ] {
        let previous = BTreeMap::from([("cursor".to_string(), entry)]);
        assert!(!shim_text("/x/editmamei-engine", &previous).contains("'cursor')"));
    }
    let unknown = BTreeMap::from([("other-app".to_string(), e("npx"))]);
    assert!(!shim_text("/x/editmamei-engine", &unknown).contains("other-app"));
    let fine = BTreeMap::from([("cursor".to_string(), e("npx"))]);
    assert!(shim_text("/x/editmamei-engine", &fine).contains("  'cursor')\n    exec 'npx'\n"));
}

#[test]
fn reads_only_a_well_formed_record() {
    let h = home();
    save_previous(
        &h,
        serde_json::json!({ "cursor": { "entry": { "command": "npx" } }, "codex": { "entry": null }, "x": { "entry": { "command": "y" } } }),
    );
    let read = previous_entries(&h);
    assert_eq!(read.keys().collect::<Vec<_>>(), ["cursor"]);
    std::fs::write(editmamei_dir(&h).join(PREVIOUS_ENTRIES_FILE), "{ not json").unwrap();
    assert!(previous_entries(&h).is_empty());
    std::fs::write(
        editmamei_dir(&h).join(PREVIOUS_ENTRIES_FILE),
        r#"{"v":2,"clients":{"cursor":{"entry":{"command":"npx"}}}}"#,
    )
    .unwrap();
    assert!(previous_entries(&h).is_empty());
}

#[test]
fn a_copy_on_a_disk_image_or_translocated_keeps_the_last_good_launcher() {
    let h = home();
    let good = "/Applications/Editmamei Desktop.app/Contents/MacOS/editmamei-engine";
    let shim = refresh(&h, good, true).unwrap().unwrap();
    let before = std::fs::read_to_string(&shim).unwrap();
    for gone in [
        "/Volumes/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
        "/private/var/folders/xy/T/AppTranslocation/ABC/d/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
        "/VOLUMES/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
        "/private/var/folders/xy/T/apptranslocation/ABC/d/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
    ] {
        assert_eq!(refresh(&h, gone, true).unwrap(), Some(shim.clone()));
        assert_eq!(std::fs::read_to_string(&shim).unwrap(), before, "{gone}");
    }
    // A copy in Applications (moved, or a newer one) still rewrites it.
    let moved = "/Users/a/Applications/Editmamei Desktop.app/Contents/MacOS/editmamei-engine";
    refresh(&h, moved, true).unwrap();
    assert!(
        std::fs::read_to_string(&shim)
            .unwrap()
            .contains(&format!("launcher='{moved}'"))
    );
}

#[test]
fn a_first_start_from_a_disk_image_writes_no_shim() {
    let h = home();
    let dmg = "/Volumes/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine";
    assert_eq!(refresh(&h, dmg, true).unwrap(), None);
    assert!(!shim_path(&h).exists());
}

#[test]
fn off_a_mac_the_place_never_matters() {
    let h = home();
    let mounted = "/Volumes/data/editmamei/editmamei-engine";
    let shim = refresh(&h, mounted, false).unwrap().unwrap();
    assert!(
        std::fs::read_to_string(shim)
            .unwrap()
            .contains(&format!("launcher='{mounted}'"))
    );
}

#[test]
fn reads_back_the_launcher_a_shim_names() {
    for launcher in [
        "/Applications/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
        "/x/it's here",
        "",
    ] {
        let text = shim_text(launcher, &BTreeMap::new());
        assert_eq!(
            stored_launcher(&text).as_deref(),
            Some(launcher),
            "{launcher}"
        );
    }
    assert_eq!(stored_launcher("#!/bin/sh\necho hi\n"), None);
    assert_eq!(stored_launcher("launcher=/no/quotes\n"), None);
}

/// A shim that already names a place that goes away (an older build wrote it, or the file was changed) is never kept
/// as "the last good launcher": a copy that goes away rewrites it with no launcher, and the AI app gets its earlier
/// setup, or the message.
#[test]
fn a_kept_launcher_that_itself_goes_away_is_dropped() {
    for stale in [
        "/Volumes/Editmamei Desktop/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
        "/private/var/folders/xy/T/AppTranslocation/ABC/d/Editmamei Desktop.app/Contents/MacOS/editmamei-engine",
        "/volumes/editmamei desktop/x/editmamei-engine",
    ] {
        let h = home();
        let earlier = h.join("earlier/npx");
        script(&earlier, "earlier");
        save_previous(
            &h,
            serde_json::json!({ "cursor": { "entry": { "command": earlier.to_str().unwrap() } } }),
        );
        let shim = write_shim(&h, stale).unwrap();
        let dmg =
            "/Volumes/Editmamei Desktop 1/Editmamei Desktop.app/Contents/MacOS/editmamei-engine";
        assert_eq!(refresh(&h, dmg, true).unwrap(), Some(shim.clone()));
        let text = std::fs::read_to_string(&shim).unwrap();
        assert_eq!(stored_launcher(&text).as_deref(), Some(""), "{stale}");
        assert!(!text.contains("/Volumes/"), "{stale}");
        let r = run(&shim, &["--client", "cursor"]);
        assert_eq!(
            (r.code, r.out.as_str()),
            (0, "earlier\nenv=[]\n"),
            "{}",
            r.err
        );
        let r = run(&shim, &["--client", "codex"]);
        assert_eq!(r.code, 1);
        assert!(r.err.contains(GONE_MESSAGE));
    }
}

/// A launcher whose own path looks fine but is a link into a translocated folder is that folder: it is not written,
/// and as the shim's stored launcher it is not kept.
#[test]
fn a_link_into_a_place_that_goes_away_is_that_place() {
    let h = home();
    let real = h.join("T/AppTranslocation/ABC/d/Editmamei Desktop.app/Contents/MacOS");
    let launcher = real.join("editmamei-engine");
    script(&launcher, "translocated");
    let apps = h.join("Applications");
    std::os::unix::fs::symlink(h.join("T/AppTranslocation/ABC/d"), &apps).unwrap();
    let linked = apps.join("Editmamei Desktop.app/Contents/MacOS/editmamei-engine");
    let linked = linked.to_str().unwrap();

    // A first start through the link writes nothing.
    assert_eq!(refresh(&h, linked, true).unwrap(), None);
    // A shim naming the link is not kept.
    let shim = write_shim(&h, linked).unwrap();
    assert_eq!(refresh(&h, linked, true).unwrap(), Some(shim.clone()));
    assert_eq!(
        stored_launcher(&std::fs::read_to_string(&shim).unwrap()).as_deref(),
        Some("")
    );
    assert_eq!(run(&shim, &["--client", "cursor"]).code, 1);
}

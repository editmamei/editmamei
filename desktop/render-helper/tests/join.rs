//! The `join` op: parts recorded from the fixture page are joined without re-encoding, read back with Media
//! Foundation (GStreamer on Linux), and the refusals leave nothing behind.

#![cfg(any(windows, target_os = "linux"))]

mod common;

use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const SEEK: &str = "(document.getAnimations().forEach(a => { a.pause(); a.currentTime = __T__ * 1000; }), new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))))";

fn temp_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("editmamei-join-it-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Records `from..to` at `fps` into `out` from a page `w` x 96 wide.
fn part(dir: &Path, out: &str, w: u32, fps: u32, from: f64, to: f64) {
    let mut h = Helper::spawn_in(Some(dir));
    let opened = h.open(&fixture("record.html"), w, 96, 1.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "{opened}");
    let id = h.send(json!({"op": "record", "out": out, "format": "mp4", "fps": fps, "from": from, "to": to, "seek": SEEK, "timeoutMs": 120000}));
    let r = h.answer(id, Duration::from_secs(120));
    assert_eq!(r["ok"], json!(true), "{r}");
}

fn join(h: &mut Helper, parts: Value, out: &str) -> Value {
    let id = h.send(json!({"op": "join", "parts": parts, "out": out, "timeoutMs": 60000}));
    h.answer(id, Duration::from_secs(90))
}

fn listing(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

#[test]
fn joins_parts_into_one_continuous_video_without_a_page() {
    let _g = serial();
    let dir = temp_dir("ok");
    // The box slides for 1 s: three parts of half a second each, the last one after the slide ended.
    part(&dir, "p1.mp4", 160, 10, 0.0, 0.5);
    part(&dir, "p2.mp4", 160, 10, 0.5, 1.0);
    part(&dir, "p3.mp4", 160, 10, 1.0, 1.5);
    let parts_before: Vec<Vec<u8>> = ["p1.mp4", "p2.mp4", "p3.mp4"]
        .iter()
        .map(|n| std::fs::read(dir.join(n)).unwrap())
        .collect();

    // A helper started only to join: no page is open.
    let mut h = Helper::spawn_in(Some(&dir));
    let r = join(&mut h, json!(["p1.mp4", "p2.mp4", "p3.mp4"]), "all.mp4");
    assert_eq!(r["ok"], json!(true), "{r}");
    assert_eq!(r["result"]["frames"], json!(15));
    let path = dir.join("all.mp4");
    assert_eq!(
        r["result"]["bytes"].as_u64(),
        Some(std::fs::metadata(&path).unwrap().len())
    );

    let v = mf::read(&path);
    assert_eq!(v.frames, 15, "summed frame count");
    assert_eq!((v.width, v.height), (160, 96));
    for (i, t) in v.times.iter().enumerate() {
        assert_eq!(*t, i as i64 * 1_000_000, "frame {i} is on its exact time");
    }
    // Plays from the start to the end: the box has not started on the first frame and has arrived on the last.
    let near = |a: [u8; 3], b: [u8; 3]| a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= 40);
    assert!(near(v.rgb(&v.first, 150, 68), [224, 224, 224]));
    let end = v.rgb(&v.last, 150, 68);
    assert!(end[2] > 150 && end[0] < 90, "box at the end {end:?}");
    // Parts are left in place, untouched.
    for (n, before) in ["p1.mp4", "p2.mp4", "p3.mp4"].iter().zip(&parts_before) {
        assert_eq!(&std::fs::read(dir.join(n)).unwrap(), before, "{n}");
    }

    // One part alone joins too.
    let r = join(&mut h, json!(["p2.mp4"]), "one.mp4");
    assert_eq!(r["ok"], json!(true), "{r}");
    assert_eq!(r["result"]["frames"], json!(5));
    assert_eq!(mf::read(&dir.join("one.mp4")).frames, 5);
}

#[test]
fn refuses_what_cannot_be_joined_and_leaves_nothing_behind() {
    let _g = serial();
    let dir = temp_dir("refuse");
    part(&dir, "a.mp4", 160, 10, 0.0, 0.5);
    part(&dir, "wide.mp4", 192, 10, 0.0, 0.5);
    part(&dir, "fast.mp4", 160, 20, 0.0, 0.5);
    std::fs::write(dir.join("taken.mp4"), b"keep me").unwrap();
    std::fs::write(dir.join("junk.mp4"), b"not a video at all").unwrap();
    let before = listing(&dir);
    let mut h = Helper::spawn_in(Some(&dir));

    let r = join(&mut h, json!(["a.mp4", "wide.mp4"]), "x.mp4");
    assert_eq!(r["ok"], json!(false), "{r}");
    assert!(r["error"].as_str().unwrap().contains("size"), "{r}");
    let r = join(&mut h, json!(["a.mp4", "fast.mp4"]), "x.mp4");
    assert_eq!(r["ok"], json!(false), "{r}");
    assert!(r["error"].as_str().unwrap().contains("frame rate"), "{r}");
    let r = join(&mut h, json!(["a.mp4", "junk.mp4"]), "x.mp4");
    assert_eq!(r["ok"], json!(false), "{r}");
    let r = join(&mut h, json!(["a.mp4", "missing.mp4"]), "x.mp4");
    assert_eq!(r["ok"], json!(false), "{r}");
    // Something is already at the output: refused, untouched.
    let r = join(&mut h, json!(["a.mp4"]), "taken.mp4");
    assert_eq!(r["ok"], json!(false), "{r}");
    assert_eq!(std::fs::read(dir.join("taken.mp4")).unwrap(), b"keep me");
    // Bad names, and the same rules as `record`.
    for (parts, out) in [
        (json!(["../a.mp4"]), "x.mp4"),
        (json!(["sub/a.mp4"]), "x.mp4"),
        (json!(["C:\\a.mp4"]), "x.mp4"),
        (json!(["NUL.mp4"]), "x.mp4"),
        (json!(["a.mp4"]), "../x.mp4"),
        (json!(["a.mp4"]), "x.gif"),
        (json!(["a.mp4"]), "CON.mp4"),
        (json!(["a.mp4"]), "a.mp4"),
        (json!([]), "x.mp4"),
        (
            json!([
                "a.mp4", "a.mp4", "a.mp4", "a.mp4", "a.mp4", "a.mp4", "a.mp4", "a.mp4", "a.mp4"
            ]),
            "x.mp4",
        ),
    ] {
        let r = join(&mut h, parts.clone(), out);
        assert_eq!(
            r["ok"],
            json!(false),
            "{parts} -> {out} must be refused: {r}"
        );
    }
    drop(h);
    assert_eq!(listing(&dir), before, "no other file was left");
}

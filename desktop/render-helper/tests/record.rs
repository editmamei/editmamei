//! The `record` op: a CSS-animated page is recorded as MP4 and as GIF and read back, and the file rules are checked: plain
//! names only, created new, nothing left behind on failure or timeout. On Windows the MP4's pixels are read through a
//! Media Foundation source reader, on Linux through GStreamer; on macOS its structure is read (codec, size, frames, timing) and, when
//! EDITMAMEI_RENDER_VIDEO_DIR is set, a copy is kept to look at.

#![cfg(any(windows, target_os = "macos", target_os = "linux"))]

mod common;

use common::*;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;

const SEEK: &str = "(document.getAnimations().forEach(a => { a.pause(); a.currentTime = __T__ * 1000; }), new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))))";

fn temp_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("editmamei-record-it-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn open_page(h: &mut Helper, w: u32, hh: u32) {
    let opened = h.open(&fixture("record.html"), w, hh, 1.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "open failed: {opened}");
}

fn record(h: &mut Helper, out: &str, format: &str, fps: u32, to: f64) -> Value {
    let id = h.send(json!({"op": "record", "out": out, "format": format, "fps": fps, "from": 0, "to": to, "seek": SEEK, "timeoutMs": 120000}));
    h.answer(id, Duration::from_secs(120))
}

fn near(a: [u8; 3], b: [u8; 3], tolerance: u8) -> bool {
    a.iter().zip(b).all(|(x, y)| x.abs_diff(y) <= tolerance)
}

#[cfg(any(windows, target_os = "linux"))]
#[test]
fn records_an_mp4_the_right_way_up() {
    let _g = serial();
    let dir = temp_dir("mp4");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    let r = record(&mut h, "clip.mp4", "mp4", 10, 1.0);
    assert_eq!(r["ok"], json!(true), "record failed: {r}");
    let res = &r["result"];
    assert_eq!(res["frames"], json!(10));
    assert_eq!(
        (res["width"].as_u64(), res["height"].as_u64()),
        (Some(160), Some(96))
    );
    assert_eq!(res["fps"], json!(10));
    assert_eq!(res["format"], json!("mp4"));
    let path = dir.join("clip.mp4");
    assert_eq!(
        res["bytes"].as_u64(),
        Some(std::fs::metadata(&path).unwrap().len())
    );
    assert!(res["captureMs"].is_u64() && res["encodeMs"].is_u64());

    let v = mf::read(&path);
    assert_eq!(v.frames, 10, "frame count");
    assert_eq!((v.width, v.height), (160, 96), "size");
    for (i, t) in v.times.iter().enumerate() {
        assert_eq!(*t, i as i64 * 1_000_000, "frame {i} is on its exact time");
    }
    // Orientation and color: the red marker is at the top left, the gray page below it.
    let marker = v.rgb(&v.first, 8, 8);
    assert!(
        near(marker, [255, 0, 0], 60),
        "top-left is red, got {marker:?}"
    );
    let below = v.rgb(&v.first, 8, 88);
    assert!(
        near(below, [224, 224, 224], 30),
        "bottom-left is the page gray, got {below:?}"
    );
    // The box moves: gray where it starts, blue near its end.
    let start_spot = v.rgb(&v.first, 130, 68);
    let end_spot = v.rgb(&v.last, 130, 68);
    assert!(
        near(start_spot, [224, 224, 224], 30),
        "box not there yet {start_spot:?}"
    );
    assert!(
        end_spot[2] > 150 && end_spot[0] < 90,
        "box has arrived {end_spot:?}"
    );

    assert_eq!(h.call(json!({"op": "close"}))["ok"], json!(true));
}

#[test]
fn records_a_gif() {
    let _g = serial();
    let dir = temp_dir("gif");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    let r = record(&mut h, "clip.gif", "gif", 10, 1.0);
    assert_eq!(r["ok"], json!(true), "record failed: {r}");
    assert_eq!(r["result"]["frames"], json!(10));
    assert_eq!(r["result"]["format"], json!("gif"));
    let path = dir.join("clip.gif");
    let bytes = std::fs::read(&path).unwrap();
    assert_eq!(r["result"]["bytes"].as_u64(), Some(bytes.len() as u64));

    let mut opts = gif::DecodeOptions::new();
    opts.set_color_output(gif::ColorOutput::RGBA);
    let mut dec = opts.read_info(&bytes[..]).unwrap();
    assert_eq!((dec.width(), dec.height()), (160, 96));
    let mut frames = Vec::new();
    while let Some(f) = dec.read_next_frame().unwrap() {
        assert_eq!(f.delay, 10, "10 fps is 10 centiseconds a frame");
        frames.push(f.buffer.to_vec());
    }
    assert_eq!(frames.len(), 10);
    let px = |f: usize, x: usize, y: usize| {
        let i = (y * 160 + x) * 4;
        [frames[f][i], frames[f][i + 1], frames[f][i + 2]]
    };
    assert!(
        near(px(0, 8, 8), [255, 0, 0], 30),
        "marker {:?}",
        px(0, 8, 8)
    );
    assert!(near(px(0, 8, 88), [224, 224, 224], 30));
    assert!(near(px(0, 130, 68), [224, 224, 224], 30));
    assert!(
        near(px(9, 130, 68), [0, 0, 255], 40),
        "box at the end {:?}",
        px(9, 130, 68)
    );
    assert!(
        bytes.windows(11).any(|w| w == b"NETSCAPE2.0"),
        "loops forever"
    );
}

#[test]
fn refuses_bad_names_and_existing_files_and_leaves_nothing_behind() {
    let _g = serial();
    let dir = temp_dir("rules");
    std::fs::write(dir.join("taken.mp4"), b"keep me").unwrap();
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    for (out, format) in [
        ("../escape.mp4", "mp4"),
        ("sub/clip.mp4", "mp4"),
        ("C:\\x.mp4", "mp4"),
        ("NUL.mp4", "mp4"),
        ("clip.gif", "mp4"),
        ("clip.mp4", "gif"),
        ("", "mp4"),
    ] {
        let r = record(&mut h, out, format, 10, 0.5);
        assert_eq!(
            r["ok"],
            json!(false),
            "{out:?} as {format} must be refused: {r}"
        );
    }
    // Something is already there: refused, and left exactly as it was.
    let r = record(&mut h, "taken.mp4", "mp4", 10, 0.5);
    assert_eq!(r["ok"], json!(false), "{r}");
    assert_eq!(std::fs::read(dir.join("taken.mp4")).unwrap(), b"keep me");
    // Other limits.
    let id = h.send(json!({"op": "record", "out": "a.gif", "format": "gif", "fps": 61, "from": 0, "to": 1, "seek": SEEK}));
    assert_eq!(h.answer(id, Duration::from_secs(10))["ok"], json!(false));
    let id = h.send(json!({"op": "record", "out": "a.gif", "format": "gif", "fps": 60, "from": 0, "to": 91, "seek": SEEK}));
    assert_eq!(
        h.answer(id, Duration::from_secs(10))["ok"],
        json!(false),
        "over 5400 frames"
    );
    // A bad seek expression fails the recording and deletes the partial file.
    let id = h.send(json!({"op": "record", "out": "bad.gif", "format": "gif", "fps": 10, "from": 0, "to": 1, "seek": "(() => { throw new Error('no') })()"}));
    assert_eq!(h.answer(id, Duration::from_secs(30))["ok"], json!(false));
    drop(h);

    // An odd size cannot be an MP4: refused after the first frame, with no file left.
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 161, 97);
    let r = record(&mut h, "odd.mp4", "mp4", 10, 0.5);
    assert_eq!(r["ok"], json!(false), "{r}");
    assert!(r["error"].as_str().unwrap().contains("even"), "{r}");
    drop(h);

    let mut left: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    left.sort();
    assert_eq!(
        left,
        vec!["taken.mp4".to_string()],
        "no other file was left"
    );
}

/// Waits until `path` exists (the output file is created with the first captured frame).
fn wait_for_file(path: &std::path::Path, wait: Duration) -> bool {
    let until = std::time::Instant::now() + wait;
    while std::time::Instant::now() < until {
        if path.exists() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    false
}

#[test]
fn a_timeout_mid_recording_deletes_the_partial_file_and_exits() {
    let _g = serial();
    let dir = temp_dir("timeout");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    // A few frames are recorded (the file exists, the encoder holds it), then the seek never settles.
    let seek = format!("(__T__ < 0.3 ? {SEEK} : new Promise(() => {{}}))");
    let id = h.send(json!({"op": "record", "out": "slow.mp4", "format": "mp4", "fps": 10, "from": 0, "to": 2, "seek": seek, "timeoutMs": 3000}));
    assert!(
        wait_for_file(&dir.join("slow.mp4"), Duration::from_secs(20)),
        "the recording started writing"
    );
    let r = h.answer(id, Duration::from_secs(30));
    assert_eq!(r["ok"], json!(false));
    assert!(r["error"].as_str().unwrap().contains("timeout"), "{r}");
    assert_eq!(h.wait_exit(Duration::from_secs(30)).code(), Some(3));
    // Nothing at all is left: not the output, nor a working file beside it.
    assert_eq!(
        listing(&dir),
        Vec::<String>::new(),
        "the partial files are gone"
    );
}

#[test]
fn a_seek_that_fails_mid_recording_deletes_the_partial_file() {
    for format in ["gif", "mp4"] {
        let _g = serial();
        let dir = temp_dir(&format!("midfail-{format}"));
        let mut h = Helper::spawn_in(Some(&dir));
        open_page(&mut h, 160, 96);
        // Frames before 0.3 s are recorded; the next seek fails a little later, so the file is there to be seen first.
        let seek = format!(
            "(__T__ < 0.3 ? {SEEK} : new Promise((_, no) => setTimeout(() => no(new Error('no')), 1500)))"
        );
        let half = format!("half.{format}");
        let id = h.send(json!({"op": "record", "out": half, "format": format, "fps": 10, "from": 0, "to": 1, "seek": seek, "timeoutMs": 30000}));
        assert!(
            wait_for_file(&dir.join(&half), Duration::from_secs(20)),
            "the {format} recording started writing"
        );
        let r = h.answer(id, Duration::from_secs(30));
        assert_eq!(r["ok"], json!(false), "{r}");
        // Nothing at all is left: not the output, nor a working file beside it.
        assert_eq!(
            listing(&dir),
            Vec::<String>::new(),
            "the partial {format} files are gone"
        );
        // The helper is still usable, and a new recording works.
        let whole = format!("whole.{format}");
        let r = record(&mut h, &whole, format, 10, 0.3);
        assert_eq!(r["ok"], json!(true), "{r}");
        assert_eq!(listing(&dir), vec![whole]);
    }
}

#[test]
fn refuses_a_second_recording_while_one_runs() {
    let _g = serial();
    let dir = temp_dir("overlap");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    let first = h.send(json!({"op": "record", "out": "one.gif", "format": "gif", "fps": 10, "from": 0, "to": 2, "seek": SEEK, "timeoutMs": 60000}));
    let second = h.send(json!({"op": "record", "out": "two.gif", "format": "gif", "fps": 10, "from": 0, "to": 1, "seek": SEEK, "timeoutMs": 60000}));
    let r2 = h.answer(second, Duration::from_secs(30));
    assert_eq!(r2["ok"], json!(false), "{r2}");
    assert!(
        r2["error"].as_str().unwrap().contains("already running"),
        "{r2}"
    );
    let r1 = h.answer(first, Duration::from_secs(60));
    assert_eq!(r1["ok"], json!(true), "{r1}");
    assert!(!dir.join("two.gif").exists());
}

fn record_with(
    h: &mut Helper,
    out: &str,
    format: &str,
    fps: u32,
    from: f64,
    to: f64,
    extra: Value,
) -> Value {
    let mut req = json!({"op": "record", "out": out, "format": format, "fps": fps, "from": from, "to": to, "seek": SEEK, "timeoutMs": 120000});
    for (k, v) in extra.as_object().unwrap() {
        req[k] = v.clone();
    }
    let id = h.send(req);
    h.answer(id, Duration::from_secs(120))
}

#[cfg(any(windows, target_os = "linux"))]
#[test]
fn downscale_matches_a_box_averaged_reference() {
    let _g = serial();
    let dir = temp_dir("downscale");
    let mut h = Helper::spawn_in(Some(&dir));
    // The page is opened at scale 2: the capture is 320x192 and the video 160x96.
    let opened = h.open(&fixture("record.html"), 160, 96, 2.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "{opened}");
    // A sub-pixel shift puts the box edge inside a device pixel, so the average has intermediate values.
    let shifted = h.evaluate("(document.getElementById('box').style.cssText = 'animation:none;left:0;transform:translateX(7.25px)', 1)");
    assert_eq!(shifted["ok"], json!(true), "{shifted}");
    let seeked = h.evaluate(&SEEK.replace("__T__", "0.055556"));
    assert_eq!(seeked["ok"], json!(true), "{seeked}");
    let shot = h.capture();
    assert_eq!((shot.width, shot.height), (320, 192));
    let r = record_with(
        &mut h,
        "half.mp4",
        "mp4",
        20,
        0.05,
        0.1,
        json!({"downscale": 2}),
    );
    assert_eq!(r["ok"], json!(true), "{r}");
    let res = &r["result"];
    assert_eq!(res["frames"], json!(1));
    assert_eq!(
        (res["width"].as_u64(), res["height"].as_u64()),
        (Some(160), Some(96))
    );
    eprintln!("downscale 2 at scale 2: totalMs {}", res["totalMs"]);

    let v = mf::read(&dir.join("half.mp4"));
    assert_eq!((v.width, v.height), (160, 96));
    let (mut err_sum, mut big, mut intermediate) = (0u64, 0u32, 0u32);
    for y in 0..96u32 {
        for x in 0..160u32 {
            let mut sum = [0u32; 3];
            for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                let p = shot.at(x * 2 + dx, y * 2 + dy);
                for c in 0..3 {
                    sum[c] += p[c] as u32;
                }
            }
            let want = [(sum[0] + 2) / 4, (sum[1] + 2) / 4, (sum[2] + 2) / 4];
            let got = v.rgb(&v.first, x as usize, y as usize);
            let e: u32 = (0..3).map(|c| want[c].abs_diff(got[c] as u32)).sum();
            err_sum += e as u64;
            if e > 90 {
                big += 1;
            }
            if y == 68 && want[0] > 40 && want[0] < 200 {
                intermediate += 1;
                // Chroma is subsampled in the MP4, so only the red channel is held tight.
                assert!(
                    want[0].abs_diff(got[0] as u32) < 30,
                    "edge pixel {x}: want {want:?}, got {got:?}"
                );
            }
        }
    }
    let mean = err_sum as f64 / (160.0 * 96.0 * 3.0);
    assert!(mean < 4.0, "mean error per channel {mean}");
    assert!(
        big < 160 * 96 / 50,
        "{big} pixels are far from the reference"
    );
    assert!(
        intermediate >= 1,
        "the reference has an averaged edge pixel in the row"
    );

    // GIF: same reduction.
    let r = record_with(
        &mut h,
        "half.gif",
        "gif",
        20,
        0.05,
        0.1,
        json!({"downscale": 2}),
    );
    assert_eq!(r["ok"], json!(true), "{r}");
    let bytes = std::fs::read(dir.join("half.gif")).unwrap();
    let dec = gif::DecodeOptions::new().read_info(&bytes[..]).unwrap();
    assert_eq!((dec.width(), dec.height()), (160, 96));
}

#[test]
fn downscale_must_leave_an_even_mp4_size_and_divide_the_capture() {
    let _g = serial();
    let dir = temp_dir("downscale-size");
    let mut h = Helper::spawn_in(Some(&dir));
    // 162x98 captured, 81x49 after the reduction: odd, so an MP4 is refused.
    open_page(&mut h, 162, 98);
    let r = record_with(
        &mut h,
        "odd.mp4",
        "mp4",
        10,
        0.0,
        0.5,
        json!({"downscale": 2}),
    );
    assert_eq!(r["ok"], json!(false), "{r}");
    assert!(r["error"].as_str().unwrap().contains("even"), "{r}");
    drop(h);
    // 161x97 does not divide by 2 at all.
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 161, 97);
    let r = record_with(
        &mut h,
        "no.gif",
        "gif",
        10,
        0.0,
        0.5,
        json!({"downscale": 2}),
    );
    assert_eq!(r["ok"], json!(false), "{r}");
    assert!(r["error"].as_str().unwrap().contains("divide"), "{r}");
    for bad in [
        json!({"downscale": 3}),
        json!({"subframes": 9}),
        json!({"subframes": 0}),
    ] {
        let r = record_with(&mut h, "x.gif", "gif", 10, 0.0, 0.5, bad);
        assert_eq!(r["ok"], json!(false), "{r}");
    }
    drop(h);
    assert_eq!(
        std::fs::read_dir(&dir).unwrap().count(),
        0,
        "nothing left behind"
    );
}

/// Pixels in row `y` of `nv12` whose red is between the page gray and the box blue.
#[cfg(any(windows, target_os = "linux"))]
fn blended_pixels(v: &mf::Video, nv12: &[u8], y: usize) -> usize {
    (0..v.width as usize)
        .filter(|x| {
            let p = v.rgb(nv12, *x, y);
            p[0] > 70 && p[0] < 180
        })
        .count()
}

#[cfg(any(windows, target_os = "linux"))]
#[test]
fn subframes_blend_a_moving_box() {
    let _g = serial();
    let dir = temp_dir("subframes");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    // One frame at 10 fps (t = 0.3 s): the box moves 13.6 px in a frame, so four captures spread its edges.
    let r = record_with(&mut h, "plain.mp4", "mp4", 10, 0.3, 0.4, json!({}));
    assert_eq!(r["ok"], json!(true), "{r}");
    let plain_ms = r["result"]["totalMs"].clone();
    let r = record_with(
        &mut h,
        "blend.mp4",
        "mp4",
        10,
        0.3,
        0.4,
        json!({"subframes": 4}),
    );
    assert_eq!(r["ok"], json!(true), "{r}");
    assert_eq!(
        r["result"]["frames"],
        json!(1),
        "one output frame per frame, not per capture"
    );
    eprintln!(
        "subframes 1: totalMs {plain_ms}, subframes 4: totalMs {}",
        r["result"]["totalMs"]
    );
    let plain = mf::read(&dir.join("plain.mp4"));
    let blend = mf::read(&dir.join("blend.mp4"));
    let (a, b) = (
        blended_pixels(&plain, &plain.first, 68),
        blended_pixels(&blend, &blend.first, 68),
    );
    assert!(
        a <= 3,
        "a single capture has a hard edge, {a} intermediate pixels"
    );
    assert!(
        b >= 8,
        "four captures blur the edges, {b} intermediate pixels"
    );
    // The timeline is unchanged: a 0.3 s range at 10 fps with subframes is still 3 frames at the output rate.
    let r = record_with(
        &mut h,
        "three.mp4",
        "mp4",
        10,
        0.0,
        0.3,
        json!({"subframes": 2}),
    );
    assert_eq!(r["ok"], json!(true), "{r}");
    let v = mf::read(&dir.join("three.mp4"));
    assert_eq!(v.frames, 3);
    for (i, t) in v.times.iter().enumerate() {
        assert_eq!(*t, i as i64 * 1_000_000);
    }
}

/// The files in `dir`, sorted.
fn listing(dir: &std::path::Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

/// Keeps a copy of a recording in the folder the run names (CI uploads it with the report).
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn keep(path: &std::path::Path, name: &str) {
    if let Ok(dir) = std::env::var("EDITMAMEI_RENDER_VIDEO_DIR") {
        let dir = PathBuf::from(dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::copy(path, dir.join(format!("{}-{name}", std::env::consts::ARCH))).unwrap();
    }
}

#[cfg(target_os = "macos")]
#[test]
fn records_an_mp4_on_the_mac() {
    let _g = serial();
    let dir = temp_dir("mac-mp4");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    let r = record(&mut h, "clip.mp4", "mp4", 10, 1.0);
    assert_eq!(r["ok"], json!(true), "record failed: {r}");
    let res = &r["result"];
    assert_eq!(res["frames"], json!(10));
    assert_eq!(
        (res["width"].as_u64(), res["height"].as_u64()),
        (Some(160), Some(96))
    );
    let path = dir.join("clip.mp4");
    assert_eq!(
        res["bytes"].as_u64(),
        Some(std::fs::metadata(&path).unwrap().len())
    );
    eprintln!("mac 160x96, 10 frames: {res}");

    let v = common::mp4::read(&path);
    assert_eq!(v.codec, "avc1", "H.264");
    assert_eq!((v.width, v.height), (160, 96), "size");
    assert_eq!(v.frames, 10, "frame count");
    assert!(v.timescale > 0);
    assert!(
        v.steps
            .iter()
            .all(|(_, d)| *d as u64 * 10 == v.timescale as u64),
        "every frame lasts a tenth of a second: {:?} at {}",
        v.steps,
        v.timescale
    );
    let secs = v.duration as f64 / v.timescale as f64;
    assert!((secs - 1.0).abs() < 0.02, "one second long, got {secs}");
    assert!(
        v.moov_first,
        "the index comes first, so the file plays while it downloads"
    );
    assert_eq!(
        listing(&dir),
        vec!["clip.mp4".to_string()],
        "no working file left"
    );
    keep(&path, "mac-160x96.mp4");
    assert_eq!(h.call(json!({"op": "close"}))["ok"], json!(true));

    // A full-size vertical frame, to see the speed on this Mac.
    let dir = temp_dir("mac-mp4-tall");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 1080, 1920);
    let r = record(&mut h, "tall.mp4", "mp4", 30, 1.0);
    assert_eq!(r["ok"], json!(true), "record failed: {r}");
    eprintln!("mac 1080x1920, 30 frames: {}", r["result"]);
    let v = common::mp4::read(&dir.join("tall.mp4"));
    assert_eq!(
        (v.codec.as_str(), v.width, v.height, v.frames),
        ("avc1", 1080, 1920, 30)
    );
    keep(&dir.join("tall.mp4"), "mac-1080x1920.mp4");
}

/// The MP4's structure on Linux, as on the Mac: H.264, size, frames, exact timing, the index first, and no working file.
#[cfg(target_os = "linux")]
#[test]
fn records_an_mp4_on_linux() {
    let _g = serial();
    let dir = temp_dir("linux-mp4");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    let r = record(&mut h, "clip.mp4", "mp4", 10, 1.0);
    assert_eq!(r["ok"], json!(true), "record failed: {r}");
    eprintln!("linux 160x96, 10 frames: {}", r["result"]);
    let path = dir.join("clip.mp4");
    let v = common::mp4::read(&path);
    assert_eq!(v.codec, "avc1", "H.264");
    assert_eq!((v.width, v.height, v.frames), (160, 96, 10));
    assert!(
        v.steps
            .iter()
            .all(|(_, d)| *d as u64 * 10 == v.timescale as u64),
        "every frame lasts a tenth of a second: {:?} at {}",
        v.steps,
        v.timescale
    );
    assert!(
        v.moov_first,
        "the index comes first, so the file plays while it downloads"
    );
    assert_eq!(
        listing(&dir),
        vec!["clip.mp4".to_string()],
        "no working file left"
    );
    keep(&path, "linux-160x96.mp4");
    assert_eq!(h.call(json!({"op": "close"}))["ok"], json!(true));

    let dir = temp_dir("linux-mp4-tall");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 1080, 1920);
    let r = record(&mut h, "tall.mp4", "mp4", 30, 1.0);
    assert_eq!(r["ok"], json!(true), "record failed: {r}");
    eprintln!("linux 1080x1920, 30 frames: {}", r["result"]);
    let v = common::mp4::read(&dir.join("tall.mp4"));
    assert_eq!(
        (v.codec.as_str(), v.width, v.height, v.frames),
        ("avc1", 1080, 1920, 30)
    );
    keep(&dir.join("tall.mp4"), "linux-1080x1920.mp4");
}

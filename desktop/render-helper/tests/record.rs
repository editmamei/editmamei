//! The `record` op: a CSS-animated page is recorded as MP4 and as GIF and read back (Windows: the MP4 through a Media
//! Foundation source reader), and the file rules are checked: plain names only, created new, nothing left behind on
//! failure or timeout.

#![cfg(windows)]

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

/// Frames, size and the first and last frame's RGB at a few points, read with Media Foundation.
mod mf {
    use windows::core::HSTRING;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

    pub struct Video {
        pub frames: u32,
        pub width: u32,
        pub height: u32,
        /// NV12 of the first and the last frame.
        pub first: Vec<u8>,
        pub last: Vec<u8>,
        /// Sample times of every frame, in 100 ns units.
        pub times: Vec<i64>,
    }

    impl Video {
        /// RGB at (x, y) of an NV12 frame (BT.709, limited range).
        pub fn rgb(&self, nv12: &[u8], x: usize, y: usize) -> [u8; 3] {
            let (w, h) = (self.width as usize, self.height as usize);
            let luma = nv12[y * w + x] as f64 - 16.0;
            let o = w * h + (y / 2) * w + (x / 2) * 2;
            let (u, v) = (nv12[o] as f64 - 128.0, nv12[o + 1] as f64 - 128.0);
            let c = |f: f64| f.round().clamp(0.0, 255.0) as u8;
            [
                c(1.164 * luma + 1.793 * v),
                c(1.164 * luma - 0.213 * u - 0.533 * v),
                c(1.164 * luma + 2.112 * u),
            ]
        }
    }

    pub fn read(path: &std::path::Path) -> Video {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            MFStartup(MF_VERSION, MFSTARTUP_FULL).unwrap();
            let reader = MFCreateSourceReaderFromURL(&HSTRING::from(path.as_os_str()), None)
                .expect("the MP4 opens");
            let stream = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
            let want = MFCreateMediaType().unwrap();
            want.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).unwrap();
            want.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12).unwrap();
            reader
                .SetCurrentMediaType(stream, None, &want)
                .expect("decodes to NV12");
            let got = reader.GetCurrentMediaType(stream).unwrap();
            let size = got.GetUINT64(&MF_MT_FRAME_SIZE).unwrap();
            let (width, height) = ((size >> 32) as u32, size as u32);
            let mut frames = 0;
            let mut times = Vec::new();
            let (mut first, mut last) = (Vec::new(), Vec::new());
            loop {
                let mut flags = 0u32;
                let mut ts = 0i64;
                let mut sample: Option<IMFSample> = None;
                reader
                    .ReadSample(
                        stream,
                        0,
                        None,
                        Some(&mut flags),
                        Some(&mut ts),
                        Some(&mut sample),
                    )
                    .unwrap();
                if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                    break;
                }
                let Some(sample) = sample else { continue };
                let buffer = sample.ConvertToContiguousBuffer().unwrap();
                let mut data = std::ptr::null_mut();
                let mut len = 0u32;
                buffer.Lock(&mut data, None, Some(&mut len)).unwrap();
                let bytes = std::slice::from_raw_parts(data, len as usize).to_vec();
                buffer.Unlock().unwrap();
                frames += 1;
                times.push(ts);
                if frames == 1 {
                    first = bytes.clone();
                }
                last = bytes;
            }
            let _ = MFShutdown();
            Video {
                frames,
                width,
                height,
                first,
                last,
                times,
            }
        }
    }
}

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
    let id = h.send(json!({"op": "record", "out": "a.gif", "format": "gif", "fps": 60, "from": 0, "to": 61, "seek": SEEK}));
    assert_eq!(
        h.answer(id, Duration::from_secs(10))["ok"],
        json!(false),
        "over 3600 frames"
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
    assert!(!dir.join("slow.mp4").exists(), "the partial file is gone");
}

#[test]
fn a_seek_that_fails_mid_recording_deletes_the_partial_file() {
    let _g = serial();
    let dir = temp_dir("midfail");
    let mut h = Helper::spawn_in(Some(&dir));
    open_page(&mut h, 160, 96);
    // Frames before 0.3 s are recorded; the next seek fails a little later, so the file is there to be seen first.
    let seek = format!(
        "(__T__ < 0.3 ? {SEEK} : new Promise((_, no) => setTimeout(() => no(new Error('no')), 1500)))"
    );
    let id = h.send(json!({"op": "record", "out": "half.gif", "format": "gif", "fps": 10, "from": 0, "to": 1, "seek": seek, "timeoutMs": 30000}));
    assert!(
        wait_for_file(&dir.join("half.gif"), Duration::from_secs(20)),
        "the recording started writing"
    );
    let r = h.answer(id, Duration::from_secs(30));
    assert_eq!(r["ok"], json!(false), "{r}");
    assert!(!dir.join("half.gif").exists(), "the partial file is gone");
    // The helper is still usable, and a new recording works.
    let r = record(&mut h, "whole.gif", "gif", 10, 0.3);
    assert_eq!(r["ok"], json!(true), "{r}");
    assert!(dir.join("whole.gif").exists());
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

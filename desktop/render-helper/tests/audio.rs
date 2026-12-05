//! Sound: `decode` reads MP3, WAV and AAC with the system's decoders, and `join` adds a WAV as an AAC sound track that is cut
//! where the video ends. Checked by round trip with the helper's own ops (a 440 Hz tone in, the same tone out), so the same
//! test runs on Windows, macOS and Linux. The file rules are `record`'s: plain names only, created new, nothing left on failure.

#![cfg(any(windows, target_os = "macos", target_os = "linux"))]

mod common;

use common::*;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;

const SEEK: &str = "(document.getAnimations().forEach(a => { a.pause(); a.currentTime = __T__ * 1000; }), new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))))";

fn temp_dir(tag: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("editmamei-audio-it-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
}

fn listing(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

/// A WAV of `seconds` of a sine at `hz`: `bits` 16 or 24, interleaved.
fn tone_wav(path: &Path, hz: f64, seconds: f64, rate: u32, channels: u16, bits: u16) {
    let frames = (seconds * rate as f64).round() as u32;
    let block = channels as u32 * bits as u32 / 8;
    let mut b = Vec::new();
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + frames * block).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&channels.to_le_bytes());
    b.extend_from_slice(&rate.to_le_bytes());
    b.extend_from_slice(&(rate * block).to_le_bytes());
    b.extend_from_slice(&(block as u16).to_le_bytes());
    b.extend_from_slice(&bits.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&(frames * block).to_le_bytes());
    for i in 0..frames {
        let v = (2.0 * std::f64::consts::PI * hz * i as f64 / rate as f64).sin() * 0.5;
        for _ in 0..channels {
            if bits == 16 {
                b.extend_from_slice(&((v * 32767.0) as i16).to_le_bytes());
            } else {
                b.extend_from_slice(&((v * 8_388_607.0) as i32).to_le_bytes()[..3]);
            }
        }
    }
    std::fs::write(path, b).unwrap();
}

/// What `decode` wrote: (rate, channels, the first channel's samples).
fn read_wav(path: &Path) -> (u32, u16, Vec<i16>) {
    let b = std::fs::read(path).unwrap();
    assert_eq!(&b[0..4], b"RIFF");
    assert_eq!(&b[8..16], b"WAVEfmt ");
    assert_eq!(u16::from_le_bytes([b[20], b[21]]), 1, "PCM");
    assert_eq!(u16::from_le_bytes([b[34], b[35]]), 16, "16-bit");
    assert_eq!(&b[36..40], b"data");
    let channels = u16::from_le_bytes([b[22], b[23]]);
    let rate = u32::from_le_bytes(b[24..28].try_into().unwrap());
    let data = u32::from_le_bytes(b[40..44].try_into().unwrap()) as usize;
    assert_eq!(b.len(), 44 + data, "the header holds the data's size");
    let first = b[44..]
        .chunks_exact(channels as usize * 2)
        .map(|f| i16::from_le_bytes([f[0], f[1]]))
        .collect();
    (rate, channels, first)
}

/// The tone's frequency from its zero crossings, away from the ends (encoder delay and fades).
fn frequency(samples: &[i16], rate: u32) -> f64 {
    let a = samples.len() / 5;
    let b = samples.len() * 4 / 5;
    let s = &samples[a..b];
    let crossings = s.windows(2).filter(|w| (w[0] < 0) != (w[1] < 0)).count();
    crossings as f64 / 2.0 / (s.len() as f64 / rate as f64)
}

fn peak(samples: &[i16]) -> i32 {
    samples.iter().map(|v| (*v as i32).abs()).max().unwrap_or(0)
}

fn decode(h: &mut Helper, input: &str, out: &str, seconds: Option<f64>) -> Value {
    let mut msg = json!({"op": "decode", "in": input, "out": out, "timeoutMs": 60000});
    if let Some(s) = seconds {
        msg["seconds"] = json!(s);
    }
    let id = h.send(msg);
    h.answer(id, Duration::from_secs(90))
}

fn join(h: &mut Helper, parts: Value, out: &str, audio: Value) -> Value {
    let id = h.send(
        json!({"op": "join", "parts": parts, "out": out, "audio": audio, "timeoutMs": 60000}),
    );
    h.answer(id, Duration::from_secs(90))
}

#[test]
fn decodes_mp3_and_wav_with_the_system_decoder() {
    let _g = serial();
    let dir = temp_dir("decode");
    std::fs::copy(fixture_path("tone-440.mp3"), dir.join("tone.mp3")).unwrap();
    tone_wav(&dir.join("deep.wav"), 440.0, 1.0, 48_000, 2, 24);
    let mut h = Helper::spawn_in(Some(&dir));

    let r = decode(&mut h, "tone.mp3", "mp3.wav", None);
    assert_eq!(r["ok"], json!(true), "{r}");
    let (rate, channels, s) = read_wav(&dir.join("mp3.wav"));
    assert_eq!(r["result"]["rate"], json!(rate));
    // Every system hands back the track's format: 44.1 kHz stereo, whatever the file was (this one is 48 kHz mono).
    assert_eq!((rate, channels), (44_100, 2));
    assert!(
        (frequency(&s, rate) - 440.0).abs() < 5.0,
        "{}",
        frequency(&s, rate)
    );
    // The fixture is ffmpeg's sine, at an eighth of full scale.
    assert!(peak(&s) > 3000, "the tone is there: {}", peak(&s));
    assert_eq!(
        r["result"]["bytes"].as_u64(),
        Some(std::fs::metadata(dir.join("mp3.wav")).unwrap().len())
    );

    // A 24-bit WAV comes out 16-bit; `seconds` stops it early.
    let r = decode(&mut h, "deep.wav", "deep16.wav", Some(0.5));
    assert_eq!(r["ok"], json!(true), "{r}");
    let (rate, channels, s) = read_wav(&dir.join("deep16.wav"));
    assert_eq!((rate, channels), (44_100, 2));
    let expected = (0.5 * rate as f64).ceil() as usize;
    assert!(
        s.len().abs_diff(expected) <= 1,
        "{} frames for half a second",
        s.len()
    );
    assert!((frequency(&s, rate) - 440.0).abs() < 5.0);
}

#[test]
fn join_adds_the_sound_track_and_cuts_it_at_the_video_end() {
    let _g = serial();
    let dir = temp_dir("join");
    // One second of video, and a tone three seconds long.
    let mut page = Helper::spawn_in(Some(&dir));
    let opened = page.open(&fixture("record.html"), 160, 96, 1.0, json!({}));
    assert_eq!(opened["ok"], json!(true), "{opened}");
    let id = page.send(json!({"op": "record", "out": "v.mp4", "format": "mp4", "fps": 10, "from": 0, "to": 1, "seek": SEEK, "timeoutMs": 120000}));
    let r = page.answer(id, Duration::from_secs(120));
    assert_eq!(r["ok"], json!(true), "{r}");
    drop(page);
    tone_wav(&dir.join("mix.wav"), 440.0, 3.0, 44_100, 2, 16);

    let mut h = Helper::spawn_in(Some(&dir));
    let r = join(&mut h, json!(["v.mp4"]), "out.mp4", json!("mix.wav"));
    assert_eq!(r["ok"], json!(true), "{r}");
    assert_eq!(r["result"]["frames"], json!(10));
    assert_eq!(r["result"]["audio"], json!(true));
    let out = dir.join("out.mp4");
    assert_eq!(
        r["result"]["bytes"].as_u64(),
        Some(std::fs::metadata(&out).unwrap().len())
    );
    let video = mp4::read(&out);
    assert_eq!((video.codec.as_str(), video.frames), ("avc1", 10));
    let (codec, rate, seconds) = mp4::sound(&out).expect("a sound track");
    assert_eq!((codec.as_str(), rate), ("mp4a", 44_100));
    assert!(
        (seconds - 1.0).abs() < 0.1,
        "the sound is cut at the video's end: {seconds} s"
    );

    // The tone survives the AAC round trip.
    std::fs::copy(&out, dir.join("back.m4a")).unwrap();
    let r = decode(&mut h, "back.m4a", "back.wav", None);
    assert_eq!(r["ok"], json!(true), "{r}");
    let (rate, channels, s) = read_wav(&dir.join("back.wav"));
    assert_eq!((rate, channels), (44_100, 2));
    assert!(
        (frequency(&s, rate) - 440.0).abs() < 5.0,
        "{}",
        frequency(&s, rate)
    );
    assert!(peak(&s) > 10_000, "{}", peak(&s));

    // Without a track, join stays as it was: no sound.
    let r = join(&mut h, json!(["v.mp4"]), "silent.mp4", Value::Null);
    assert_eq!(r["ok"], json!(true), "{r}");
    assert_eq!(r["result"]["audio"], json!(false));
    assert!(mp4::sound(&dir.join("silent.mp4")).is_none());
}

#[test]
fn refuses_bad_sound_and_leaves_nothing_behind() {
    let _g = serial();
    let dir = temp_dir("refuse");
    let mut page = Helper::spawn_in(Some(&dir));
    assert_eq!(
        page.open(&fixture("record.html"), 160, 96, 1.0, json!({}))["ok"],
        json!(true)
    );
    let id = page.send(json!({"op": "record", "out": "v.mp4", "format": "mp4", "fps": 10, "from": 0, "to": 0.5, "seek": SEEK, "timeoutMs": 120000}));
    assert_eq!(page.answer(id, Duration::from_secs(120))["ok"], json!(true));
    drop(page);
    tone_wav(&dir.join("mono.wav"), 440.0, 1.0, 44_100, 1, 16);
    tone_wav(&dir.join("hi.wav"), 440.0, 1.0, 48_000, 2, 16);
    std::fs::write(dir.join("junk.mp3"), b"not a sound at all").unwrap();
    std::fs::write(dir.join("taken.wav"), b"keep me").unwrap();
    // A folder with a sound name, and links to files that would otherwise be accepted.
    std::fs::create_dir(dir.join("folder.wav")).unwrap();
    tone_wav(&dir.join("good.wav"), 440.0, 1.0, 44_100, 2, 16);
    let links = link(&dir.join("good.wav"), &dir.join("link.wav"))
        && link(&dir.join("hi.wav"), &dir.join("link.mp3"));
    if !links {
        eprintln!("links could not be made here (Windows without the symlink privilege): the link cases are skipped");
    }
    let before = listing(&dir);
    let mut h = Helper::spawn_in(Some(&dir));

    // A track must be 16-bit stereo 44.1 kHz.
    for wav in [
        "mono.wav",
        "hi.wav",
        "junk.mp3",
        "missing.wav",
        "../mix.wav",
        "aux.wav",
        "folder.wav",
    ]
    .into_iter()
    .chain(links.then_some("link.wav"))
    {
        let r = join(&mut h, json!(["v.mp4"]), "x.mp4", json!(wav));
        assert_eq!(r["ok"], json!(false), "{wav} must be refused: {r}");
    }
    for (input, out) in [
        ("junk.mp3", "a.wav"),
        ("missing.mp3", "a.wav"),
        ("hi.wav", "taken.wav"),
        ("hi.wav", "hi.wav"),
        ("../hi.wav", "a.wav"),
        ("hi.wav", "../a.wav"),
        ("hi.wav", "a.mp3"),
        ("v.mp4", "a.wav"),
        ("con.wav", "a.wav"),
        ("folder.wav", "a.wav"),
    ]
    .into_iter()
    .chain(links.then_some(("link.mp3", "a.wav")))
    {
        let r = decode(&mut h, input, out, None);
        assert_eq!(
            r["ok"],
            json!(false),
            "{input} -> {out} must be refused: {r}"
        );
    }
    assert_eq!(std::fs::read(dir.join("taken.wav")).unwrap(), b"keep me");
    drop(h);
    assert_eq!(listing(&dir), before, "no other file was left");
}

/// A symbolic link at `at` to `to`; false where this system does not allow one.
fn link(to: &Path, at: &Path) -> bool {
    #[cfg(unix)]
    return std::os::unix::fs::symlink(to, at).is_ok();
    #[cfg(windows)]
    return std::os::windows::fs::symlink_file(to, at).is_ok();
}

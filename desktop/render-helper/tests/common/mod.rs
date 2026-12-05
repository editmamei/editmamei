//! A small client for the helper's JSON-lines protocol, shared by the integration tests.
#![allow(dead_code)]

#[cfg(windows)]
pub mod mf;
// Linux reads MP4s with GStreamer, under the same name, so the MP4 tests are shared.
#[cfg(target_os = "linux")]
#[path = "gst.rs"]
pub mod mf;
pub mod mp4;

use base64::Engine;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Cursor, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub const ORIGIN: &str = "http://compose.local";
pub const CSP: &str = "default-src 'none'; img-src http://compose.local data:; font-src http://compose.local; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

pub fn fixture(name: &str) -> String {
    std::fs::read_to_string(format!(
        "{}/tests/fixtures/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

pub fn fixture_path(name: &str) -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

static SERIAL: Mutex<()> = Mutex::new(());

/// Webviews are heavy: run the tests that start one a single one at a time.
pub fn serial() -> MutexGuard<'static, ()> {
    SERIAL.lock().unwrap_or_else(|p| p.into_inner())
}

pub struct Helper {
    pub child: Child,
    stdin: Option<ChildStdin>,
    rx: Receiver<Value>,
    next: u64,
}

impl Helper {
    pub fn spawn() -> Helper {
        Helper::spawn_in(None)
    }

    /// Starts the helper with `dir` as its working directory (where `record` writes its file).
    pub fn spawn_in(dir: Option<&std::path::Path>) -> Helper {
        Helper::spawn_with(dir, &[])
    }

    /// Starts the helper with extra environment variables (the test-only switches of a debug build).
    pub fn spawn_with(dir: Option<&std::path::Path>, env: &[(&str, &str)]) -> Helper {
        let mut command = Command::new(env!("CARGO_BIN_EXE_editmamei-render"));
        if let Some(d) = dir {
            command.current_dir(d);
        }
        command.envs(env.iter().copied());
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("the helper starts");
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if tx.send(v).is_err() {
                        return;
                    }
                }
            }
        });
        Helper {
            child,
            stdin,
            rx,
            next: 1,
        }
    }

    pub fn send(&mut self, mut msg: Value) -> u64 {
        let id = self.next;
        self.next += 1;
        msg["id"] = json!(id);
        let stdin = self.stdin.as_mut().expect("stdin is open");
        writeln!(stdin, "{msg}").unwrap();
        stdin.flush().unwrap();
        id
    }

    /// The answer to `id`, or a panic after `wait`.
    pub fn answer(&mut self, id: u64, wait: Duration) -> Value {
        let end = Instant::now() + wait;
        loop {
            let left = end.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(left) {
                Ok(v) if v["id"] == json!(id) => return v,
                Ok(_) => continue,
                Err(RecvTimeoutError::Timeout) => {
                    panic!("no answer to command {id} within {wait:?}")
                }
                Err(RecvTimeoutError::Disconnected) => {
                    panic!("the helper closed its output before answering {id}")
                }
            }
        }
    }

    pub fn call(&mut self, msg: Value) -> Value {
        let id = self.send(msg);
        self.answer(id, Duration::from_secs(60))
    }

    pub fn open(
        &mut self,
        document: &str,
        width: u32,
        height: u32,
        scale: f64,
        assets: Value,
    ) -> Value {
        self.call(json!({"op": "open", "document": document, "width": width, "height": height, "scale": scale, "origin": ORIGIN, "csp": CSP, "assets": assets, "timeoutMs": 60000}))
    }

    /// `open` with the caller's own policy and any extra fields (e.g. `seal`).
    pub fn open_with(
        &mut self,
        document: &str,
        width: u32,
        height: u32,
        csp: &str,
        extra: Value,
    ) -> Value {
        let mut req = json!({"op": "open", "document": document, "width": width, "height": height, "scale": 1.0, "origin": ORIGIN, "csp": csp, "assets": {}, "timeoutMs": 60000});
        for (k, v) in extra.as_object().unwrap() {
            req[k] = v.clone();
        }
        self.call(req)
    }

    pub fn evaluate(&mut self, script: &str) -> Value {
        self.call(json!({"op": "evaluate", "script": script}))
    }

    pub fn capture(&mut self) -> Image {
        let r = self.call(json!({"op": "capture"}));
        assert_eq!(r["ok"], json!(true), "capture failed: {r}");
        let data = base64::engine::general_purpose::STANDARD
            .decode(r["result"]["png"].as_str().unwrap())
            .unwrap();
        let img = Image::decode(&data);
        assert_eq!(
            (
                r["result"]["width"].as_u64(),
                r["result"]["height"].as_u64()
            ),
            (Some(img.width as u64), Some(img.height as u64)),
            "the reported size is the PNG's size"
        );
        img
    }

    pub fn close_stdin(&mut self) {
        self.stdin = None;
    }

    /// The exit status once the process has ended, or a panic after `wait`.
    pub fn wait_exit(&mut self, wait: Duration) -> std::process::ExitStatus {
        let end = Instant::now() + wait;
        loop {
            if let Some(s) = self.child.try_wait().unwrap() {
                return s;
            }
            assert!(
                Instant::now() < end,
                "the helper did not exit within {wait:?}"
            );
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Drop for Helper {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct Image {
    pub width: u32,
    pub height: u32,
    /// RGBA, 4 bytes a pixel.
    pub rgba: Vec<u8>,
    pub had_alpha: bool,
}

impl Image {
    pub fn decode(png: &[u8]) -> Image {
        let mut decoder = png::Decoder::new(Cursor::new(png));
        decoder.set_transformations(png::Transformations::EXPAND);
        let mut reader = decoder.read_info().expect("a PNG");
        let mut buf = vec![0u8; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut buf).expect("a PNG frame");
        let px = (info.width * info.height) as usize;
        let (channels, had_alpha) = match info.color_type {
            png::ColorType::Rgba => (4, true),
            png::ColorType::Rgb => (3, false),
            png::ColorType::GrayscaleAlpha => (2, true),
            png::ColorType::Grayscale => (1, false),
            other => panic!("unexpected color type {other:?}"),
        };
        assert_eq!(info.bit_depth, png::BitDepth::Eight, "8 bits a channel");
        let mut rgba = Vec::with_capacity(px * 4);
        for i in 0..px {
            let p = &buf[i * channels..(i + 1) * channels];
            match channels {
                4 => rgba.extend_from_slice(p),
                3 => rgba.extend_from_slice(&[p[0], p[1], p[2], 255]),
                2 => rgba.extend_from_slice(&[p[0], p[0], p[0], p[1]]),
                _ => rgba.extend_from_slice(&[p[0], p[0], p[0], 255]),
            }
        }
        Image {
            width: info.width,
            height: info.height,
            rgba,
            had_alpha,
        }
    }

    pub fn at(&self, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * self.width + x) * 4) as usize;
        [
            self.rgba[i],
            self.rgba[i + 1],
            self.rgba[i + 2],
            self.rgba[i + 3],
        ]
    }
}

/// A 2x2 opaque PNG, made here so no binary fixture is needed.
pub fn dot_png() -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, 2, 2);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().unwrap();
        w.write_image_data(&[
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ])
        .unwrap();
    }
    out
}

pub fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

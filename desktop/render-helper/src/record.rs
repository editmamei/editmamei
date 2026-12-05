//! The `record` op: steps the open page through a range of times, captures each frame, and hands the frames to an encoder
//! on its own thread. The file is written into the helper's current working directory, under a name the caller cannot
//! turn into a path (see `valid_out_name`), created new and never overwritten.

use crate::app::{Done, Session};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Instant;

pub const MAX_FRAMES: u64 = 5400;
pub const MAX_FPS: u64 = 60;
pub const MAX_TIMEOUT_MS: u64 = 600_000;
pub const DEFAULT_TIMEOUT_MS: u64 = 120_000;
pub const DEFAULT_QUALITY: u64 = 92;
pub const MAX_DOWNSCALE: u64 = 2;
pub const MAX_SUBFRAMES: u64 = 8;
/// Frames waiting for the encoder; the capture side waits when the encoder falls behind.
const QUEUE: usize = 8;
const MAX_SEEK: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Mp4,
    Gif,
}

impl Format {
    fn ext(self) -> &'static str {
        match self {
            Format::Mp4 => "mp4",
            Format::Gif => "gif",
        }
    }
}

#[derive(Debug)]
pub struct Req {
    pub out: String,
    pub format: Format,
    pub fps: u32,
    pub from: f64,
    pub to: f64,
    pub seek: String,
    pub quality: u8,
    /// Each captured frame is reduced by this factor (area average) before encoding.
    pub downscale: u32,
    /// Captures averaged into each output frame.
    pub subframes: u32,
}

/// `record` may run longer than the other commands.
pub fn timeout_ms(req: &Value) -> u64 {
    match req["timeoutMs"].as_u64() {
        Some(ms) => ms.clamp(crate::proto::MIN_TIMEOUT_MS, MAX_TIMEOUT_MS),
        None => DEFAULT_TIMEOUT_MS,
    }
}

/// `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.(mp4|gif)$` with the extension equal to the format, and not a name Windows treats as
/// a device (CON, NUL, COM1 ..., with or without an extension).
pub fn valid_out_name(name: &str, format: Format) -> bool {
    valid_plain_name(name, &[format.ext()])
}

/// `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.EXT$` for one of `exts` (lower case, compared exactly), and not a device name.
pub fn valid_plain_name(name: &str, exts: &[&str]) -> bool {
    let Some(stem) = exts
        .iter()
        .find_map(|ext| name.strip_suffix(ext).and_then(|s| s.strip_suffix('.')))
    else {
        return false;
    };
    // The pattern allows the stem to be 1..=64 characters before the dot-extension: [A-Za-z0-9][A-Za-z0-9._-]{0,63}.
    let mut chars = stem.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() || stem.len() > 64 {
        return false;
    }
    if !chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
        return false;
    }
    !is_device_name(stem)
}

fn is_device_name(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or("").to_ascii_uppercase();
    matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((base.starts_with("COM") || base.starts_with("LPT"))
            && base.len() == 4
            && base.as_bytes()[3].is_ascii_digit())
}

/// The first and one-past-last frame indexes of `from..to` at `fps`.
pub fn frame_range(from: f64, to: f64, fps: u32) -> Result<(u64, u64), String> {
    if !(from.is_finite() && to.is_finite()) || from < 0.0 || to <= from {
        return Err("from and to must be times in seconds with from before to".into());
    }
    let start = (from * fps as f64).round();
    let end = (to * fps as f64).round();
    if end <= start || end > 1.0e12 {
        return Err("the range holds no frames".into());
    }
    let (start, end) = (start as u64, end as u64);
    if end - start > MAX_FRAMES {
        return Err(format!("at most {MAX_FRAMES} frames"));
    }
    Ok((start, end))
}

/// The time of capture `k` of `n` for frame `f`: `f/fps + k/(fps*n)`.
pub fn sub_time(f: u64, k: u32, n: u32, fps: u32) -> f64 {
    (f * n as u64 + k as u64) as f64 / (fps as f64 * n as f64)
}

/// Reduces an RGB frame by `factor` with an area average (box filter). `w` and `h` must be multiples of `factor`.
pub fn box_downscale(rgb: &[u8], w: usize, h: usize, factor: usize) -> Vec<u8> {
    if factor <= 1 {
        return rgb.to_vec();
    }
    let (ow, oh) = (w / factor, h / factor);
    let area = (factor * factor) as u32;
    let mut out = Vec::with_capacity(ow * oh * 3);
    for y in 0..oh {
        for x in 0..ow {
            let mut sum = [0u32; 3];
            for dy in 0..factor {
                let row = ((y * factor + dy) * w + x * factor) * 3;
                for dx in 0..factor {
                    let i = row + dx * 3;
                    sum[0] += rgb[i] as u32;
                    sum[1] += rgb[i + 1] as u32;
                    sum[2] += rgb[i + 2] as u32;
                }
            }
            for s in sum {
                out.push(((s + area / 2) / area) as u8);
            }
        }
    }
    out
}

/// Adds a frame to the running sums.
fn accumulate(acc: &mut Vec<u16>, rgb: &[u8]) {
    if acc.is_empty() {
        acc.resize(rgb.len(), 0);
    }
    for (a, p) in acc.iter_mut().zip(rgb) {
        *a += *p as u16;
    }
}

/// The per-channel mean of `n` summed frames, rounded.
fn mean_of(acc: &[u16], n: u32) -> Vec<u8> {
    acc.iter()
        .map(|s| ((*s as u32 + n / 2) / n) as u8)
        .collect()
}

/// The seek expression for time `t`: every `__T__` becomes the time in seconds.
pub fn seek_script(expr: &str, t: f64) -> String {
    expr.replace("__T__", &format!("{t:.6}"))
}

pub fn parse(req: &Value) -> Result<Req, String> {
    let format = match req["format"].as_str() {
        Some("mp4") => Format::Mp4,
        Some("gif") => Format::Gif,
        _ => return Err("format must be mp4 or gif".into()),
    };
    let out = req["out"].as_str().ok_or("out is missing")?;
    if !valid_out_name(out, format) {
        return Err(format!(
            "out must be a plain file name (letters, digits, . _ -, at most 64 characters before the extension) ending in .{}",
            format.ext()
        ));
    }
    let fps = match req["fps"].as_u64() {
        Some(n) if (1..=MAX_FPS).contains(&n) => n as u32,
        _ => return Err(format!("fps must be a whole number from 1 to {MAX_FPS}")),
    };
    let from = req["from"].as_f64().ok_or("from is missing")?;
    let to = req["to"].as_f64().ok_or("to is missing")?;
    frame_range(from, to, fps)?;
    let seek = req["seek"].as_str().ok_or("seek is missing")?;
    if seek.is_empty() || seek.len() > MAX_SEEK {
        return Err("seek is empty or too large".into());
    }
    let quality = match req.get("quality") {
        None | Some(Value::Null) => DEFAULT_QUALITY,
        Some(q) => match q.as_u64() {
            Some(n) if (1..=100).contains(&n) => n,
            _ => return Err("quality must be a whole number from 1 to 100".into()),
        },
    };
    let downscale = small_int(req, "downscale", 1, MAX_DOWNSCALE)?;
    let subframes = small_int(req, "subframes", 1, MAX_SUBFRAMES)?;
    Ok(Req {
        out: out.to_string(),
        format,
        fps,
        from,
        to,
        seek: seek.to_string(),
        quality: quality as u8,
        downscale,
        subframes,
    })
}

/// An optional whole number from 1 to `max` (absent or null: `default`).
fn small_int(req: &Value, key: &str, default: u32, max: u64) -> Result<u32, String> {
    match req.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => match v.as_u64() {
            Some(n) if (1..=max).contains(&n) => Ok(n as u32),
            _ => Err(format!("{key} must be a whole number from 1 to {max}")),
        },
    }
}

// --- the output file ---

static PARTIAL: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
static RECORDING: AtomicBool = AtomicBool::new(false);

/// Takes the one-at-a-time guard shared by `record` and `join`; false if one is already running.
pub(crate) fn begin_exclusive() -> bool {
    !RECORDING.swap(true, Ordering::SeqCst)
}

pub(crate) fn end_exclusive() {
    RECORDING.store(false, Ordering::SeqCst);
}

/// Remembers a file being written (the output, and any working file beside it), so any way out of the process deletes it
/// unless `complete` ran.
pub(crate) fn set_partial(path: PathBuf) {
    PARTIAL.lock().unwrap_or_else(|e| e.into_inner()).push(path);
}

/// A recording finished: its files stay. The video writer's own temporary files beside them go, since macOS can leave
/// one behind even after the writer reports it finished.
pub(crate) fn complete() {
    let paths = std::mem::take(&mut *PARTIAL.lock().unwrap_or_else(|e| e.into_inner()));
    for p in paths {
        remove_writer_temps(&p);
    }
}

/// Deletes the files of a recording that did not finish. Safe to call at any time (also from the time-limit watchdog).
pub fn discard_partial() {
    let paths = std::mem::take(&mut *PARTIAL.lock().unwrap_or_else(|e| e.into_inner()));
    for p in paths {
        let _ = std::fs::remove_file(&p);
        remove_writer_temps(&p);
    }
}

/// `XXXXXXXX-XXXXXX`: eight and six letters or digits around a dash.
fn is_writer_temp_suffix(rest: &str) -> bool {
    let b = rest.as_bytes();
    b.len() == 15
        && b[8] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 8 || c.is_ascii_alphanumeric())
}

/// The macOS video writer keeps its own temporary file beside the one it writes (`NAME.sb-XXXXXXXX-XXXXXX`, eight
/// characters, a dash and six); it can be left behind, so it goes with the file it belongs to. Only a name of exactly
/// that shape is removed.
fn remove_writer_temps(path: &Path) {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name().and_then(|n| n.to_str())) else {
        return;
    };
    let prefix = format!("{name}.sb-");
    let Ok(entries) = std::fs::read_dir(if dir.as_os_str().is_empty() {
        Path::new(".")
    } else {
        dir
    }) else {
        return;
    };
    for entry in entries.flatten() {
        if entry
            .file_name()
            .to_str()
            .and_then(|n| n.strip_prefix(prefix.as_str()))
            .is_some_and(is_writer_temp_suffix)
        {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Creates `name` inside `dir`, new: refuses if anything (a file, a link, a folder) is already there.
pub(crate) fn create_new_in(dir: &Path, name: &str) -> std::io::Result<(File, PathBuf)> {
    let path = dir.join(name);
    let mut o = std::fs::OpenOptions::new();
    o.read(true).write(true).create_new(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_FLAG_OPEN_REPARSE_POINT: never follow a link.
        o.custom_flags(0x0020_0000);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // Never follow a link (create_new already refuses an existing one; this covers a race).
        o.custom_flags(libc::O_NOFOLLOW);
    }
    let file = o.open(&path)?;
    Ok((file, path))
}

// --- the encoder thread ---

/// Takes frames on the encoder's own thread.
pub trait FrameSink {
    /// One frame: `index` counts from 0, `rgb` is width x height x 3 bytes, top row first.
    fn push(&mut self, index: u64, rgb: &[u8]) -> Result<(), String>;
    fn finish(self: Box<Self>) -> Result<(), String>;
}

/// Builds the sink on the encoder's thread: (output file, width, height, fps).
pub type SinkFactory =
    Box<dyn FnOnce(File, u32, u32, u32) -> Result<Box<dyn FrameSink>, String> + Send>;

struct Encoder {
    tx: Option<SyncSender<Vec<u8>>>,
    handle: Option<JoinHandle<Result<(), String>>>,
    busy_ns: Arc<AtomicU64>,
    /// Set by `abort`: the thread drops what is queued and never finishes the file.
    aborted: Arc<AtomicBool>,
}

impl Encoder {
    fn start(
        factory: SinkFactory,
        file: File,
        width: u32,
        height: u32,
        fps: u32,
    ) -> Result<Encoder, String> {
        let (tx, rx) = sync_channel::<Vec<u8>>(QUEUE);
        let (ready_tx, ready_rx) = sync_channel::<Result<(), String>>(1);
        let busy_ns = Arc::new(AtomicU64::new(0));
        let busy = busy_ns.clone();
        let aborted = Arc::new(AtomicBool::new(false));
        let stop = aborted.clone();
        let handle = std::thread::spawn(move || {
            let mut sink = match factory(file, width, height, fps) {
                Ok(s) => {
                    let _ = ready_tx.send(Ok(()));
                    s
                }
                Err(e) => {
                    let _ = ready_tx.send(Err(e.clone()));
                    return Err(e);
                }
            };
            let mut index = 0u64;
            while let Ok(rgb) = rx.recv() {
                if stop.load(Ordering::Relaxed) {
                    return Err("aborted".into());
                }
                let t = Instant::now();
                let r = sink.push(index, &rgb);
                busy.fetch_add(t.elapsed().as_nanos() as u64, Ordering::Relaxed);
                r?;
                index += 1;
            }
            if stop.load(Ordering::Relaxed) {
                return Err("aborted".into());
            }
            let t = Instant::now();
            let r = sink.finish();
            busy.fetch_add(t.elapsed().as_nanos() as u64, Ordering::Relaxed);
            r
        });
        match ready_rx.recv() {
            Ok(Ok(())) => Ok(Encoder {
                tx: Some(tx),
                handle: Some(handle),
                busy_ns,
                aborted,
            }),
            Ok(Err(e)) => {
                let _ = handle.join();
                Err(e)
            }
            Err(_) => Err(match handle.join() {
                Ok(Err(e)) => e,
                _ => "the encoder stopped".to_string(),
            }),
        }
    }

    fn push(&mut self, rgb: Vec<u8>) -> Result<(), String> {
        let sent = self.tx.as_ref().is_some_and(|tx| tx.send(rgb).is_ok());
        if sent {
            return Ok(());
        }
        // The thread has stopped: its own error says why.
        self.tx = None;
        Err(self
            .join()
            .err()
            .unwrap_or_else(|| "the encoder stopped".into()))
    }

    fn join(&mut self) -> Result<(), String> {
        self.tx = None;
        match self.handle.take() {
            Some(h) => h
                .join()
                .unwrap_or_else(|_| Err("the encoder crashed".into())),
            None => Ok(()),
        }
    }

    fn finish(mut self) -> Result<f64, String> {
        self.join()?;
        Ok(self.busy_ns.load(Ordering::Relaxed) as f64 / 1.0e6)
    }

    /// Stops without finishing the file.
    fn abort(mut self) {
        self.aborted.store(true, Ordering::Relaxed);
        let _ = self.join();
    }
}

// --- the GIF encoder ---

/// A GIF with a 256-color palette made for each frame, looping forever.
pub struct GifSink<W: Write> {
    enc: gif::Encoder<W>,
    width: u16,
    height: u16,
    delay: u16,
}

pub fn gif_delay(fps: u32) -> u16 {
    ((100.0 / fps as f64).round() as u16).max(1)
}

impl<W: Write> GifSink<W> {
    pub fn new(out: W, width: u32, height: u32, fps: u32) -> Result<Self, String> {
        let (w, h) = match (u16::try_from(width), u16::try_from(height)) {
            (Ok(w), Ok(h)) if w > 0 && h > 0 => (w, h),
            _ => return Err("the frame is too large for a GIF".into()),
        };
        let mut enc = gif::Encoder::new(out, w, h, &[]).map_err(|e| e.to_string())?;
        enc.set_repeat(gif::Repeat::Infinite)
            .map_err(|e| e.to_string())?;
        Ok(GifSink {
            enc,
            width: w,
            height: h,
            delay: gif_delay(fps),
        })
    }
}

impl<W: Write + Send + 'static> FrameSink for GifSink<W> {
    fn push(&mut self, _index: u64, rgb: &[u8]) -> Result<(), String> {
        let n = self.width as usize * self.height as usize;
        if rgb.len() != n * 3 {
            return Err("a frame has the wrong size".into());
        }
        let mut rgba = Vec::with_capacity(n * 4);
        for p in rgb.chunks(3) {
            rgba.extend_from_slice(&[p[0], p[1], p[2], 255]);
        }
        let nq = color_quant::NeuQuant::new(10, 256, &rgba);
        let indices: Vec<u8> = rgba.chunks(4).map(|p| nq.index_of(p) as u8).collect();
        let frame = gif::Frame {
            width: self.width,
            height: self.height,
            delay: self.delay,
            palette: Some(nq.color_map_rgb()),
            buffer: std::borrow::Cow::Owned(indices),
            ..gif::Frame::default()
        };
        self.enc.write_frame(&frame).map_err(|e| e.to_string())
    }

    fn finish(self: Box<Self>) -> Result<(), String> {
        let mut enc = self.enc;
        enc.get_mut().flush().map_err(|e| e.to_string())?;
        drop(enc);
        Ok(())
    }
}

/// `path` is where `file` was created.
fn factory_for(format: Format, path: &Path) -> SinkFactory {
    match format {
        Format::Gif => Box::new(|file, w, h, fps| {
            Ok(Box::new(GifSink::new(file, w, h, fps)?) as Box<dyn FrameSink>)
        }),
        Format::Mp4 => mp4_factory(path),
    }
}

#[cfg(windows)]
fn mp4_factory(_path: &Path) -> SinkFactory {
    Box::new(crate::encode_win::open)
}

#[cfg(target_os = "macos")]
fn mp4_factory(path: &Path) -> SinkFactory {
    let path = path.to_path_buf();
    Box::new(move |file, w, h, fps| crate::encode_mac::open(file, path, w, h, fps))
}

#[cfg(target_os = "linux")]
fn mp4_factory(path: &Path) -> SinkFactory {
    let path = path.to_path_buf();
    Box::new(move |file, w, h, fps| crate::encode_linux::open(file, path, w, h, fps))
}

// --- the frame loop ---

struct Run {
    session: Rc<dyn Session>,
    req: Req,
    start: u64,
    next: u64,
    /// Which capture of the frame `next` is next (0..subframes).
    sub: u32,
    /// Running per-channel sums of the captures taken for frame `next`.
    acc: Vec<u16>,
    end: u64,
    size: Option<(u32, u32)>,
    encoder: Option<Encoder>,
    out_path: Option<PathBuf>,
    began: Instant,
    mark: Instant,
    capture_ms: f64,
    done: Option<Done>,
}

type Shared = Rc<RefCell<Run>>;

/// Records the page. `req.seek` has already had the page origin swapped in. `done` is called once, on this thread.
pub fn run(session: Rc<dyn Session>, req: Req, done: Done) {
    let (start, end) = match frame_range(req.from, req.to, req.fps) {
        Ok(r) => r,
        Err(e) => return done(Err(e)),
    };
    // One recording at a time: the page is seeked frame by frame, and the partial file is tracked for one recording.
    if !begin_exclusive() {
        return done(Err("a recording is already running".into()));
    }
    let done: Done = Box::new(move |result| {
        end_exclusive();
        done(result)
    });
    let run: Shared = Rc::new(RefCell::new(Run {
        session,
        req,
        start,
        next: start,
        sub: 0,
        acc: Vec::new(),
        end,
        size: None,
        encoder: None,
        out_path: None,
        began: Instant::now(),
        mark: Instant::now(),
        capture_ms: 0.0,
        done: Some(done),
    }));
    step(&run);
}

fn fail(run: &Shared, error: String) {
    let (encoder, done) = {
        let mut r = run.borrow_mut();
        (r.encoder.take(), r.done.take())
    };
    if let Some(e) = encoder {
        e.abort();
    }
    discard_partial();
    if let Some(d) = done {
        d(Err(error));
    }
}

fn succeed(run: &Shared) {
    let (encoder, done) = {
        let mut r = run.borrow_mut();
        (r.encoder.take(), r.done.take())
    };
    let Some(done) = done else { return };
    let finished = match encoder {
        Some(e) => e.finish(),
        None => Err("no frames were captured".to_string()),
    };
    let encode_ms = match finished {
        Ok(ms) => ms,
        Err(e) => {
            discard_partial();
            return done(Err(e));
        }
    };
    let r = run.borrow();
    let path = r.out_path.clone();
    let bytes = path
        .as_ref()
        .and_then(|p| std::fs::metadata(p).ok())
        .map(|m| m.len())
        .unwrap_or(0);
    let (w, h) = r.size.unwrap_or((0, 0));
    // The file is complete: it is no longer a partial.
    complete();
    done(Ok(json!({
        "frames": r.end - r.start,
        "bytes": bytes,
        "width": w,
        "height": h,
        "fps": r.req.fps,
        "format": r.req.format.ext(),
        "captureMs": r.capture_ms.round() as u64,
        "encodeMs": encode_ms.round() as u64,
        "totalMs": r.began.elapsed().as_millis() as u64,
    })));
}

fn step(run: &Shared) {
    let (session, script) = {
        let mut r = run.borrow_mut();
        if r.done.is_none() {
            return;
        }
        if r.next >= r.end {
            drop(r);
            return succeed(run);
        }
        r.mark = Instant::now();
        let t = sub_time(r.next, r.sub, r.req.subframes, r.req.fps);
        (r.session.clone(), seek_script(&r.req.seek, t))
    };
    let after = run.clone();
    session.evaluate(
        &script,
        Box::new(move |res| match res {
            Err(e) => {
                let n = after.borrow().next;
                fail(&after, format!("the seek failed at frame {n}: {e}"))
            }
            Ok(_) => capture(&after),
        }),
    );
}

fn capture(run: &Shared) {
    let (session, quality) = {
        let r = run.borrow();
        (r.session.clone(), r.req.quality)
    };
    let after = run.clone();
    session.frame(
        quality,
        Box::new(move |res| match on_frame(&after, res) {
            Ok(()) => step(&after),
            Err(e) => fail(&after, e),
        }),
    );
}

/// A DevTools screenshot answer (`{"data": base64 JPEG}`), decoded: (width, height, RGB bytes).
pub fn jpeg_frame(shot: &Value) -> Result<(u32, u32, Vec<u8>), String> {
    let data = shot["data"].as_str().ok_or("the capture had no image")?;
    let jpeg = {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| "the capture was unreadable".to_string())?
    };
    decode_jpeg(&jpeg)
}

/// Queues a captured frame for the encoder.
fn on_frame(run: &Shared, res: Result<(u32, u32, Vec<u8>), String>) -> Result<(), String> {
    let n = {
        let mut r = run.borrow_mut();
        r.capture_ms += r.mark.elapsed().as_secs_f64() * 1000.0;
        r.next
    };
    let (cw, ch, full) = res.map_err(|e| format!("the capture failed at frame {n}: {e}"))?;
    if full.len() != cw as usize * ch as usize * 3 {
        return Err(format!("the capture at frame {n} has the wrong size"));
    }
    let mut r = run.borrow_mut();
    let f = r.req.downscale as usize;
    if !(cw as usize).is_multiple_of(f) || !(ch as usize).is_multiple_of(f) {
        return Err(format!(
            "the captured frame is {cw}x{ch}, which downscale {f} does not divide evenly"
        ));
    }
    let (w, h) = (cw / f as u32, ch / f as u32);
    let rgb = box_downscale(&full, cw as usize, ch as usize, f);
    match r.size {
        None => {
            let (file, path) = create_new_in(
                &std::env::current_dir().map_err(|e| e.to_string())?,
                &r.req.out,
            )
            .map_err(|e| format!("the output file could not be created: {e}"))?;
            set_partial(path.clone());
            r.out_path = Some(path.clone());
            r.size = Some((w, h));
            r.encoder = Some(Encoder::start(
                factory_for(r.req.format, &path),
                file,
                w,
                h,
                r.req.fps,
            )?);
        }
        Some((sw, sh)) if (sw, sh) != (w, h) => {
            return Err(format!(
                "frame {n} is {w}x{h} but the first frame was {sw}x{sh}"
            ));
        }
        Some(_) => {}
    }
    let n = r.req.subframes;
    let frame = if n == 1 {
        rgb
    } else {
        accumulate(&mut r.acc, &rgb);
        r.sub += 1;
        if r.sub < n {
            return Ok(());
        }
        let mean = mean_of(&r.acc, n);
        r.acc.clear();
        r.sub = 0;
        mean
    };
    let encoder = r.encoder.as_mut().ok_or("the encoder is not running")?;
    encoder.push(frame)?;
    r.next += 1;
    Ok(())
}

/// (width, height, RGB bytes)
fn decode_jpeg(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    use zune_jpeg::zune_core::bytestream::ZCursor;
    use zune_jpeg::zune_core::colorspace::ColorSpace;
    use zune_jpeg::zune_core::options::DecoderOptions;
    let options = DecoderOptions::default().jpeg_set_out_colorspace(ColorSpace::RGB);
    let mut d = zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(bytes), options);
    let px = d
        .decode()
        .map_err(|e| format!("the capture could not be decoded: {e:?}"))?;
    let info = d.info().ok_or("the capture had no size")?;
    let (w, h) = (info.width as u32, info.height as u32);
    if px.len() != w as usize * h as usize * 3 {
        return Err("the decoded capture has an unexpected size".into());
    }
    Ok((w, h, px))
}

/// The MP4 bitrate in bits per second: about 0.06 bits per pixel per frame, held between 1.5 and 10 Mbps. A
/// 1080 x 1920 video at 60 fps comes out near 7.5 Mbps, so 30 seconds stay under a 30 MiB chat upload.
pub(crate) fn video_bitrate(width: u32, height: u32, fps: u32) -> u32 {
    let bps = (width as f64 * height as f64 * fps as f64 * 0.06).round();
    bps.clamp(1_500_000.0, 10_000_000.0) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writer_temp_names() {
        assert!(is_writer_temp_suffix("16d4ea00-Gz7e5G"));
        assert!(is_writer_temp_suffix("5d93af96-Zhhmvk"));
        assert!(!is_writer_temp_suffix(""));
        assert!(!is_writer_temp_suffix("16d4ea00Gz7e5G1"));
        assert!(!is_writer_temp_suffix("16d4ea00-Gz7e5G.mp4"));
        assert!(!is_writer_temp_suffix("../4ea00-Gz7e5G"));
    }

    #[test]
    fn out_names() {
        for ok in ["video.mp4", "a.mp4", "A1_b-c.2.mp4", "clip.gif"] {
            let f = if ok.ends_with("gif") {
                Format::Gif
            } else {
                Format::Mp4
            };
            assert!(valid_out_name(ok, f), "{ok}");
        }
        assert!(
            !valid_out_name("video.mp4", Format::Gif),
            "extension must match the format"
        );
        assert!(!valid_out_name("video.gif", Format::Mp4));
        for bad in [
            "",
            ".mp4",
            "-a.mp4",
            ".a.mp4",
            "_a.mp4",
            "a b.mp4",
            "a/b.mp4",
            "a\\b.mp4",
            "..\\a.mp4",
            "../a.mp4",
            "C:a.mp4",
            "a:b.mp4",
            "a.mp4 ",
            "a.mp4.",
            "a.MP4",
            "a.mp4.exe",
            "é.mp4",
            "a\u{0}.mp4",
            "a\n.mp4",
            "NUL.mp4",
            "con.mp4",
            "Com1.mp4",
            "lpt9.mp4",
            "aux.x.mp4",
        ] {
            assert!(!valid_out_name(bad, Format::Mp4), "{bad:?} must be refused");
        }
        let long_ok = format!("{}.mp4", "a".repeat(64));
        assert!(valid_out_name(&long_ok, Format::Mp4));
        let too_long = format!("{}.mp4", "a".repeat(65));
        assert!(!valid_out_name(&too_long, Format::Mp4));
        assert!(
            valid_out_name("com10.mp4", Format::Mp4),
            "COM10 is not a device name"
        );
    }

    #[test]
    fn frame_math() {
        assert_eq!(frame_range(0.0, 1.0, 10), Ok((0, 10)));
        assert_eq!(frame_range(1.0, 2.5, 30), Ok((30, 75)));
        assert_eq!(frame_range(0.0, 0.04, 24), Ok((0, 1)));
        assert!(frame_range(0.0, 0.01, 24).is_err(), "rounds to no frames");
        assert!(frame_range(2.0, 1.0, 24).is_err());
        assert!(frame_range(-1.0, 1.0, 24).is_err());
        assert!(frame_range(0.0, f64::NAN, 24).is_err());
        assert!(
            frame_range(0.0, 91.0, 60).is_err(),
            "5460 frames is over the cap"
        );
        assert_eq!(frame_range(0.0, 90.0, 60), Ok((0, 5400)));
        assert_eq!(
            seek_script("a(__T__)+b(__T__)", 0.5),
            "a(0.500000)+b(0.500000)"
        );
        assert_eq!(seek_script("x", 1.0), "x");
        assert_eq!(gif_delay(12), 8);
        assert_eq!(gif_delay(10), 10);
        assert_eq!(gif_delay(60), 2);
        assert_eq!(gif_delay(1), 100);
    }

    #[test]
    fn requests_are_checked() {
        let ok = json!({"out": "v.mp4", "format": "mp4", "fps": 30, "from": 0, "to": 2, "seek": "x(__T__)"});
        let r = parse(&ok).unwrap();
        assert_eq!((r.fps, r.quality, r.format), (30, 92, Format::Mp4));
        let with = |k: &str, v: Value| {
            let mut m = ok.clone();
            m[k] = v;
            parse(&m).is_err()
        };
        assert!(with("out", json!("../v.mp4")));
        assert!(with("out", json!("v.gif")));
        assert!(with("format", json!("avi")));
        assert!(with("fps", json!(61)));
        assert!(with("fps", json!(0)));
        assert!(with("fps", json!(29.5)));
        assert!(with("to", json!(0)));
        assert!(with("to", json!(3600)));
        assert!(with("seek", json!("")));
        assert!(with("quality", json!(0)));
        assert!(with("quality", json!(101)));
        assert_eq!((r.downscale, r.subframes), (1, 1));
        assert!(with("downscale", json!(0)));
        assert!(with("downscale", json!(3)));
        assert!(with("downscale", json!(1.5)));
        assert!(with("downscale", json!("2")));
        assert!(with("subframes", json!(0)));
        assert!(with("subframes", json!(9)));
        let mut m = ok.clone();
        m["downscale"] = json!(2);
        m["subframes"] = json!(8);
        let r = parse(&m).unwrap();
        assert_eq!((r.downscale, r.subframes), (2, 8));
        m["downscale"] = Value::Null;
        assert_eq!(parse(&m).unwrap().downscale, 1);
        assert_eq!(timeout_ms(&json!({"timeoutMs": 9_999_999})), MAX_TIMEOUT_MS);
        assert_eq!(timeout_ms(&json!({})), DEFAULT_TIMEOUT_MS);
    }

    #[test]
    fn box_filter_and_subframe_mean() {
        // 4x2: the left 2x2 block has two columns, 0 and 100 in red (mean 50); the right block is all white.
        let rgb: Vec<u8> = (0..2)
            .flat_map(|_| {
                (0..4).flat_map(|x| match x {
                    1 => [100u8, 0, 0],
                    2 | 3 => [255, 255, 255],
                    _ => [0, 0, 0],
                })
            })
            .collect();
        assert_eq!(box_downscale(&rgb, 4, 2, 2), vec![50, 0, 0, 255, 255, 255]);
        assert_eq!(box_downscale(&rgb, 4, 2, 1), rgb);
        // Rounds to nearest: 1/4 -> 0, 3/4 -> 1.
        let r = [1u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert_eq!(box_downscale(&r, 2, 2, 2), vec![0, 0, 0]);
        let r = [1u8, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0];
        assert_eq!(box_downscale(&r, 2, 2, 2), vec![1, 0, 0]);

        let mut acc = Vec::new();
        accumulate(&mut acc, &[0, 255, 10]);
        accumulate(&mut acc, &[255, 255, 11]);
        accumulate(&mut acc, &[0, 255, 11]);
        assert_eq!(mean_of(&acc, 3), vec![85, 255, 11]);
        assert_eq!(sub_time(3, 0, 4, 12), 0.25);
        assert!((sub_time(3, 2, 4, 12) - (0.25 + 2.0 / 48.0)).abs() < 1e-12);
        assert_eq!(sub_time(5, 0, 1, 10), 0.5);
    }

    #[test]
    fn create_refuses_anything_that_exists() {
        let dir =
            std::env::temp_dir().join(format!("editmamei-record-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (_f, path) = create_new_in(&dir, "a.mp4").unwrap();
        assert!(path.exists());
        assert!(
            create_new_in(&dir, "a.mp4").is_err(),
            "an existing file is refused"
        );
        std::fs::create_dir(dir.join("d.gif")).unwrap();
        assert!(
            create_new_in(&dir, "d.gif").is_err(),
            "an existing folder is refused"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[derive(Clone)]
    struct Shared(Arc<Mutex<Vec<u8>>>);
    impl Write for Shared {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn gif_from_synthetic_frames() {
        let (w, h) = (16u32, 8u32);
        let store = Shared(Arc::new(Mutex::new(Vec::new())));
        let mut sink: Box<dyn FrameSink> = Box::new(GifSink::new(store.clone(), w, h, 12).unwrap());
        // Three frames: solid red, solid green, left half blue and right half yellow.
        let solid = |r: u8, g: u8, b: u8| (0..w * h).flat_map(|_| [r, g, b]).collect::<Vec<u8>>();
        let split: Vec<u8> = (0..w * h)
            .flat_map(|i| {
                if i % w < w / 2 {
                    [0, 0, 255]
                } else {
                    [255, 255, 0]
                }
            })
            .collect();
        sink.push(0, &solid(255, 0, 0)).unwrap();
        sink.push(1, &solid(0, 255, 0)).unwrap();
        sink.push(2, &split).unwrap();
        assert!(
            sink.push(3, &[0; 5]).is_err(),
            "a wrong-sized frame is refused"
        );
        sink.finish().unwrap();

        let bytes = store.0.lock().unwrap().clone();
        assert_eq!(&bytes[..6], b"GIF89a");
        let mut opts = gif::DecodeOptions::new();
        opts.set_color_output(gif::ColorOutput::RGBA);
        let mut dec = opts.read_info(&bytes[..]).unwrap();
        assert_eq!((dec.width() as u32, dec.height() as u32), (w, h));
        let mut frames = Vec::new();
        while let Some(f) = dec.read_next_frame().unwrap() {
            assert_eq!(f.delay, 8);
            frames.push(f.buffer.to_vec());
        }
        assert_eq!(frames.len(), 3);
        let px = |f: usize, x: u32, y: u32| {
            let i = ((y * w + x) * 4) as usize;
            [frames[f][i], frames[f][i + 1], frames[f][i + 2]]
        };
        let near = |a: [u8; 3], b: [u8; 3]| a.iter().zip(b).all(|(x, y)| x.abs_diff(y) < 24);
        assert!(near(px(0, 3, 3), [255, 0, 0]), "{:?}", px(0, 3, 3));
        assert!(near(px(1, 3, 3), [0, 255, 0]));
        assert!(near(px(2, 1, 1), [0, 0, 255]));
        assert!(near(px(2, 14, 6), [255, 255, 0]));
        // Loops forever: the Netscape extension is in the stream.
        assert!(bytes.windows(11).any(|w| w == b"NETSCAPE2.0"));
    }

    #[test]
    fn bitrate_fits_a_chat_upload() {
        assert_eq!(video_bitrate(1080, 1920, 60), 7_464_960);
        // 30 seconds at that rate, with room for the container.
        assert!(video_bitrate(1080, 1920, 60) as u64 * 30 / 8 < 30 * 1024 * 1024 - 1_000_000);
        assert_eq!(video_bitrate(320, 240, 10), 1_500_000);
        assert_eq!(video_bitrate(3840, 2160, 60), 10_000_000);
    }
}

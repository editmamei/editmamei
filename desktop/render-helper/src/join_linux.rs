//! Linux `join`: GStreamer remuxes each part's H.264 samples as stored, one after the other, into one MP4. No video encoder
//! is involved. `concat` continues the timestamps across the parts as one `record` would have written them. A sound track,
//! when given, is encoded AAC and cut where the video ends.
//!
//!   filesrc → qtdemux ┐
//!   filesrc → qtdemux ┼→ concat → h264parse → mp4mux → filesink
//!   ...               ┘                         ↑
//!   appsrc (the WAV's samples) → audioconvert → AAC → aacparse
//!
//! Every part is read first, and the parts must agree on size, frame rate and H.264 parameter sets, or nothing is
//! written. The output is created new and tracked as partial, so a failed join leaves nothing.

use crate::audio::{read_track, TRACK_CHANNELS, TRACK_RATE};
use crate::record::{create_new_in, set_partial};
use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(120);

/// What must agree between the parts.
#[derive(PartialEq, Debug, Clone)]
struct Config {
    width: i32,
    height: i32,
    rate: (i32, i32),
    /// The stored H.264 parameter sets (avcC).
    header: Vec<u8>,
}

/// Opens `name` read-only without following a link, and checks it is a file.
fn check_part(dir: &Path, name: &str) -> Result<std::path::PathBuf, String> {
    use std::os::unix::fs::OpenOptionsExt;
    let path = dir.join(name);
    let file = std::fs::OpenOptions::new()
        .read(true)
        // Non-blocking, so a pipe named as a part is refused below instead of waiting for a writer.
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&path)
        .map_err(|e| format!("the part {name} could not be opened: {e}"))?;
    if !file.metadata().map(|m| m.is_file()).unwrap_or(false) {
        return Err(format!("the part {name} is not a file"));
    }
    Ok(path)
}

fn make(name: &str) -> Result<gst::Element, String> {
    gst::ElementFactory::make(name)
        .build()
        .map_err(|_| format!("the GStreamer element {name} is missing"))
}

fn config_of(caps: &gst::CapsRef, name: &str) -> Result<Config, String> {
    let s = caps
        .structure(0)
        .ok_or(format!("the part {name} has no video"))?;
    if s.name() != "video/x-h264" {
        return Err(format!("the part {name} is not H.264"));
    }
    let width = s
        .get::<i32>("width")
        .map_err(|_| format!("the part {name} has no size"))?;
    let height = s
        .get::<i32>("height")
        .map_err(|_| format!("the part {name} has no size"))?;
    let rate = s
        .get::<gst::Fraction>("framerate")
        .map_err(|_| format!("the part {name} has no frame rate"))?;
    if rate.numer() == 0 || rate.denom() == 0 {
        return Err(format!("the part {name} has no frame rate"));
    }
    let header = s
        .get::<gst::Buffer>("codec_data")
        .ok()
        .and_then(|b| b.map_readable().ok().map(|m| m.as_slice().to_vec()))
        .unwrap_or_default();
    Ok(Config {
        width,
        height,
        rate: (rate.numer(), rate.denom()),
        header,
    })
}

/// Reads a part's video stream description, and its length, by prerolling `filesrc → qtdemux → fakesink`.
fn probe(path: &Path, name: &str) -> Result<(Config, gst::ClockTime), String> {
    let pipeline = gst::Pipeline::new();
    let src = make("filesrc")?;
    src.set_property("location", path.to_string_lossy().to_string());
    let demux = make("qtdemux")?;
    let sink = make("fakesink")?;
    pipeline
        .add_many([&src, &demux, &sink])
        .map_err(|e| e.to_string())?;
    src.link(&demux).map_err(|e| e.to_string())?;
    let found: Arc<Mutex<Option<gst::Caps>>> = Arc::new(Mutex::new(None));
    let found2 = found.clone();
    let sink_weak = sink.downgrade();
    demux.connect_pad_added(move |_, pad| {
        let Some(caps) = pad.current_caps() else {
            return;
        };
        let is_video = caps
            .structure(0)
            .is_some_and(|s| s.name().starts_with("video/"));
        if !is_video {
            return;
        }
        *found2.lock().unwrap() = Some(caps);
        if let Some(sink) = sink_weak.upgrade() {
            if let Some(sp) = sink.static_pad("sink") {
                if !sp.is_linked() {
                    let _ = pad.link(&sp);
                }
            }
        }
    });
    let _ = pipeline.set_state(gst::State::Paused);
    let Some(bus) = pipeline.bus() else {
        let _ = pipeline.set_state(gst::State::Null);
        return Err("no bus".into());
    };
    let msg = bus.timed_pop_filtered(
        gst::ClockTime::from_seconds(30),
        &[gst::MessageType::AsyncDone, gst::MessageType::Error],
    );
    let length = pipeline.query_duration::<gst::ClockTime>();
    let _ = pipeline.set_state(gst::State::Null);
    match msg.as_ref().map(|m| m.view()) {
        Some(gst::MessageView::AsyncDone(_)) => {}
        _ => return Err(format!("the part {name} is not a readable MP4")),
    }
    let caps = found
        .lock()
        .unwrap()
        .clone()
        .ok_or(format!("the part {name} has no video"))?;
    let length = length.ok_or(format!("the part {name} has no length"))?;
    Ok((config_of(&caps, name)?, length))
}

/// The track's samples cut to `length`: whole stereo frames, none after the video's end.
fn cut(mut pcm: Vec<u8>, length: gst::ClockTime) -> Vec<u8> {
    let frames = (length.nseconds() as u128 * TRACK_RATE as u128).div_ceil(1_000_000_000) as usize;
    let bytes = frames.saturating_mul(TRACK_CHANNELS as usize * 2);
    pcm.truncate(bytes);
    pcm
}

/// Joins `parts` (plain names in the working directory, already checked) into `out`, with the WAV `audio` as its sound
/// track when given: (frames, bytes).
pub fn join(parts: &[String], out: &str, audio: Option<&str>) -> Result<(u64, u64), String> {
    gst::init().map_err(|e| format!("GStreamer could not start: {e}"))?;
    let dir = std::env::current_dir().map_err(|e| e.to_string())?;
    let mut paths = Vec::new();
    let mut first: Option<(String, Config)> = None;
    let mut length = gst::ClockTime::ZERO;
    for name in parts {
        let path = check_part(&dir, name)?;
        let (config, part_length) = probe(&path, name)?;
        length += part_length;
        match &first {
            None => first = Some((name.clone(), config)),
            Some((n0, c0)) => {
                if c0.width != config.width || c0.height != config.height {
                    return Err(format!(
                        "the parts differ in size: {n0} is {}x{}, {name} is {}x{}",
                        c0.width, c0.height, config.width, config.height
                    ));
                }
                if c0.rate != config.rate {
                    return Err(format!("the parts differ in frame rate: {n0} and {name}"));
                }
                if c0.header != config.header {
                    return Err(format!(
                        "the parts were encoded with different settings: {n0} and {name}"
                    ));
                }
            }
        }
        paths.push(path);
    }

    // The sound is read and checked, and an encoder found, before anything is written.
    let track = match audio {
        Some(name) => {
            let mut file = crate::audio_linux::open_plain(&dir, name)?;
            let pcm = cut(read_track(&mut file)?, length);
            Some((pcm, crate::audio_linux::aac_encoder()?))
        }
        None => None,
    };

    let (file, out_path) = create_new_in(&dir, out)
        .map_err(|e| format!("the output file could not be created: {e}"))?;
    set_partial(out_path.clone());
    drop(file);

    let pipeline = gst::Pipeline::new();
    let concat = make("concat")?;
    let parse = make("h264parse")?;
    let mux = make("mp4mux")?;
    // The index goes first, so the file plays while it downloads (as on Windows and macOS).
    mux.set_property("faststart", true);
    let sink = make("filesink")?;
    sink.set_property("location", out_path.to_string_lossy().to_string());
    sink.set_property("sync", false);
    pipeline
        .add_many([&concat, &parse, &mux, &sink])
        .map_err(|e| e.to_string())?;
    gst::Element::link_many([&concat, &parse, &mux, &sink])
        .map_err(|_| "the join pipeline could not be linked".to_string())?;

    let frames = Arc::new(AtomicU64::new(0));
    // The video's own pad on the muxer (a sound track adds a second one).
    if let Some(pad) = parse.static_pad("src").and_then(|p| p.peer()) {
        let counter = frames.clone();
        pad.add_probe(gst::PadProbeType::BUFFER, move |_, _| {
            counter.fetch_add(1, Ordering::Relaxed);
            gst::PadProbeReturn::Ok
        });
    }

    for path in &paths {
        let src = make("filesrc")?;
        src.set_property("location", path.to_string_lossy().to_string());
        let demux = make("qtdemux")?;
        pipeline
            .add_many([&src, &demux])
            .map_err(|e| e.to_string())?;
        src.link(&demux).map_err(|e| e.to_string())?;
        // Requested now, in order, so concat plays the parts in the order given.
        let slot = concat
            .request_pad_simple("sink_%u")
            .ok_or("the join pipeline could not take another part")?;
        demux.connect_pad_added(move |_, pad| {
            let is_video = pad
                .current_caps()
                .and_then(|c| c.structure(0).map(|s| s.name().starts_with("video/")))
                .unwrap_or(false);
            if is_video && !slot.is_linked() {
                let _ = pad.link(&slot);
            }
        });
    }

    let sound = match track {
        Some((pcm, encoder)) => {
            let caps = gst::Caps::builder("audio/x-raw")
                .field("format", "S16LE")
                .field("layout", "interleaved")
                .field("rate", TRACK_RATE as i32)
                .field("channels", TRACK_CHANNELS as i32)
                .build();
            let src = gst_app::AppSrc::builder()
                .caps(&caps)
                .format(gst::Format::Time)
                .is_live(false)
                .build();
            let convert = make("audioconvert")?;
            let aac = make("aacparse")?;
            let chain = [src.upcast_ref(), &convert, &encoder, &aac];
            pipeline.add_many(chain).map_err(|e| e.to_string())?;
            gst::Element::link_many(chain)
                .map_err(|_| "the sound track could not be linked".to_string())?;
            aac.link(&mux)
                .map_err(|_| "the sound track could not be added to the MP4".to_string())?;
            Some((src, pcm))
        }
        None => None,
    };

    if pipeline.set_state(gst::State::Playing).is_err() {
        let _ = pipeline.set_state(gst::State::Null);
        return Err("the join could not start".into());
    }
    if let Some((src, pcm)) = sound {
        // A second of sound per buffer, timed from the start of the video.
        let second = TRACK_RATE as usize * TRACK_CHANNELS as usize * 2;
        let mut at = 0usize;
        for chunk in pcm.chunks(second) {
            let mut buffer = gst::Buffer::from_slice(chunk.to_vec());
            let frames_before = (at / (TRACK_CHANNELS as usize * 2)) as u64;
            let frames_here = (chunk.len() / (TRACK_CHANNELS as usize * 2)) as u64;
            if let Some(b) = buffer.get_mut() {
                b.set_pts(gst::ClockTime::from_nseconds(
                    frames_before * 1_000_000_000 / TRACK_RATE as u64,
                ));
                b.set_duration(gst::ClockTime::from_nseconds(
                    frames_here * 1_000_000_000 / TRACK_RATE as u64,
                ));
            }
            if src.push_buffer(buffer).is_err() {
                break;
            }
            at += chunk.len();
        }
        let _ = src.end_of_stream();
    }
    let bus = pipeline.bus().ok_or("the join pipeline has no bus")?;
    let msg = bus.timed_pop_filtered(
        gst::ClockTime::from_mseconds(WAIT.as_millis() as u64),
        &[gst::MessageType::Eos, gst::MessageType::Error],
    );
    let result = match msg.as_ref().map(|m| m.view()) {
        Some(gst::MessageView::Eos(_)) => Ok(()),
        Some(gst::MessageView::Error(e)) => {
            Err(format!("the MP4 join failed: {}", e.error().message()))
        }
        _ => Err("the MP4 join took too long".to_string()),
    };
    let _ = pipeline.set_state(gst::State::Null);
    result?;
    let bytes = std::fs::metadata(&out_path).map(|m| m.len()).unwrap_or(0);
    Ok((frames.load(Ordering::Relaxed), bytes))
}

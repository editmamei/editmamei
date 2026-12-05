//! Linux sound: GStreamer decodes the first audio stream of a file to 16-bit PCM, 44.1 kHz stereo, for `decode` (as on
//! Windows and macOS), and encodes `join`'s sound track as AAC.
//!
//!   decode: fdsrc → decodebin → audioconvert → audioresample → S16LE 44.1 kHz stereo → appsink → WAV
//!   track:  appsrc (S16LE 44.1 kHz stereo) → audioconvert → AAC encoder → aacparse → mp4mux (join_linux)
//!
//! The input is read through a handle opened here, never by path, and a link or a pipe is never opened.

use crate::audio::{DecodeReq, Decoded, WavWriter, TRACK_BITRATE, TRACK_CHANNELS, TRACK_RATE};
use crate::record::{create_new_in, set_partial};
use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use std::fs::File;
use std::os::fd::AsRawFd;
use std::path::Path;
use std::time::{Duration, Instant};

/// The longest the decoder may go without handing over a sample.
const STALL: Duration = Duration::from_secs(60);

/// The AAC encoders tried for the sound track, in order.
pub const AAC_ENCODERS: [&str; 3] = ["avenc_aac", "fdkaacenc", "voaacenc"];

/// Opens `name` in `dir` for reading: a plain file, never through a link, and never a pipe (opened without blocking).
pub(crate) fn open_plain(dir: &Path, name: &str) -> Result<File, String> {
    use std::os::unix::fs::OpenOptionsExt;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(dir.join(name))
        .map_err(|e| format!("{name} could not be opened: {e}"))?;
    if !file.metadata().map(|m| m.is_file()).unwrap_or(false) {
        return Err(format!("{name} is not a file"));
    }
    Ok(file)
}

fn make(name: &str) -> Result<gst::Element, String> {
    gst::ElementFactory::make(name)
        .build()
        .map_err(|_| format!("the GStreamer element {name} is missing"))
}

/// The first AAC encoder installed, set to the track's bit rate; an error naming the package when there is none.
pub(crate) fn aac_encoder() -> Result<gst::Element, String> {
    for name in AAC_ENCODERS {
        if let Ok(e) = gst::ElementFactory::make(name).build() {
            if e.has_property("bitrate") {
                // avenc_aac, fdkaacenc and voaacenc all take bits a second, as an int.
                e.set_property_from_str("bitrate", &TRACK_BITRATE.to_string());
            }
            return Ok(e);
        }
    }
    Err("no AAC encoder is installed for the sound track: install gstreamer1.0-libav (Debian, Ubuntu) or \
gstreamer1-plugin-libav (Fedora)"
        .into())
}

/// The first error on the pipeline's bus, if any.
fn bus_error(pipeline: &gst::Pipeline) -> Option<String> {
    let bus = pipeline.bus()?;
    while let Some(msg) = bus.pop() {
        if let gst::MessageView::Error(e) = msg.view() {
            return Some(e.error().message().to_string());
        }
    }
    None
}

/// (rate, channels) of an S16LE sample.
fn format_of(sample: &gst::Sample) -> Option<(u32, u16)> {
    let s = sample.caps()?.structure(0)?;
    let rate = s.get::<i32>("rate").ok()?;
    let channels = s.get::<i32>("channels").ok()?;
    Some((
        u32::try_from(rate).ok()?,
        u16::try_from(channels).unwrap_or(0),
    ))
}

/// Decodes `req.input` into the new WAV `req.out` (both in the working directory).
pub fn decode(req: &DecodeReq) -> Result<Decoded, String> {
    gst::init().map_err(|e| format!("GStreamer could not start: {e}"))?;
    let dir = std::env::current_dir().map_err(|e| e.to_string())?;
    let file = open_plain(&dir, &req.input)?;

    let pipeline = gst::Pipeline::new();
    let src = make("fdsrc")?;
    src.set_property("fd", file.as_raw_fd());
    let decoder = make("decodebin")?;
    let convert = make("audioconvert")?;
    let resample = make("audioresample")?;
    let sink = gst_app::AppSink::builder()
        .caps(
            &gst::Caps::builder("audio/x-raw")
                .field("format", "S16LE")
                .field("layout", "interleaved")
                .field("rate", TRACK_RATE as i32)
                .field("channels", TRACK_CHANNELS as i32)
                .build(),
        )
        .sync(false)
        .max_buffers(64)
        .build();
    pipeline
        .add_many([&src, &decoder, &convert, &resample, sink.upcast_ref()])
        .map_err(|e| e.to_string())?;
    src.link(&decoder).map_err(|e| e.to_string())?;
    gst::Element::link_many([&convert, &resample, sink.upcast_ref()])
        .map_err(|_| "the decode pipeline could not be linked".to_string())?;
    // The first audio stream only; any other stream (a cover picture, a video) is left unlinked and ignored.
    let convert_weak = convert.downgrade();
    decoder.connect_pad_added(move |_, pad| {
        let is_audio = pad
            .current_caps()
            .and_then(|c| c.structure(0).map(|s| s.name().starts_with("audio/")))
            .unwrap_or(false);
        let Some(convert) = convert_weak.upgrade() else {
            return;
        };
        if let Some(sp) = convert.static_pad("sink") {
            if is_audio && !sp.is_linked() {
                let _ = pad.link(&sp);
            }
        }
    });

    let result = pump(&pipeline, &sink, req, &dir);
    let _ = pipeline.set_state(gst::State::Null);
    drop(file);
    result
}

/// Pulls the decoded samples into the WAV. The output is created only once the first sample shows a format this can
/// write, so a file that cannot be read leaves nothing.
fn pump(
    pipeline: &gst::Pipeline,
    sink: &gst_app::AppSink,
    req: &DecodeReq,
    dir: &Path,
) -> Result<Decoded, String> {
    let unreadable = || format!("{} could not be decoded", req.input);
    if pipeline.set_state(gst::State::Playing).is_err() {
        return Err(unreadable());
    }
    let mut wav: Option<(WavWriter, (u32, u16))> = None;
    let mut last = Instant::now();
    loop {
        // Short waits, with the bus checked between them: an error upstream never brings the sink an end of stream.
        if let Some(sample) = sink.try_pull_sample(gst::ClockTime::from_mseconds(100)) {
            last = Instant::now();
            let format = format_of(&sample).ok_or_else(unreadable)?;
            if wav.is_none() {
                let (out, path) = create_new_in(dir, &req.out)
                    .map_err(|e| format!("the output file could not be created: {e}"))?;
                set_partial(path);
                wav = Some((
                    WavWriter::new(out, format.0, format.1, req.seconds)?,
                    format,
                ));
            }
            let (writer, first) = wav.as_mut().expect("set above");
            if *first != format {
                return Err(format!("{} changes format part way through", req.input));
            }
            let buffer = sample.buffer().ok_or_else(unreadable)?;
            let map = buffer.map_readable().map_err(|_| unreadable())?;
            if !writer.push(map.as_slice())? {
                break;
            }
            continue;
        }
        if sink.is_eos() {
            break;
        }
        if bus_error(pipeline).is_some() {
            return Err(unreadable());
        }
        if last.elapsed() > STALL {
            return Err(format!("{} took too long to decode", req.input));
        }
    }
    match wav {
        Some((writer, _)) => writer.finish(),
        None => Err(format!("{} has no sound", req.input)),
    }
}

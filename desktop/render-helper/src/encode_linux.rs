//! Linux MP4: a GStreamer pipeline with the system's own H.264 encoder, fed RGB frames.
//!
//!   appsrc (RGB) → videoconvert → I420, BT.709 → H.264 encoder → h264parse → mp4mux → filesink
//!
//! The encoder is the first of these the system has that starts: `x264enc` (gst-plugins-ugly), `openh264enc`
//! (gst-plugins-bad, or Fedora's Cisco build), `vah264enc` / `vaapih264enc` (hardware, VA-API). The helper ships no H.264
//! encoder of its own. With none installed, `record` fails with a message naming the packages; GIF needs none of this.
//!
//! The file `record` created is written in place (filesink opens it by path), and it is already tracked as partial, so a
//! recording that does not finish leaves nothing.

use crate::record::FrameSink;
use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use std::fs::File;
use std::path::PathBuf;
use std::time::Duration;

const FINISH_WAIT: Duration = Duration::from_secs(120);

/// The encoders tried, in order.
const ENCODERS: [&str; 4] = ["x264enc", "openh264enc", "vah264enc", "vaapih264enc"];

pub const NO_ENCODER: &str =
    "this system has no H.264 video encoder for GStreamer. Install one (Debian/Ubuntu: \
gstreamer1.0-plugins-ugly; Fedora: gstreamer1-plugin-openh264) to record MP4, or record a GIF";

pub struct LinuxMp4 {
    pipeline: gst::Pipeline,
    src: gst_app::AppSrc,
    width: usize,
    height: usize,
    fps: u64,
    finished: bool,
}

fn make(name: &str) -> Result<gst::Element, String> {
    gst::ElementFactory::make(name)
        .build()
        .map_err(|_| format!("the GStreamer element {name} is missing"))
}

/// Sets `name` only when the element has it (encoders differ).
fn set_if(e: &gst::Element, name: &str, value: impl Into<glib::Value>) {
    if e.has_property(name) {
        e.set_property(name, value.into());
    }
}

fn configure(enc: &gst::Element, kind: &str, width: u32, height: u32, fps: u32) {
    // About width x height x fps x 0.2 bits a second, as on Windows.
    let bps = (width as u64 * height as u64 * fps as u64) / 5;
    let kbps = (bps / 1000).clamp(500, 200_000) as u32;
    match kind {
        "x264enc" => {
            enc.set_property("bitrate", kbps);
            enc.set_property_from_str("speed-preset", "medium");
            enc.set_property("key-int-max", fps * 2);
            // No B-frames, as on Windows and macOS: the first frame stays at time 0, and parts join without reordering.
            enc.set_property("bframes", 0u32);
        }
        "openh264enc" => {
            set_if(enc, "bitrate", (bps.min(u32::MAX as u64)) as u32);
            set_if(enc, "gop-size", fps * 2);
        }
        _ => {
            set_if(enc, "bitrate", kbps);
            set_if(enc, "key-int-max", fps * 2);
            // Set from text, so the value takes whatever integer type the encoder's property has.
            for name in ["b-frames", "max-bframes"] {
                if enc.has_property(name) {
                    enc.set_property_from_str(name, "0");
                }
            }
        }
    }
}

/// The first error on the pipeline's bus, if any, without waiting.
fn bus_error(pipeline: &gst::Pipeline) -> Option<String> {
    let bus = pipeline.bus()?;
    while let Some(msg) = bus.pop_filtered(&[gst::MessageType::Error]) {
        if let gst::MessageView::Error(e) = msg.view() {
            return Some(e.error().message().to_string());
        }
    }
    None
}

fn build(
    path: &std::path::Path,
    kind: &str,
    width: u32,
    height: u32,
    fps: u32,
) -> Result<(gst::Pipeline, gst_app::AppSrc), String> {
    let enc = make(kind)?;
    configure(&enc, kind, width, height, fps);
    let caps = gst::Caps::builder("video/x-raw")
        .field("format", "RGB")
        .field("width", width as i32)
        .field("height", height as i32)
        .field("framerate", gst::Fraction::new(fps as i32, 1))
        .build();
    let src = gst_app::AppSrc::builder()
        .caps(&caps)
        .format(gst::Format::Time)
        .is_live(false)
        .block(true)
        .max_bytes((width as u64 * height as u64 * 3) * 4)
        .build();
    let convert = make("videoconvert")?;
    let yuv = make("capsfilter")?;
    yuv.set_property(
        "caps",
        gst::Caps::builder("video/x-raw")
            .field("format", "I420")
            .field("colorimetry", "bt709")
            .build(),
    );
    let parse = make("h264parse")?;
    let mux = make("mp4mux")?;
    // The index goes first, so the file plays while it downloads (as on Windows and macOS).
    mux.set_property("faststart", true);
    let sink = make("filesink")?;
    sink.set_property("location", path.to_string_lossy().to_string());
    sink.set_property("sync", false);
    let pipeline = gst::Pipeline::new();
    let elements = [src.upcast_ref(), &convert, &yuv, &enc, &parse, &mux, &sink];
    pipeline
        .add_many(elements)
        .map_err(|e| format!("the video pipeline could not be built: {e}"))?;
    gst::Element::link_many(elements)
        .map_err(|_| format!("the video pipeline could not be linked through {kind}"))?;
    if pipeline.set_state(gst::State::Playing).is_err() {
        let why = bus_error(&pipeline).unwrap_or_else(|| format!("{kind} did not start"));
        let _ = pipeline.set_state(gst::State::Null);
        return Err(why);
    }
    Ok((pipeline, src))
}

pub fn open(
    file: File,
    path: PathBuf,
    width: u32,
    height: u32,
    fps: u32,
) -> Result<Box<dyn FrameSink>, String> {
    if !width.is_multiple_of(2) || !height.is_multiple_of(2) {
        return Err("an MP4 needs an even width and height".into());
    }
    gst::init().map_err(|e| format!("GStreamer could not start: {e}"))?;
    // filesink opens the file by its path; the handle `record` created it with is not needed.
    drop(file);
    let mut last = None;
    for kind in ENCODERS {
        if gst::ElementFactory::find(kind).is_none() {
            continue;
        }
        match build(&path, kind, width, height, fps) {
            Ok((pipeline, src)) => {
                return Ok(Box::new(LinuxMp4 {
                    pipeline,
                    src,
                    width: width as usize,
                    height: height as usize,
                    fps: fps as u64,
                    finished: false,
                }))
            }
            Err(e) => last = Some(format!("{kind}: {e}")),
        }
    }
    Err(match last {
        Some(e) => format!("no H.264 encoder on this system could start ({e})"),
        None => NO_ENCODER.to_string(),
    })
}

impl FrameSink for LinuxMp4 {
    fn push(&mut self, index: u64, rgb: &[u8]) -> Result<(), String> {
        if rgb.len() != self.width * self.height * 3 {
            return Err("a frame has the wrong size".into());
        }
        let mut buffer = gst::Buffer::from_mut_slice(rgb.to_vec());
        {
            let b = buffer.get_mut().ok_or("the frame buffer is shared")?;
            let frame_ns = 1_000_000_000u64 / self.fps;
            b.set_pts(gst::ClockTime::from_nseconds(
                index * 1_000_000_000 / self.fps,
            ));
            b.set_duration(gst::ClockTime::from_nseconds(frame_ns));
        }
        if self.src.push_buffer(buffer).is_err() {
            return Err(bus_error(&self.pipeline)
                .unwrap_or_else(|| "the video encoder stopped taking frames".into()));
        }
        match bus_error(&self.pipeline) {
            Some(e) => Err(format!("the video encoder failed: {e}")),
            None => Ok(()),
        }
    }

    fn finish(mut self: Box<Self>) -> Result<(), String> {
        let _ = self.src.end_of_stream();
        let bus = self.pipeline.bus().ok_or("the video pipeline has no bus")?;
        let msg = bus.timed_pop_filtered(
            gst::ClockTime::from_mseconds(FINISH_WAIT.as_millis() as u64),
            &[gst::MessageType::Eos, gst::MessageType::Error],
        );
        let result = match msg {
            Some(m) => match m.view() {
                gst::MessageView::Eos(_) => Ok(()),
                gst::MessageView::Error(e) => Err(format!(
                    "the video could not be finished: {}",
                    e.error().message()
                )),
                _ => Err("the video could not be finished".to_string()),
            },
            None => Err("the video took too long to finish".to_string()),
        };
        self.finished = true;
        let _ = self.pipeline.set_state(gst::State::Null);
        result
    }
}

impl Drop for LinuxMp4 {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.pipeline.set_state(gst::State::Null);
        }
    }
}

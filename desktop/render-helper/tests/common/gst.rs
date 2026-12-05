//! Frames, size and the first and last frame's RGB of an MP4, read with GStreamer (Linux). Same shape as `mf.rs`, so the
//! Windows MP4 tests run here unchanged: `mod.rs` exposes this module under the name `mf` on Linux.
#![cfg(target_os = "linux")]

use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;

pub struct Video {
    pub frames: u32,
    pub width: u32,
    pub height: u32,
    /// RGB of the first and the last frame, rows packed (width x 3 bytes).
    pub first: Vec<u8>,
    pub last: Vec<u8>,
    /// Sample times of every frame, in 100 ns units (as Media Foundation gives them).
    pub times: Vec<i64>,
}

impl Video {
    /// RGB at (x, y) of a frame from `first` or `last`.
    pub fn rgb(&self, rgb: &[u8], x: usize, y: usize) -> [u8; 3] {
        let i = (y * self.width as usize + x) * 3;
        [rgb[i], rgb[i + 1], rgb[i + 2]]
    }
}

pub fn read(path: &std::path::Path) -> Video {
    gst::init().unwrap();
    let pipeline = gst::Pipeline::new();
    let make = |n: &str| {
        gst::ElementFactory::make(n)
            .build()
            .unwrap_or_else(|_| panic!("GStreamer element {n}"))
    };
    let src = make("filesrc");
    src.set_property("location", path.to_string_lossy().to_string());
    let decode = make("decodebin");
    let convert = make("videoconvert");
    let sink = gst_app::AppSink::builder()
        .caps(
            &gst::Caps::builder("video/x-raw")
                .field("format", "RGB")
                .build(),
        )
        .sync(false)
        .build();
    pipeline
        .add_many([&src, &decode, &convert, sink.upcast_ref()])
        .unwrap();
    src.link(&decode).unwrap();
    convert.link(&sink).unwrap();
    let convert_weak = convert.downgrade();
    decode.connect_pad_added(move |_, pad| {
        let Some(convert) = convert_weak.upgrade() else {
            return;
        };
        let sp = convert.static_pad("sink").unwrap();
        if !sp.is_linked() {
            let _ = pad.link(&sp);
        }
    });
    pipeline
        .set_state(gst::State::Playing)
        .expect("the MP4 opens");

    let (mut frames, mut width, mut height) = (0u32, 0u32, 0u32);
    let (mut first, mut last, mut times) = (Vec::new(), Vec::new(), Vec::new());
    while let Ok(sample) = sink.pull_sample() {
        let caps = sample.caps().expect("caps");
        let s = caps.structure(0).unwrap();
        width = s.get::<i32>("width").unwrap() as u32;
        height = s.get::<i32>("height").unwrap() as u32;
        let buffer = sample.buffer().expect("a buffer");
        times.push(
            buffer
                .pts()
                .map(|t| (t.nseconds() / 100) as i64)
                .unwrap_or(-1),
        );
        let map = buffer.map_readable().unwrap();
        // GStreamer pads each RGB row to 4 bytes.
        let row = width as usize * 3;
        let stride = (row + 3) & !3;
        let mut packed = Vec::with_capacity(row * height as usize);
        for y in 0..height as usize {
            packed.extend_from_slice(&map[y * stride..y * stride + row]);
        }
        if frames == 0 {
            first = packed.clone();
        }
        last = packed;
        frames += 1;
    }
    let _ = pipeline.set_state(gst::State::Null);
    Video {
        frames,
        width,
        height,
        first,
        last,
        times,
    }
}

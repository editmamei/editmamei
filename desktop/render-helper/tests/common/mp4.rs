//! Reads the structure of an MP4 without a decoder, on any platform: the video track's codec, size, sample count and
//! timing, and whether the index (`moov`) comes before the media (`mdat`).

pub struct Mp4 {
    /// The sample entry's type, e.g. "avc1".
    pub codec: String,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub timescale: u32,
    pub duration: u64,
    /// The decode-time steps (`stts`): (sample count, delta in timescale units).
    pub steps: Vec<(u32, u32)>,
    pub moov_first: bool,
}

fn u16_at(b: &[u8], i: usize) -> u32 {
    u16::from_be_bytes([b[i], b[i + 1]]) as u32
}

fn u32_at(b: &[u8], i: usize) -> u32 {
    u32::from_be_bytes(b[i..i + 4].try_into().unwrap())
}

fn u64_at(b: &[u8], i: usize) -> u64 {
    u64::from_be_bytes(b[i..i + 8].try_into().unwrap())
}

/// The boxes directly inside `b`: (type, body).
fn boxes(b: &[u8]) -> Vec<(String, &[u8])> {
    let mut out = Vec::new();
    let mut i = 0;
    while i + 8 <= b.len() {
        let size = u32_at(b, i) as u64;
        let kind = String::from_utf8_lossy(&b[i + 4..i + 8]).into_owned();
        let (header, size) = match size {
            1 => (16, u64_at(b, i + 8)),
            0 => (8, (b.len() - i) as u64),
            n => (8, n),
        };
        let end = (i as u64 + size).min(b.len() as u64) as usize;
        if size < header as u64 {
            break;
        }
        out.push((kind, &b[i + header..end]));
        i = end;
    }
    out
}

fn child<'a>(b: &'a [u8], kind: &str) -> Option<&'a [u8]> {
    boxes(b)
        .into_iter()
        .find(|(k, _)| k == kind)
        .map(|(_, v)| v)
}

fn path<'a>(b: &'a [u8], kinds: &[&str]) -> Option<&'a [u8]> {
    kinds.iter().try_fold(b, |at, k| child(at, k))
}

pub fn read(file: &std::path::Path) -> Mp4 {
    let bytes = std::fs::read(file).unwrap();
    let top = boxes(&bytes);
    let pos = |k: &str| top.iter().position(|(t, _)| t == k);
    assert_eq!(
        top.first().map(|(k, _)| k.as_str()),
        Some("ftyp"),
        "an MP4 starts with ftyp"
    );
    let moov_first = matches!((pos("moov"), pos("mdat")), (Some(m), Some(d)) if m < d);
    let moov = child(&bytes, "moov").expect("a moov box");
    let video = boxes(moov)
        .into_iter()
        .filter(|(k, _)| k == "trak")
        .map(|(_, t)| t)
        .find(|t| path(t, &["mdia", "hdlr"]).is_some_and(|h| &h[8..12] == b"vide"))
        .expect("a video track");
    let mdhd = path(video, &["mdia", "mdhd"]).unwrap();
    let (timescale, duration) = if mdhd[0] == 1 {
        (u32_at(mdhd, 20), u64_at(mdhd, 24))
    } else {
        (u32_at(mdhd, 12), u32_at(mdhd, 16) as u64)
    };
    let stbl = path(video, &["mdia", "minf", "stbl"]).unwrap();
    let stsd = child(stbl, "stsd").unwrap();
    let entry = boxes(&stsd[8..])
        .into_iter()
        .next()
        .expect("a sample entry");
    let codec = entry.0;
    // Visual sample entry: 6 reserved, 2 data reference index, 16 pre-defined/reserved, then width and height.
    let (width, height) = (u16_at(entry.1, 24), u16_at(entry.1, 26));
    let stsz = child(stbl, "stsz").unwrap();
    let frames = u32_at(stsz, 8);
    let stts = child(stbl, "stts").unwrap();
    let steps = (0..u32_at(stts, 4) as usize)
        .map(|n| (u32_at(stts, 8 + n * 8), u32_at(stts, 12 + n * 8)))
        .collect();
    Mp4 {
        codec,
        width,
        height,
        frames,
        timescale,
        duration,
        steps,
        moov_first,
    }
}

/// The sound track, if the MP4 has one: (sample entry type, e.g. "mp4a"; sample rate from the sample entry; seconds).
pub fn sound(file: &std::path::Path) -> Option<(String, u32, f64)> {
    let bytes = std::fs::read(file).unwrap();
    let moov = child(&bytes, "moov")?;
    let trak = boxes(moov)
        .into_iter()
        .filter(|(k, _)| k == "trak")
        .map(|(_, t)| t)
        .find(|t| path(t, &["mdia", "hdlr"]).is_some_and(|h| &h[8..12] == b"soun"))?;
    let mdhd = path(trak, &["mdia", "mdhd"])?;
    let (timescale, duration) = if mdhd[0] == 1 {
        (u32_at(mdhd, 20), u64_at(mdhd, 24))
    } else {
        (u32_at(mdhd, 12), u32_at(mdhd, 16) as u64)
    };
    let stsd = child(path(trak, &["mdia", "minf", "stbl"])?, "stsd")?;
    let (codec, entry) = boxes(&stsd[8..]).into_iter().next()?;
    // Audio sample entry: 6 reserved, 2 data reference index, 8 reserved, 2 channels, 2 sample size, 4 reserved, then the
    // rate as 16.16 fixed point.
    let rate = u32_at(entry, 24) >> 16;
    Some((codec, rate, duration as f64 / timescale.max(1) as f64))
}

//! The `join` op: remuxes the H.264 samples of several `record` outputs, in order, into one new MP4 without re-encoding.
//! It needs no open page. Names follow the same rule as `record`'s `out` (plain names in the working directory), the
//! output is created new, and a failed join deletes its partial file.

#![cfg_attr(target_os = "macos", allow(dead_code))]

use crate::record::{valid_out_name, Format};
use serde_json::Value;

pub const MAX_PARTS: usize = 8;

#[derive(Debug)]
pub struct Req {
    pub parts: Vec<String>,
    pub out: String,
}

pub fn parse(req: &Value) -> Result<Req, String> {
    let list = req["parts"]
        .as_array()
        .ok_or("parts must be a list of file names")?;
    if list.is_empty() || list.len() > MAX_PARTS {
        return Err(format!("parts must hold 1 to {MAX_PARTS} names"));
    }
    let plain = "must be a plain file name (letters, digits, . _ -, at most 64 characters before the extension) ending in .mp4";
    let mut parts = Vec::new();
    for p in list {
        match p.as_str() {
            Some(n) if valid_out_name(n, Format::Mp4) => parts.push(n.to_string()),
            _ => return Err(format!("every part {plain}")),
        }
    }
    let out = req["out"].as_str().ok_or("out is missing")?;
    if !valid_out_name(out, Format::Mp4) {
        return Err(format!("out {plain}"));
    }
    if parts.iter().any(|p| p.eq_ignore_ascii_case(out)) {
        return Err("out must not be one of the parts".into());
    }
    Ok(Req {
        parts,
        out: out.to_string(),
    })
}

/// Where a join's answer goes: called once, on the join's own thread.
pub type Done = Box<dyn FnOnce(Result<Value, String>) + Send>;

/// Joins on its own thread (Media Foundation wants its own COM apartment). Shares the one-at-a-time guard with `record`.
#[cfg(windows)]
pub fn run(req: Req, done: Done) {
    use crate::record::{begin_exclusive, complete, discard_partial, end_exclusive};
    if !begin_exclusive() {
        return done(Err("a recording is already running".into()));
    }
    std::thread::spawn(move || {
        let res = crate::join_win::join(&req.parts, &req.out);
        match &res {
            Ok(_) => complete(),
            Err(_) => discard_partial(),
        }
        end_exclusive();
        done(res.map(|(frames, bytes)| serde_json::json!({"frames": frames, "bytes": bytes})));
    });
}

/// Joins on its own thread, like Windows. Shares the one-at-a-time guard with `record`.
#[cfg(target_os = "linux")]
pub fn run(req: Req, done: Done) {
    use crate::record::{begin_exclusive, complete, discard_partial, end_exclusive};
    if !begin_exclusive() {
        return done(Err("a recording is already running".into()));
    }
    std::thread::spawn(move || {
        let res = crate::join_linux::join(&req.parts, &req.out);
        match &res {
            Ok(_) => complete(),
            Err(_) => discard_partial(),
        }
        end_exclusive();
        done(res.map(|(frames, bytes)| serde_json::json!({"frames": frames, "bytes": bytes})));
    });
}

#[cfg(target_os = "macos")]
pub fn run(_req: Req, done: Done) {
    done(Err("join is not available on macOS yet".into()));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn requests_are_checked() {
        let ok = json!({"parts": ["a.mp4", "b.mp4"], "out": "v.mp4"});
        let r = parse(&ok).unwrap();
        assert_eq!((r.parts.len(), r.out.as_str()), (2, "v.mp4"));
        let with = |k: &str, v: Value| {
            let mut m = ok.clone();
            m[k] = v;
            parse(&m).is_err()
        };
        assert!(with("parts", json!([])));
        assert!(with("parts", json!("a.mp4")));
        assert!(with("parts", json!(["a.mp4", 3])));
        assert!(with("parts", json!(["../a.mp4"])));
        assert!(with("parts", json!(["sub/a.mp4"])));
        assert!(with("parts", json!(["NUL.mp4"])));
        assert!(with("parts", json!(["a.gif"])));
        assert!(with("parts", json!(["a.mp4", "C:\\b.mp4"])));
        assert!(with("out", json!("../v.mp4")));
        assert!(with("out", json!("v.gif")));
        assert!(with("out", json!("con.mp4")));
        assert!(with("out", json!(null)));
        assert!(with("out", json!("A.MP4")), "out must not be a part");
        assert!(with("out", json!("a.mp4")), "out must not be a part");
        let nine: Vec<String> = (0..9).map(|i| format!("p{i}.mp4")).collect();
        assert!(with("parts", json!(nine)));
        let eight: Vec<String> = (0..8).map(|i| format!("p{i}.mp4")).collect();
        assert!(!with("parts", json!(eight)));
        assert!(!with("parts", json!(["one.mp4"])));
    }
}

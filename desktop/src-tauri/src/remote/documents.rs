//! What AI apps call the open photos. The engine names one by its place in the list ("pc:0"), and the places move when a
//! photo closes: with two apps at work, the next edit of one would land on the photo of the other. So each photo gets a
//! number of its own here, never used again, and every id is changed on its way in and out.

use serde_json::{Map, Value};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};

const PREFIX: &str = "pc:";
/// The first numbers are left out: they are places, and an id from before cannot be taken for one.
const FIRST: u32 = 1000;
/// How many kept photos are remembered.
const MAX_KEPT: usize = 50;

/// Where the edits of photos that are closed were kept. Like the numbers, for as long as the app runs: an AI app goes on
/// after remote control was turned off and on.
static KEPT: Mutex<VecDeque<(u32, PathBuf)>> = Mutex::new(VecDeque::new());

/// The edits of this photo are in this file.
pub fn kept(id: u32, file: &Path) {
    let mut all = KEPT.lock().unwrap();
    all.push_back((id, file.into()));
    if all.len() > MAX_KEPT {
        all.pop_front();
    }
}

/// The file that the edits of the photo a call names were kept in.
pub fn kept_in(args: &Map<String, Value>) -> Option<PathBuf> {
    let id = number(args.get("document")?.as_str()?)?;
    let all = KEPT.lock().unwrap();
    all.iter().rev().find(|k| k.0 == id).map(|k| k.1.clone())
}

fn number(document: &str) -> Option<u32> {
    document.strip_prefix(PREFIX)?.parse().ok()
}

/// The numbers of the open photos, in the engine's order.
#[derive(Default)]
pub struct Open {
    ids: Vec<u32>,
}

/// Goes up for as long as the app runs, from somewhere new each time: an id an AI app still has from an earlier day
/// names nothing.
fn next() -> u32 {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    if NEXT.load(Ordering::SeqCst) == 0 {
        let mut b = [0u8; 2];
        let _ = getrandom::fill(&mut b);
        let from = FIRST + u32::from(u16::from_le_bytes(b));
        let _ = NEXT.compare_exchange(0, from, Ordering::SeqCst, Ordering::SeqCst);
    }
    NEXT.fetch_add(1, Ordering::SeqCst)
}

impl Open {
    /// Nothing is open: the engine is a new one.
    pub fn clear(&mut self) {
        self.ids.clear();
    }

    /// Puts the engine's name for the photo in a call's `document`, and says which place it is. With none given, the
    /// one that is open is meant; with several open, the app has to say.
    pub fn aim(&self, args: &mut Map<String, Value>) -> Result<Option<usize>, String> {
        let place = match args.get("document").and_then(Value::as_str) {
            Some(d) => {
                let n = number(d);
                self.ids.iter().position(|id| Some(*id) == n).ok_or(
                    "That photo is not open here any more. status lists what is; open_photo opens it again.",
                )?
            }
            None if self.ids.len() > 1 => {
                return Err(
                    "More than one photo is open here. Say which one with document; status lists them.".into(),
                );
            }
            None if self.ids.is_empty() => return Ok(None),
            None => 0,
        };
        args.insert("document".into(), format!("{PREFIX}{place}").into());
        Ok(Some(place))
    }

    /// After a call: `count` photos are open now, and `closed` is the place of the one it closed. When that does not add
    /// up, every photo gets a new number, so an old id names nothing rather than the wrong photo.
    pub fn settle(&mut self, count: usize, closed: Option<usize>) {
        if let Some(i) = closed.filter(|i| *i < self.ids.len()) {
            self.ids.remove(i);
        }
        if count < self.ids.len() {
            self.ids.clear();
        }
        // New ones go at the end of the engine's list.
        while self.ids.len() < count {
            self.ids.push(next());
        }
    }

    /// The numbers as they are now, to read a result with.
    pub fn names(&self) -> Vec<u32> {
        self.ids.clone()
    }
}

/// Changes the engine's names for photos in a result to the numbers AI apps know.
pub fn rename(v: &mut Value, names: &[u32]) {
    match v {
        Value::String(s) => {
            if let Some(new) = renamed(s, names) {
                *s = new;
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| rename(x, names)),
        Value::Object(o) => {
            for (k, x) in o.iter_mut() {
                // A picture's bytes hold no names, and are long.
                if k != "data" && k != "blob" {
                    rename(x, names);
                }
            }
        }
        _ => {}
    }
}

fn renamed(s: &str, names: &[u32]) -> Option<String> {
    let mut out = String::new();
    let mut rest = s;
    let mut changed = false;
    while let Some(at) = rest.find(PREFIX) {
        let after = &rest[at + PREFIX.len()..];
        let digits = after.bytes().take_while(u8::is_ascii_digit).count();
        // Only as a word of its own.
        let apart = !rest[..at].ends_with(|c: char| c.is_alphanumeric());
        out.push_str(&rest[..at + PREFIX.len()]);
        match after[..digits]
            .parse::<usize>()
            .ok()
            .and_then(|i| names.get(i))
        {
            Some(n) if apart => {
                out.push_str(&n.to_string());
                changed = true;
            }
            _ => out.push_str(&after[..digits]),
        }
        rest = &after[digits..];
    }
    changed.then(|| out + rest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn aimed(o: &Open, args: Value) -> Result<Value, String> {
        let mut a = args.as_object().unwrap().clone();
        o.aim(&mut a)?;
        Ok(a.get("document").cloned().unwrap_or(Value::Null))
    }

    #[test]
    fn a_photo_keeps_its_id_when_another_closes() {
        let mut o = Open::default();
        o.settle(1, None);
        o.settle(2, None);
        let ids = o.names();
        let second = json!({ "document": format!("pc:{}", ids[1]) });
        assert_eq!(aimed(&o, second.clone()).unwrap(), "pc:1");
        o.settle(1, Some(0));
        assert_eq!(aimed(&o, second).unwrap(), "pc:0");
        let first = json!({ "document": format!("pc:{}", ids[0]) });
        assert!(aimed(&o, first).unwrap_err().contains("not open"));
        // A place is never taken for an id.
        assert!(aimed(&o, json!({ "document": "pc:0" })).is_err());
    }

    #[test]
    fn with_several_open_the_app_says_which() {
        let mut o = Open::default();
        assert_eq!(aimed(&o, json!({})).unwrap(), Value::Null);
        o.settle(1, None);
        assert_eq!(aimed(&o, json!({})).unwrap(), "pc:0");
        o.settle(2, None);
        assert!(aimed(&o, json!({})).unwrap_err().contains("which one"));
    }

    #[test]
    fn when_the_count_does_not_add_up_no_old_id_is_good() {
        let mut o = Open::default();
        o.settle(3, None);
        let old = o.names();
        o.settle(2, None);
        assert!(o.names().iter().all(|n| !old.contains(n)));
        o.clear();
        o.settle(1, None);
        assert!(!old.contains(&o.names()[0]));
    }

    #[test]
    fn results_name_photos_by_their_ids() {
        let mut r = json!({
            "content": [{ "type": "text", "text": "Opened pc:1, xpc:0, pc:7 and {\"document\":\"pc:0\"}" }, { "type": "image", "data": "pc:0" }],
            "structuredContent": { "documents": [{ "document": "pc:0" }], "n": 1 },
        });
        rename(&mut r, &[1500, 1501]);
        assert_eq!(
            r["content"][0]["text"],
            "Opened pc:1501, xpc:0, pc:7 and {\"document\":\"pc:1500\"}"
        );
        assert_eq!(r["content"][1]["data"], "pc:0");
        assert_eq!(
            r["structuredContent"]["documents"][0]["document"],
            "pc:1500"
        );
    }
}

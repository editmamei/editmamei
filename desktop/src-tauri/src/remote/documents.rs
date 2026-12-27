//! What AI apps call the open photos: "pc:" and a number of the app's own, never used again, whichever editor is at work.
//! Every id is changed on its way in and out. PhotoCraft names a photo by its place in the list ("pc:0"), and the places
//! move when a photo closes: with two apps at work, the next edit of one would land on the photo of the other. Photoshop
//! has an id for each ("ps:12") that stays, but uses them again after a restart, so nothing that is known of a photo there
//! outlives the Photoshop it was open in.

use serde_json::{Map, Value};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};

use super::policy::EditorApp;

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

/// A photo that an editor has open.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    /// The editor's name for it.
    pub document: String,
    pub name: String,
    /// Photoshop: it has changes that are in no file of its own, whoever made them.
    pub unsaved: bool,
}

/// What an editor has open.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Listed {
    /// Which running Photoshop it is. Empty for PhotoCraft, and when Photoshop is closed.
    pub run: String,
    pub photos: Vec<Found>,
}

/// What Photoshop calls the photos that were opened there through remote control, and which running Photoshop it is.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ours {
    pub run: String,
    pub documents: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Photo {
    /// The number AI apps know it by.
    pub id: u32,
    /// The engine's name for it.
    pub document: String,
    /// It was opened, or made, through remote control. In Photoshop the others are the person's own.
    pub ours: bool,
    /// A checkpoint was set in it before the first edit.
    pub marked: bool,
}

/// The open photos, in the engine's order.
#[derive(Default)]
pub struct Open {
    photos: Vec<Photo>,
    /// The running Photoshop they are open in.
    run: String,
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

fn photo(document: String, ours: bool) -> Photo {
    Photo {
        id: next(),
        document,
        ours,
        marked: false,
    }
}

impl Open {
    /// Nothing is open: the engine is a new one.
    pub fn clear(&mut self) {
        self.photos.clear();
    }

    /// Puts the engine's name for the photo in a call's `document`, and says which place it is. With none given, the
    /// one that is open is meant; with several open, or one that the person opened, the app has to say.
    pub fn aim(&self, args: &mut Map<String, Value>) -> Result<Option<usize>, String> {
        let place = match args.get("document").and_then(Value::as_str) {
            Some(d) => {
                let n = number(d);
                self.photos.iter().position(|p| Some(p.id) == n).ok_or(
                    "That photo is not open here any more. status lists what is; open_photo opens it again.",
                )?
            }
            None if self.photos.len() > 1 => {
                return Err(
                    "More than one photo is open here. Say which one with document; status lists them.".into(),
                );
            }
            None if self.photos.is_empty() => return Ok(None),
            None if !self.photos[0].ours => {
                return Err(
                    "The photo that is open there was opened by the person. Say with document that you mean it; status lists it. open_photo opens another.".into(),
                );
            }
            None => 0,
        };
        args.insert(
            "document".into(),
            self.photos[place].document.clone().into(),
        );
        Ok(Some(place))
    }

    /// Puts the engine's name in the field that names a second open photo, before `aim`. With no `document`, the photo
    /// the call is about is the only other one that is open, unless the person opened that one.
    pub fn aim_from(&self, args: &mut Map<String, Value>, field: &str) -> Result<(), String> {
        let Some(d) = args.get(field) else {
            return Ok(());
        };
        let n = d.as_str().and_then(number);
        let from = self.photos.iter().find(|p| Some(p.id) == n).ok_or_else(|| {
            format!("The photo in {field} is not open here any more. status lists what is; open_photo opens it again.")
        })?;
        if !args.contains_key("document") {
            let others: Vec<_> = self.photos.iter().filter(|p| p.id != from.id).collect();
            match others[..] {
                [one] if one.ours => {
                    args.insert("document".into(), format!("{PREFIX}{}", one.id).into());
                }
                _ => {
                    return Err(format!(
                        "Say with document which open photo it goes into; {field} is the one it comes from. status lists them."
                    ));
                }
            }
        }
        args.insert(field.into(), from.document.clone().into());
        Ok(())
    }

    /// Puts the engine's names in a field that gives each place in a layout one of the open photos, or lists several.
    pub fn aim_each(&self, args: &mut Map<String, Value>, field: &str) -> Result<(), String> {
        let photos: Vec<(String, &mut Value)> = match args.get_mut(field) {
            Some(Value::Object(o)) => o.iter_mut().map(|(k, d)| (k.clone(), d)).collect(),
            Some(Value::Array(a)) => {
                let name = |(i, d)| (format!("{field} {}", i + 1), d);
                a.iter_mut().enumerate().map(name).collect()
            }
            _ => return Ok(()),
        };
        for (place, d) in photos {
            let n = d.as_str().and_then(number);
            let found = self.photos.iter().find(|p| Some(p.id) == n).ok_or_else(|| {
                let place: String = place.chars().take(40).collect();
                format!("The photo for \"{place}\" is not open here any more. status lists what is; open_photo opens it again.")
            })?;
            *d = found.document.clone().into();
        }
        Ok(())
    }

    pub fn get(&self, place: usize) -> Option<&Photo> {
        self.photos.get(place)
    }

    /// PhotoCraft, after a call: `count` photos are open now, and `closed` is the place of the one it closed. When that
    /// does not add up, every photo gets a new number, so an old id names nothing rather than the wrong photo.
    pub fn settle(&mut self, count: usize, closed: Option<usize>) {
        if let Some(i) = closed.filter(|i| *i < self.photos.len()) {
            self.photos.remove(i);
        }
        if count < self.photos.len() {
            self.photos.clear();
        }
        // New ones go at the end of the engine's list.
        while self.photos.len() < count {
            self.photos.push(photo(String::new(), true));
        }
        for (place, p) in self.photos.iter_mut().enumerate() {
            p.document = format!("{PREFIX}{place}");
        }
    }

    /// Photoshop: what it has open. `all`: photos that the person opened are in it. The numbers of those that are closed.
    pub fn is_now(&mut self, open: &Listed, all: bool) -> Vec<u32> {
        let before = std::mem::take(&mut self.photos);
        let same = self.run == open.run;
        self.run.clone_from(&open.run);
        for f in &open.photos {
            let known = before.iter().find(|p| same && p.document == f.document);
            let new = || photo(f.document.clone(), !all);
            self.photos.push(known.cloned().unwrap_or_else(new));
        }
        let here = self.ids();
        let gone = before.iter().map(|p| p.id);
        gone.filter(|id| !here.contains(id)).collect()
    }

    /// Photoshop: a call opened or made this photo, or, with `ours` false, found it open. `run`: which Photoshop, when the
    /// answer says it. Its number. One that was there before the call stays whose it was.
    pub fn opened(&mut self, document: &str, ours: bool, run: Option<&str>) -> u32 {
        if let Some(run) = run.filter(|r| *r != self.run) {
            self.photos.clear();
            self.run = run.into();
        }
        if let Some(p) = self.photos.iter().find(|p| p.document == document) {
            return p.id;
        }
        self.photos.push(photo(document.into(), ours));
        self.photos[self.photos.len() - 1].id
    }

    pub fn closed(&mut self, id: u32) {
        self.photos.retain(|p| p.id != id);
    }

    pub fn mark(&mut self, id: u32) {
        if let Some(p) = self.photos.iter_mut().find(|p| p.id == id) {
            p.marked = true;
        }
    }

    /// Only the photos that were opened through remote control are to be reached from now on.
    pub fn only_ours(&mut self) {
        self.photos.retain(|p| p.ours);
    }

    /// A checkpoint counts for one stretch of remote control: the person may have worked on the photo since.
    pub fn no_marks(&mut self) {
        self.photos.iter_mut().for_each(|p| p.marked = false);
    }

    /// The engine's names for the photos that were opened through remote control.
    pub fn ours(&self) -> Ours {
        let ours = self.photos.iter().filter(|p| p.ours);
        Ours {
            run: self.run.clone(),
            documents: ours.map(|p| p.document.clone()).collect(),
        }
    }

    /// The numbers as they are now.
    pub fn ids(&self) -> Vec<u32> {
        self.photos.iter().map(|p| p.id).collect()
    }

    /// The engine's names and the numbers as they are now, to read a result with.
    pub fn names(&self) -> Names {
        let name = |p: &Photo| (p.document.clone(), p.id);
        self.photos.iter().map(name).collect()
    }
}

/// The engine's name for each open photo, and its number.
pub type Names = Vec<(String, u32)>;

/// Changes the engine's names for photos in a result to the numbers AI apps know.
pub fn rename(v: &mut Value, names: &Names, editor: EditorApp) {
    match v {
        Value::String(s) => {
            if let Some(new) = renamed(s, names, editor) {
                *s = new;
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| rename(x, names, editor)),
        Value::Object(o) => {
            for (k, x) in o.iter_mut() {
                // A picture's bytes hold no names, and are long.
                if k != "data" && k != "blob" {
                    rename(x, names, editor);
                }
            }
        }
        _ => {}
    }
}

fn renamed(s: &str, names: &Names, editor: EditorApp) -> Option<String> {
    let prefix = editor.prefix();
    let mut out = String::new();
    let mut rest = s;
    let mut changed = false;
    while let Some(at) = rest.find(prefix) {
        let after = &rest[at + prefix.len()..];
        let digits = after.bytes().take_while(u8::is_ascii_digit).count();
        let name = &rest[at..at + prefix.len() + digits];
        // Only as a word of its own.
        let apart = digits > 0 && !rest[..at].ends_with(|c: char| c.is_alphanumeric());
        let known = names.iter().find(|n| n.0 == name).map(|n| n.1);
        // An id of Photoshop's own is of no use to an AI app: one that has no number becomes one that names nothing.
        let new = known.or((editor == EditorApp::Photoshop).then_some(0));
        out.push_str(&rest[..at]);
        match new {
            Some(n) if apart => {
                out.push_str(&format!("{PREFIX}{n}"));
                changed = true;
            }
            _ => out.push_str(name),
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
        let ids = o.ids();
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
        let old = o.ids();
        o.settle(2, None);
        assert!(o.ids().iter().all(|n| !old.contains(n)));
        o.clear();
        o.settle(1, None);
        assert!(!old.contains(&o.ids()[0]));
    }

    #[test]
    fn results_name_photos_by_their_ids() {
        let mut r = json!({
            "content": [{ "type": "text", "text": "Opened pc:1, xpc:0, pc:7 and {\"document\":\"pc:0\"}" }, { "type": "image", "data": "pc:0" }],
            "structuredContent": { "documents": [{ "document": "pc:0" }], "n": 1 },
        });
        let names = vec![("pc:0".to_string(), 1500), ("pc:1".to_string(), 1501)];
        rename(&mut r, &names, EditorApp::Photocraft);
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

    fn list(run: &str, open: &[u32]) -> Listed {
        let one = |id: &u32| Found {
            document: format!("ps:{id}"),
            name: "a.jpg".into(),
            unsaved: false,
        };
        Listed {
            run: run.into(),
            photos: open.iter().map(one).collect(),
        }
    }

    #[test]
    fn a_photo_in_photoshop_keeps_its_number_wherever_it_stands() {
        let mut o = Open::default();
        let a = o.opened("ps:12", true, Some("400"));
        assert_eq!(o.opened("ps:12", false, None), a);
        assert!(o.is_now(&list("400", &[12, 15]), true).is_empty());
        let b = o.ids()[1];
        assert!(o.is_now(&list("400", &[15, 12]), true).is_empty());
        assert_eq!(o.ids(), [b, a]);
        assert_eq!(
            aimed(&o, json!({ "document": format!("pc:{a}") })).unwrap(),
            "ps:12"
        );
        // The one the person opened is not ours. Neither being listed nor being opened once more makes it so.
        assert_eq!(o.opened("ps:15", true, Some("400")), b);
        assert_eq!(
            (o.ours().run, o.ours().documents),
            ("400".into(), vec!["ps:12".into()])
        );
        assert_eq!(o.is_now(&list("400", &[15]), true), [a]);
    }

    #[test]
    fn nothing_known_of_a_photo_outlives_its_photoshop() {
        for (all, ours) in [(true, vec![]), (false, vec!["ps:12".to_string()])] {
            let mut o = Open::default();
            let a = o.opened("ps:12", true, Some("400"));
            o.is_now(&list("400", &[12]), all);
            o.mark(a);
            // Started again: the same id, and another photo.
            assert_eq!(o.is_now(&list("401", &[12]), all), [a]);
            assert_ne!(o.ids(), [a]);
            assert!(!o.get(0).unwrap().marked);
            // Where only ours are listed, the engine has said that it is.
            assert_eq!(o.ours().documents, ours);
        }
        // A call that starts a closed Photoshop.
        let mut o = Open::default();
        let a = o.opened("ps:12", true, Some("400"));
        assert_eq!(o.is_now(&list("", &[]), true), [a]);
        let b = o.opened("ps:12", true, Some("401"));
        assert!(b != a && o.is_now(&list("401", &[12]), true).is_empty());
        assert_eq!(o.ours().documents, ["ps:12"]);
    }

    #[test]
    fn a_photo_of_the_persons_is_never_meant_by_leaving_it_out() {
        let mut o = Open::default();
        o.is_now(&list("400", &[15]), true);
        assert!(
            aimed(&o, json!({}))
                .unwrap_err()
                .contains("opened by the person")
        );
        let id = o.ids()[0];
        assert!(aimed(&o, json!({ "document": format!("pc:{id}") })).is_ok());
        o.is_now(&list("400", &[]), true);
        o.opened("ps:16", true, Some("400"));
        assert_eq!(aimed(&o, json!({})).unwrap(), "ps:16");
    }

    #[test]
    fn a_second_photo_leaves_the_other_as_the_one_meant() {
        let mut o = Open::default();
        let a = o.opened("ps:1", true, Some("400"));
        let b = o.opened("ps:2", true, Some("400"));
        let from = |o: &Open, id: u32, more: Value| {
            let mut args = more.as_object().unwrap().clone();
            args.insert("from_document".into(), format!("pc:{id}").into());
            o.aim_from(&mut args, "from_document")?;
            o.aim(&mut args)?;
            Ok::<_, String>(Value::Object(args))
        };
        let both = json!({ "from_document": "ps:1", "document": "ps:2" });
        assert_eq!(from(&o, a, json!({})).unwrap(), both);
        let said = json!({ "document": format!("pc:{b}") });
        assert_eq!(from(&o, a, said).unwrap(), both);
        assert!(from(&o, 0, json!({})).is_err());
        // A third photo, or one that the person opened, has to be named.
        o.opened("ps:3", true, Some("400"));
        assert!(from(&o, a, json!({})).unwrap_err().contains("document"));
        let mut o = Open::default();
        let a = o.opened("ps:1", true, Some("400"));
        assert!(from(&o, a, json!({})).is_err());
        o.opened("ps:2", false, Some("400"));
        assert!(from(&o, a, json!({})).is_err());
        let mut none = Map::new();
        o.aim_from(&mut none, "from_document").unwrap();
        assert!(none.is_empty());
    }

    #[test]
    fn no_id_of_photoshops_own_reaches_an_app() {
        let names = vec![("ps:1".to_string(), 1500), ("ps:12".to_string(), 1501)];
        let mut r = json!([
            "[Photoshop ps:12] steps:3 https://x ps:1, ps:123 \"ps:<id>\"",
            { "document": "ps:1", "other": "pc:0" }
        ]);
        rename(&mut r, &names, EditorApp::Photoshop);
        assert_eq!(
            r[0],
            "[Photoshop pc:1501] steps:3 https://x pc:1500, pc:0 \"ps:<id>\""
        );
        assert_eq!(r[1], json!({ "document": "pc:1500", "other": "pc:0" }));
    }
}

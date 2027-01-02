//! The folder and the account as a model, and what has to be true of them whatever happens to either.

use super::plan::*;
use super::sync::*;
use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

#[derive(Clone, Debug)]
struct F {
    text: String,
    here: bool,
    clean: bool,
    written: u64,
    id: Option<Id>,
}

#[derive(Default, Debug, Clone)]
struct World {
    dirs: BTreeMap<String, Option<Id>>,
    files: BTreeMap<Place, F>,
    photos: BTreeMap<Id, (Photo, String)>,
    trash: BTreeMap<Id, (Photo, String)>,
    albums: BTreeMap<Id, String>,
    n: u64,
    clock: u64,
    room: u64,
    /// The answers of the account from here on: gone after it did what was asked, or before.
    lose: Vec<bool>,
    /// Calls that changed something in the account.
    calls: Vec<String>,
    /// The account does not know what the bytes of the photos are that it is given from here on.
    bare: bool,
    /// Photos whose bytes were read from the account only to know them.
    read: usize,
    /// The account has these on its list and does not give them.
    lost: BTreeSet<Id>,
    /// Files that cannot be marked.
    stuck: BTreeSet<Place>,
    /// Files that another program has open: they cannot go.
    held: BTreeSet<Place>,
    /// What was moved to the Recycle Bin, and whether this computer has none.
    bin: Vec<String>,
    no_bin: bool,
    /// Put in a file right after it was sent, with its old date.
    sneak: Option<String>,
    /// Which storage the account says it is, and whether it took the place of another.
    library: Option<Id>,
    remade: bool,
    /// It gives the list of another one, instead of saying that it is another. From here on it says so to every change.
    blind: bool,
    other: bool,
    /// Photos whose bytes were here and that went without a yes to them, and when.
    went: Vec<(u64, Id)>,
    agreed: BTreeSet<Id>,
    now: u64,
    /// The folder is switched off after so many calls.
    stop_after: Option<usize>,
}

type W = Rc<RefCell<World>>;
struct Pc(W);
struct Net(W);

fn hash(text: &str) -> String {
    format!("h:{text}")
}

impl World {
    fn id(&mut self) -> Id {
        self.n += 1;
        // Not in the order they were made in.
        format!("{:08x}", (self.n as u32).wrapping_mul(2_654_435_761))
    }
    fn tick(&mut self) -> u64 {
        self.clock += 1;
        self.clock
    }
    fn taken(&self, at: &Place) -> bool {
        let low = |p: &Place| {
            (
                p.dir.as_ref().map(|d| d.to_lowercase()),
                p.file.to_lowercase(),
            )
        };
        self.files.keys().any(|k| low(k) == low(at))
            || (at.dir.is_none() && self.dir(&at.file).is_some())
    }
    fn dir(&self, file: &str) -> Option<String> {
        self.dirs
            .keys()
            .find(|d| d.to_lowercase() == file.to_lowercase())
            .cloned()
    }
    fn move_dir(&mut self, from: &str, to: &str) {
        let inside = format!("{from}\\");
        let new = |d: &str| {
            if d == from {
                Some(to.to_string())
            } else {
                d.strip_prefix(&inside).map(|rest| format!("{to}\\{rest}"))
            }
        };
        self.dirs = std::mem::take(&mut self.dirs)
            .into_iter()
            .map(|(d, id)| (new(&d).unwrap_or(d), id))
            .collect();
        self.files = std::mem::take(&mut self.files)
            .into_iter()
            .map(|(mut at, f)| {
                if let Some(to) = at.dir.as_deref().and_then(new) {
                    at.dir = Some(to);
                }
                (at, f)
            })
            .collect();
    }
    // What a person does.
    fn write(&mut self, dir: Option<&str>, file: &str, text: &str) {
        let written = self.tick();
        self.files.insert(
            Place::new(dir, file),
            F {
                text: text.into(),
                here: true,
                clean: false,
                written,
                id: None,
            },
        );
    }
    fn add(&mut self, name: &str, text: &str, albums: &[&Id]) -> Id {
        let id = self.id();
        let p = Photo {
            name: name.into(),
            bytes: text.len() as u64,
            at: 0,
            original: None,
            hash: (!self.bare).then(|| hash(text)),
            albums: albums.iter().map(|a| a.to_string()).collect(),
        };
        self.photos.insert(id.clone(), (p, text.into()));
        id
    }
    /// Not in a hidden folder.
    fn at(&self, id: &str) -> Vec<Place> {
        self.files
            .iter()
            .filter(|(at, f)| f.id.as_deref() == Some(id) && !self.put_away(at))
            .map(|(at, _)| at.clone())
            .collect()
    }
    fn show(&self) -> Vec<String> {
        self.files.keys().map(Place::text).collect()
    }
}

/// Whether the folder itself is a hidden one.
fn is_dot(dir: &str) -> bool {
    dir.rsplit('\\').next().unwrap().starts_with('.')
}

impl World {
    /// The file is in a hidden folder that is no album. One with the mark of an album that is gone is none either.
    fn put_away(&self, at: &Place) -> bool {
        let is_album = |id: &Option<Id>| id.as_ref().is_some_and(|a| self.albums.contains_key(a));
        let no_album = |d: &str| !self.dirs.get(d).is_some_and(is_album);
        at.dir.as_deref().is_some_and(|d| {
            let mut above = d.match_indices('\\').map(|(i, _)| &d[..i]);
            no_album(d) && (is_dot(d) || above.any(|a| is_dot(a) && no_album(a)))
        })
    }
}

impl Here for Pc {
    fn stored(&mut self, _: &Cloud) {}
    fn look(&mut self) -> Result<Disk, String> {
        let w = self.0.borrow();
        let deep = |d: &str| d.contains('\\');
        // As Windows lists them, by name: what is in ".old" comes before "a.jpg".
        let mut files: Vec<(&Place, &F)> = w.files.iter().collect();
        files.sort_by_key(|(at, _)| at.text().to_lowercase());
        Ok(Disk {
            dirs: w
                .dirs
                .iter()
                .map(|(file, id)| Dir {
                    file: file.clone(),
                    deep: deep(file),
                    id: id.clone(),
                    hidden: is_dot(file),
                })
                .collect(),
            files: files
                .into_iter()
                .map(|(at, f)| File {
                    at: at.clone(),
                    deep: at.dir.as_deref().is_some_and(deep),
                    bytes: f.text.len() as u64,
                    written: f.written,
                    id: f.id.clone(),
                    here: f.here,
                    clean: f.clean,
                    steady: false,
                    not: at.file.ends_with(".txt").then_some(Why::Kind),
                    hidden: at.file.starts_with('.'),
                })
                .collect(),
        })
    }
    fn make_dir(&mut self, album: &str, file: &str) -> Result<(), String> {
        let mut w = self.0.borrow_mut();
        let file = w.dir(file).unwrap_or(file.into());
        w.dirs.insert(file, Some(album.into()));
        Ok(())
    }
    fn rename_dir(&mut self, from: &str, to: &str) -> Result<(), String> {
        let mut w = self.0.borrow_mut();
        assert!(
            from.to_lowercase() == to.to_lowercase() || !w.taken(&Place::new(None, to)),
            "{to} is taken"
        );
        w.move_dir(from, to);
        Ok(())
    }
    fn remove_dir(&mut self, file: &str) -> bool {
        let mut w = self.0.borrow_mut();
        let inside = format!("{file}\\");
        let empty = !w.files.keys().any(|k| {
            k.dir
                .as_deref()
                .is_some_and(|d| d == file || d.starts_with(&inside))
        }) && !w.dirs.keys().any(|d| d.starts_with(&inside));
        if empty {
            w.dirs.remove(file);
        }
        empty
    }
    fn create(&mut self, id: &str, at: &Place, bytes: u64, _: i64) -> Result<u64, String> {
        let mut w = self.0.borrow_mut();
        assert!(!w.taken(at), "{} is taken", at.text());
        assert!(
            at.dir.as_ref().is_none_or(|d| w.dirs.contains_key(d)),
            "no folder {:?}",
            at.dir
        );
        let (written, text) = (w.tick(), w.photos.get(id).map(|p| p.1.clone()));
        let text = text.unwrap_or("x".repeat(bytes as usize));
        w.files.insert(
            at.clone(),
            F {
                text,
                here: false,
                clean: true,
                written,
                id: Some(id.into()),
            },
        );
        Ok(written)
    }
    fn rename(&mut self, from: &Place, to: &Place) -> Result<(), String> {
        let mut w = self.0.borrow_mut();
        let mut f = w.files.remove(from).ok_or("gone")?;
        // As Windows does.
        f.clean = false;
        assert!(!w.taken(to), "{} is taken", to.text());
        w.files.insert(to.clone(), f);
        Ok(())
    }
    fn remove(&mut self, at: &Place, was: (u64, u64)) -> Result<bool, String> {
        let mut w = self.0.borrow_mut();
        let f = w.files.get(at).ok_or("gone")?;
        if (f.text.len() as u64, f.written) != was || (f.here && !f.clean) {
            return Err("changed".into());
        }
        if w.held.contains(at) {
            return Err("in use".into());
        }
        // One that stays counts now, and not again when it goes.
        let (id, stays, now) = (f.id.clone(), f.here && w.no_bin, w.now);
        if let Some(id) = id.filter(|id| f.here && !w.agreed.contains(id)) {
            w.went.push((now, id.clone()));
            if stays {
                w.agreed.insert(id);
            }
        }
        let f = &w.files[at];
        if f.here && w.no_bin {
            return Ok(false);
        }
        let f = w.files.remove(at).unwrap();
        if f.here {
            w.bin.push(f.text);
        }
        Ok(true)
    }
    fn bind(
        &mut self,
        id: &str,
        at: &Place,
        was: (u64, u64),
        want: Option<&str>,
    ) -> Result<bool, String> {
        let mut w = self.0.borrow_mut();
        if w.stuck.contains(at) {
            return Err("in use".into());
        }
        let f = w.files.get_mut(at).ok_or("gone")?;
        if (f.text.len() as u64, f.written) != was {
            return Err("changed".into());
        }
        assert_eq!(f.here, want.is_some(), "marked without a look at its bytes");
        if want.is_some_and(|h| h != hash(&f.text)) {
            return Ok(false);
        }
        (f.id, f.clean) = (Some(id.into()), true);
        Ok(true)
    }
    fn hash(&mut self, at: &Place, was: (u64, u64)) -> Option<String> {
        let w = self.0.borrow();
        let f = w
            .files
            .get(at)
            .filter(|f| (f.text.len() as u64, f.written) == was)?;
        assert!(f.here, "a file with nothing in it is read");
        Some(hash(&f.text))
    }
    fn hash_if_clean(&mut self, at: &Place, was: (u64, u64)) -> Option<String> {
        let clean = self.0.borrow().files.get(at)?.clean;
        clean.then(|| self.hash(at, was))?
    }
}

impl Net {
    /// Whether the answer gets lost, and whether that is after the work was done.
    fn does<T>(
        &self,
        what: String,
        f: impl FnOnce(&mut World) -> Result<T, Fail>,
    ) -> Result<T, Fail> {
        let mut w = self.0.borrow_mut();
        if w.other {
            return Err(Fail::Other);
        }
        let lost = || Fail::Later("no answer".into());
        match w.lose.pop() {
            Some(false) => Err(lost()),
            Some(true) => {
                let _ = f(&mut w);
                Err(lost())
            }
            None => {
                w.calls.push(what);
                f(&mut w)
            }
        }
    }
}

const NO: fn() -> Fail = || Fail::No("no".into());

impl There for Net {
    fn look(&mut self, _: bool, who: &Reader) -> Result<Option<Cloud>, Fail> {
        let w = self.0.borrow();
        // As the account does, where it knows of storages at all.
        let other = match who {
            Reader::Of(id) => w.library.as_ref().is_some_and(|l| l != id),
            Reader::New => false,
            Reader::Silent => w.remade,
        };
        if other && !w.blind {
            return Err(Fail::Other);
        }
        Ok(Some(Cloud {
            photos: w
                .photos
                .iter()
                .map(|(id, p)| (id.clone(), p.0.clone()))
                .collect(),
            albums: w.albums.clone(),
            room: w.room,
            library: w.library.clone(),
        }))
    }
    fn send(&mut self, s: Sending) -> Result<Id, Fail> {
        self.does(
            format!("send {} from {}", s.at.text(), s.from.is_some()),
            |w| {
                let f = w.files.get(s.at).cloned().ok_or(Fail::Changed)?;
                if (f.text.len() as u64, f.written) != s.was {
                    return Err(Fail::Changed);
                }
                if s.was.0 > w.room {
                    return Err(Fail::Full);
                }
                let edit = s.from.is_some();
                let same = w.photos.iter().find(|(_, (p, _))| {
                    s.hash.is_some() && p.hash.as_deref() == s.hash && p.original.is_some() == edit
                });
                if let Some((id, _)) = same {
                    return Ok(id.clone());
                }
                // The original of the one it was made from, or that one.
                let original = s.from.map(|from| {
                    let known = w.photos.get(from).or(w.trash.get(from));
                    known
                        .and_then(|(p, _)| p.original.clone())
                        .unwrap_or(from.into())
                });
                let album = s.album.filter(|a| w.albums.contains_key(*a));
                let p = Photo {
                    name: s.at.file.clone(),
                    bytes: s.was.0,
                    at: 0,
                    original,
                    hash: s.hash.map(str::to_string),
                    albums: album.iter().map(|a| a.to_string()).collect(),
                };
                w.photos.insert(s.id.into(), (p, f.text));
                if let Some(text) = w.sneak.take() {
                    w.files.get_mut(s.at).unwrap().text = text;
                }
                Ok(s.id.into())
            },
        )
    }
    fn rename(&mut self, id: &str, name: &str) -> Result<String, Fail> {
        self.does(format!("rename {name}"), |w| {
            let p = w.photos.get_mut(id).ok_or_else(NO)?;
            p.0.name = if name.ends_with(".jpg") {
                name.into()
            } else {
                format!("{name}.jpg")
            };
            Ok(p.0.name.clone())
        })
    }
    fn rearrange(&mut self, id: &str, from: Option<&str>, to: Option<&str>) -> Result<(), Fail> {
        self.does("rearrange".into(), |w| {
            if [from, to]
                .iter()
                .flatten()
                .any(|a| !w.albums.contains_key(*a))
            {
                return Err(NO());
            }
            let (p, _) = w.photos.get_mut(id).ok_or_else(NO)?;
            p.albums
                .retain(|a| (from.is_some() || to.is_some()) && Some(a.as_str()) != from);
            if let Some(to) = to.filter(|t| !p.albums.iter().any(|a| a == t)) {
                p.albums.push(to.into());
                p.albums.sort();
            }
            Ok(())
        })
    }
    fn trash(&mut self, ids: &[Id]) -> Result<(), Fail> {
        self.does(format!("trash {}", ids.len()), |w| {
            for id in ids {
                if let Some(p) = w.photos.remove(id) {
                    w.trash.insert(id.clone(), p);
                }
            }
            Ok(())
        })
    }
    fn new_album(&mut self, name: &str) -> Result<(Id, String), Fail> {
        self.does(format!("album {name}"), |w| {
            if w.albums
                .values()
                .any(|a| a.to_lowercase() == name.to_lowercase())
            {
                return Err(NO());
            }
            let id = w.id();
            w.albums.insert(id.clone(), name.into());
            Ok((id, name.into()))
        })
    }
    fn rename_album(&mut self, album: &str, name: &str) -> Result<String, Fail> {
        self.does(format!("rename album {name}"), |w| {
            if w.albums
                .iter()
                .any(|(id, a)| id != album && a.to_lowercase() == name.to_lowercase())
            {
                return Err(NO());
            }
            *w.albums.get_mut(album).ok_or_else(NO)? = name.into();
            Ok(name.into())
        })
    }
    fn drop_album(&mut self, album: &str) -> Result<(), Fail> {
        self.does("drop album".into(), |w| {
            w.albums.remove(album).ok_or_else(NO)?;
            for (p, _) in w.photos.values_mut().chain(w.trash.values_mut()) {
                p.albums.retain(|a| a != album);
            }
            Ok(())
        })
    }
    fn new_id(&mut self) -> Result<Id, Fail> {
        Ok(self.0.borrow_mut().id())
    }
    fn hash(&mut self, id: &str, bytes: u64) -> Result<String, Fail> {
        let mut w = self.0.borrow_mut();
        if w.lose.pop().is_some() {
            return Err(Fail::Later("no answer".into()));
        }
        w.read += 1;
        let p = w.photos.get(id).filter(|_| !w.lost.contains(id));
        let (_, text) = p.ok_or(Fail::Changed)?;
        assert_eq!(text.len() as u64, bytes);
        Ok(hash(text))
    }
    fn stopped(&self) -> bool {
        let w = self.0.borrow();
        w.stop_after.is_some_and(|n| w.calls.len() >= n)
    }
}

struct Rig {
    w: W,
    s: Sync,
    kept: Base,
    /// The app ends before it keeps what need not be kept at once.
    late: bool,
    /// The time, in seconds.
    now: u64,
}

impl Rig {
    fn new() -> Self {
        let w = World {
            room: 1_000_000,
            ..World::default()
        };
        Self {
            w: Rc::new(RefCell::new(w)),
            s: Sync::default(),
            kept: Base::default(),
            late: false,
            now: 1_800_000_000,
        }
    }
    fn w(&self) -> std::cell::RefMut<'_, World> {
        self.w.borrow_mut()
    }
    fn round(&mut self) -> Result<Done, Fail> {
        self.w().now = self.now;
        let (kept, late) = (&mut self.kept, self.late);
        let r = self.s.round(
            &mut Pc(self.w.clone()),
            &mut Net(self.w.clone()),
            true,
            self.now,
            &mut |b, now| {
                if now || !late {
                    *kept = b.clone();
                }
            },
        );
        let w = self.w();
        let day = w.went.iter().filter(|(t, _)| self.now.abs_diff(*t) < DAY);
        let day: BTreeSet<&Id> = day.map(|(_, id)| id).collect();
        assert!(day.len() <= MANY, "{} went without a question", day.len());
        drop(w);
        r
    }
    /// Until nothing more happens. The question it ends with, if there is one.
    fn settle(&mut self) -> Done {
        let mut asked: Vec<(Id, Option<String>)> = Vec::new();
        for _ in 0..40 {
            match self.round() {
                Ok(d) => {
                    if let Some(Ask::Trash(ids) | Ask::Remove(ids)) = &d.ask {
                        let known = &self.s.base.photos;
                        let of = |id: &Id| known.get(id).and_then(|k| k.hash.clone());
                        asked = ids.iter().map(|id| (id.clone(), of(id))).collect();
                    } else {
                        // Without an answer it goes away only for a file that turned out to be an edit.
                        let w = self.w();
                        for (id, was) in asked.drain(..).filter(|(_, was)| was.is_some()) {
                            let same =
                                |f: &F| f.id.as_ref() == Some(&id) && was == Some(hash(&f.text));
                            assert!(!w.files.values().any(same), "{id} is asked no more: {w:#?}");
                        }
                    }
                    if !d.soon {
                        return d;
                    }
                }
                Err(Fail::Later(_)) => {}
                Err(e) => panic!("{e:?}"),
            }
        }
        panic!("it never settles: {:#?}\n{:#?}", self.w, self.s.base)
    }
    /// The app ended at this moment: what was kept is all there is.
    fn restart(&mut self) {
        self.s = Sync::new(self.kept.clone());
    }
    fn answer(&mut self, yes: bool) {
        let to = self.s.question().expect("something is asked");
        self.answer_to(yes, to);
    }
    fn answer_to(&mut self, yes: bool, to: super::Question) {
        if self.s.question() == Some(to) {
            let mut w = self.w();
            let mut open = self.s.base.open.clone();
            if !yes {
                // Of these there is nothing here that could stay.
                let empty: BTreeSet<Id> = (w.files.values().filter(|f| !f.here))
                    .filter_map(|f| f.id.clone())
                    .collect();
                open.retain(|id| empty.contains(id));
            } else if to.kind == super::Kind::Remove {
                w.went.clear();
            }
            w.agreed.extend(open);
        }
        let kept = &mut self.kept;
        self.s.answer(yes, to, &mut |b, _| *kept = b.clone());
    }
    fn show(&self) -> Vec<String> {
        self.w().show()
    }
    /// Photos, photos in the trash, albums.
    fn count(&self) -> (usize, usize, usize) {
        let w = self.w();
        (w.photos.len(), w.trash.len(), w.albums.len())
    }
    fn calls(&self) -> Vec<String> {
        std::mem::take(&mut self.w().calls)
    }

    /// Both sides show the same, each photo once.
    fn agrees(&self) {
        let w = self.w();
        for (id, (p, text)) in &w.photos {
            let mut at = w.at(id);
            // One that was put away and lies too deep since is left alone, and the photo is in its place.
            if at.len() > 1 {
                at.retain(|at| !at.dir.as_deref().is_some_and(|d| d.contains('\\')));
            }
            let deep = |a: &Id| {
                w.dirs
                    .iter()
                    .any(|(d, x)| x.as_ref() == Some(a) && d.contains('\\'))
            };
            // Its folder was moved into another one: until it is back, nothing comes into it.
            let was_in = self.s.base.photos.get(id).and_then(|k| k.dir.as_ref());
            let waits = p.albums.iter().chain(was_in).any(deep);
            if at.is_empty() && waits {
                continue;
            }
            assert_eq!(at.len(), 1, "{} {id} is at {at:?}", p.name);
            let f = &w.files[&at[0]];
            if at[0].dir.as_deref().is_some_and(|d| d.contains('\\')) {
                continue;
            }
            assert_eq!(f.text, *text, "{id}");
            if waits {
                continue;
            }
            let Some(dir) = &at[0].dir else {
                assert!(p.albums.is_empty(), "{id} is in no folder");
                continue;
            };
            if !dir.contains('\\') {
                let album = w.dirs[dir].as_ref().expect("the folder of an album");
                assert!(p.albums.contains(album), "{id} in {dir}");
            }
        }
        for (at, f) in &w.files {
            let away = at.file.ends_with(".txt")
                || at.dir.as_deref().is_some_and(|d| d.contains('\\'))
                || w.put_away(at);
            if !away {
                let id =
                    f.id.as_ref()
                        .unwrap_or_else(|| panic!("{} is no photo", at.text()));
                let known = self.s.base.photos.get(id);
                let stays = w.no_bin && known.is_some_and(|k| k.stays.as_ref() == Some(at));
                assert!(
                    w.photos.contains_key(id) || stays,
                    "{} is a photo that is gone",
                    at.text()
                );
                assert!(f.clean, "{} still waits", at.text());
            }
        }
        for (id, name) in &w.albums {
            assert_eq!(
                w.dirs.values().filter(|d| d.as_ref() == Some(id)).count(),
                1,
                "the folder of {name}"
            );
        }
    }
}

#[test]
fn the_photos_of_the_account_show_up_once_each_in_the_folder_of_their_album() {
    let mut r = Rig::new();
    {
        let mut w = r.w();
        w.albums.insert("a1".into(), "Coast".into());
        w.albums.insert("a2".into(), "Zoo".into());
        let (a, z) = ("a1".to_string(), "a2".to_string());
        w.add("beach.jpg", "one", &[&a, &z]);
        w.add("home.jpg", "two2", &[]);
        w.add("Beach.jpg", "three", &[&a]);
    }
    assert!(r.settle().ask.is_none());
    r.agrees();
    let show = r.show();
    assert_eq!(show.len(), 3, "{show:?}");
    assert!(
        show.contains(&"home.jpg".into()) && show.iter().any(|s| s.ends_with(" (2).jpg")),
        "{show:?}"
    );
    // Nothing of it is on the disk, and nothing was sent back.
    assert!(r.w().files.values().all(|f| !f.here));
    assert_eq!(r.calls(), Vec::<String>::new());
}

#[test]
fn a_file_put_here_is_a_new_photo_in_its_album() {
    let mut r = Rig::new();
    r.w().write(None, "a.jpg", "one");
    r.w().dirs.insert("Coast".into(), None);
    r.w().dirs.insert("Empty".into(), None);
    r.w().write(Some("Coast"), "b.jpg", "two2");
    r.w().write(None, "notes.txt", "x");
    r.w().write(None, ".hidden.jpg", "secret");
    // Seen for the first time: it may still be growing.
    r.round().unwrap();
    assert_eq!(r.calls(), Vec::<String>::new());
    let d = r.settle();
    assert_eq!(d.left, [(Place::new(None, "notes.txt"), Why::Kind)]);
    r.w().files.remove(&Place::new(None, ".hidden.jpg"));
    r.agrees();
    let w = r.w();
    assert_eq!(w.albums.values().collect::<Vec<_>>(), ["Coast"]);
    let b = w.photos.values().find(|p| p.0.name == "b.jpg").unwrap();
    assert_eq!((b.0.albums.len(), &b.0.original), (1, &None));
}

#[test]
fn a_file_that_still_grows_is_not_sent() {
    let mut r = Rig::new();
    for n in 1..6 {
        r.w().write(None, "a.jpg", &"x".repeat(n));
        assert!(r.round().unwrap().soon);
    }
    assert_eq!(r.calls(), Vec::<String>::new());
    r.settle();
    assert_eq!(r.calls(), ["send a.jpg from false"]);
}

#[test]
fn saving_a_photo_again_makes_a_version_and_keeps_the_original() {
    let mut r = Rig::new();
    let id = r.w().add("a.jpg", "one", &[]);
    r.settle();
    let at = Place::new(None, "a.jpg");
    let save = |r: &mut Rig, text: &str, replace: bool| {
        let mut w = r.w();
        let written = w.tick();
        let f = w.files.get_mut(&at).unwrap();
        (f.text, f.here, f.clean, f.written) = (text.into(), true, false, written);
        if replace {
            // Many programs write a new file and put it in the old one's place.
            f.id = None;
        }
        drop(w);
        r.settle();
        r.agrees();
    };
    save(&mut r, "one better", false);
    assert_eq!(r.show(), ["a (original).jpg", "a.jpg"]);
    assert_eq!(
        r.w().files[&Place::new(None, "a (original).jpg")]
            .id
            .as_ref(),
        Some(&id)
    );
    // The next one takes the place of the version before, never of the original.
    for (n, text) in ["one better still", "one best"].iter().enumerate() {
        save(&mut r, text, n == 0);
        let w = r.w();
        assert_eq!((w.photos.len(), w.trash.len()), (2, n + 1));
        assert!(w.photos.contains_key(&id));
        let version = w.photos.values().find(|p| p.1 == *text).unwrap();
        assert_eq!(version.0.original.as_ref(), Some(&id));
    }
    // Written again with the same in it: nothing to do.
    r.calls();
    save(&mut r, "one best", true);
    assert_eq!(r.calls(), Vec::<String>::new());
}

#[test]
fn what_is_deleted_here_goes_to_the_trash_after_two_looks() {
    let mut r = Rig::new();
    let id = r.w().add("a.jpg", "one", &[]);
    r.settle();
    let at = Place::new(None, "a.jpg");
    let f = r.w().files.remove(&at).unwrap();
    assert!(r.round().unwrap().soon);
    // Back again before the second one, as a program does that replaces a file.
    r.w().files.insert(at.clone(), f);
    r.settle();
    assert_eq!(r.w().photos.len(), 1);
    r.w().files.remove(&at);
    r.settle();
    let w = r.w();
    assert!(w.photos.is_empty() && w.trash.contains_key(&id));
}

fn many(r: &mut Rig, n: usize) {
    r.w().albums.insert("a1".into(), "Coast".into());
    for i in 0..n {
        r.w()
            .add(&format!("{i}.jpg"), &format!("text {i}"), &[&"a1".into()]);
    }
    r.settle();
}

#[test]
fn many_photos_gone_here_are_a_question_first() {
    for (n, yes) in [(MANY, true), (MANY + 1, true), (MANY + 1, false)] {
        let mut r = Rig::new();
        many(&mut r, n);
        r.w().files.clear();
        r.w().dirs.clear();
        let d = r.settle();
        if n == MANY {
            let w = r.w();
            assert!(d.ask.is_none() && w.photos.is_empty() && w.albums.is_empty());
            continue;
        }
        let Some(Ask::Trash(ids)) = d.ask else {
            panic!()
        };
        assert_eq!((ids.len(), r.count()), (n, (n, 0, 1)));
        // The question is still there after a restart.
        r.restart();
        assert!(r.settle().ask.is_some());
        r.answer(yes);
        assert!(r.settle().ask.is_none());
        r.agrees();
        assert_eq!(r.count(), if yes { (0, n, 0) } else { (n, 0, 1) });
    }
}

#[test]
fn many_photos_gone_in_the_account_at_once_are_a_question_too() {
    for yes in [true, false] {
        let mut r = Rig::new();
        many(&mut r, 12);
        let kept = Place::new(Some("Coast"), "3.jpg");
        r.w().files.get_mut(&kept).unwrap().here = true;
        let photos = std::mem::take(&mut r.w().photos);
        r.w().trash.extend(photos);
        assert_eq!(
            r.settle()
                .ask
                .map(|a| matches!(a, Ask::Remove(ids) if ids.len() == 12)),
            Some(true)
        );
        assert_eq!(r.w().files.len(), 12);
        r.answer(yes);
        r.settle();
        r.agrees();
        // No: what is on this computer is a photo again. The others were never here.
        assert_eq!(r.show(), if yes { vec![] } else { vec![kept.text()] });
    }
}

#[test]
fn many_of_a_large_folder_gone_in_the_account_are_a_question_as_well() {
    for (n, yes) in [(MANY, true), (MANY + 1, true), (MANY + 1, false)] {
        let mut r = Rig::new();
        many(&mut r, 100);
        r.w().files.values_mut().for_each(|f| f.here = true);
        // One was renamed by a program, and Windows does not say of it that it is unchanged.
        r.w().files.values_mut().next().unwrap().clean = false;
        let gone: Vec<Id> = {
            let w = r.w();
            w.files
                .values()
                .take(n)
                .map(|f| f.id.clone().unwrap())
                .collect()
        };
        for id in &gone {
            r.w().photos.remove(id);
        }
        let d = r.settle();
        if n == MANY {
            assert_eq!((d.ask, r.w().files.len()), (None, 100 - n));
            continue;
        }
        assert!(matches!(d.ask, Some(Ask::Remove(ids)) if ids.len() == n));
        assert_eq!(r.w().files.len(), 100);
        r.answer(yes);
        assert_eq!(r.settle().ask, None);
        r.agrees();
        let left = if yes { 100 - n } else { 100 };
        assert_eq!((r.show().len(), r.count().0), (left, left));
    }
}

/// So many more of the photos are gone in the account.
fn fewer(r: &mut Rig, n: usize) {
    let mut w = r.w();
    let ids: Vec<Id> = w.photos.keys().take(n).cloned().collect();
    ids.iter().for_each(|id| drop(w.photos.remove(id)));
}

#[test]
fn many_photos_gone_in_the_account_a_few_at_a_time_are_a_question_too() {
    for restart in [false, true] {
        for yes in [true, false] {
            let mut r = Rig::new();
            many(&mut r, 30);
            r.w().files.values_mut().for_each(|f| f.here = true);
            fewer(&mut r, MANY);
            assert_eq!(r.settle().ask, None);
            assert_eq!(r.w().files.len(), 20);
            for left in [10, 0] {
                r.now += 60;
                fewer(&mut r, MANY);
                if restart {
                    r.restart();
                }
                let d = r.settle();
                assert!(matches!(d.ask, Some(Ask::Remove(ids)) if ids.len() == 20 - left));
                assert_eq!(r.w().files.len(), 20);
            }
            r.answer(yes);
            assert_eq!(r.settle().ask, None);
            r.agrees();
            assert_eq!(r.w().files.len(), if yes { 0 } else { 20 });
        }
    }
}

#[test]
fn photos_gone_in_the_account_count_for_a_day() {
    // A clock that was set back does not keep them for longer.
    for (later, asks) in [
        (0, true),
        (DAY as i64 - 1, true),
        (DAY as i64, false),
        (1 - DAY as i64, true),
        (-(DAY as i64), false),
    ] {
        let mut r = Rig::new();
        many(&mut r, 30);
        fewer(&mut r, MANY);
        assert_eq!(r.settle().ask, None);
        r.now = r.now.checked_add_signed(later).unwrap();
        fewer(&mut r, 1);
        assert_eq!(r.settle().ask.is_some(), asks, "{later}");
        assert_eq!(r.w().files.len(), if asks { 20 } else { 19 });
    }
}

#[test]
fn a_yes_ends_the_count_and_what_it_was_about_is_not_in_the_next() {
    let mut r = Rig::new();
    many(&mut r, 40);
    fewer(&mut r, MANY);
    r.settle();
    fewer(&mut r, 1);
    assert!(r.settle().ask.is_some());
    r.answer(true);
    assert_eq!(r.settle().ask, None);
    assert!(r.kept.gone.is_empty() && r.kept.open.is_empty());
    fewer(&mut r, MANY);
    assert_eq!(r.settle().ask, None);
    fewer(&mut r, 1);
    assert!(r.settle().ask.is_some());
    // With a no it goes on.
    r.answer(false);
    assert_eq!(r.settle().ask, None);
    fewer(&mut r, 1);
    assert!(r.settle().ask.is_some());
}

#[test]
fn a_question_with_fewer_photos_left_is_still_one() {
    for restart in [false, true] {
        // Gone in the account, and one of them is edited here.
        let mut r = Rig::new();
        many(&mut r, 20);
        r.w().files.values_mut().for_each(|f| f.here = true);
        fewer(&mut r, MANY + 1);
        let Some(Ask::Remove(ids)) = r.settle().ask else {
            panic!()
        };
        let at = r.w().at(&ids[0]).remove(0);
        r.w().write(Some("Coast"), &at.file, "own");
        if restart {
            r.restart();
        }
        let d = r.settle();
        assert!(matches!(d.ask, Some(Ask::Remove(ids)) if ids.len() == MANY));
        assert_eq!(r.w().files.len(), 20);
        r.answer(true);
        assert_eq!(r.settle().ask, None);
        assert_eq!(r.w().files.len(), 20 - MANY);
        r.agrees();

        // Gone here, and one of them is back.
        let mut r = Rig::new();
        many(&mut r, 20);
        let gone: Vec<(Place, F)> = {
            let mut w = r.w();
            let at: Vec<Place> = w.files.keys().take(MANY + 1).cloned().collect();
            at.into_iter()
                .map(|p| (p.clone(), w.files.remove(&p).unwrap()))
                .collect()
        };
        assert!(r.settle().ask.is_some());
        let (at, f) = gone[0].clone();
        r.w().files.insert(at, f);
        if restart {
            r.restart();
        }
        let d = r.settle();
        assert!(matches!(d.ask, Some(Ask::Trash(ids)) if ids.len() == MANY));
        assert_eq!(r.count().0, 20);
        // Either answer is to those that are left.
        for yes in [true, false] {
            let mut r = Rig {
                w: Rc::new(RefCell::new(r.w().clone())),
                s: Sync::new(r.kept.clone()),
                kept: r.kept.clone(),
                ..Rig::new()
            };
            assert!(r.settle().ask.is_some());
            r.answer(yes);
            assert_eq!(r.settle().ask, None);
            r.agrees();
            assert_eq!(r.count().0, if yes { 20 - MANY } else { 20 });
        }
        // All of them are back: there is nothing to ask, and nothing left of the question.
        for (at, f) in gone.into_iter().skip(1) {
            r.w().files.insert(at, f);
        }
        assert_eq!(r.settle().ask, None);
        assert!(r.kept.open.is_empty());
        r.w().files.pop_first();
        assert_eq!(r.settle().ask, None);
        assert_eq!(r.count().0, 19);
    }
}

#[test]
fn an_answer_is_to_what_the_page_shows_and_to_nothing_else() {
    for here_too in [false, true] {
        let mut r = Rig::new();
        many(&mut r, 50);
        fewer(&mut r, MANY + 1);
        assert!(r.settle().ask.is_some());
        let shown = r.s.question().unwrap();
        r.w().write(None, "new.jpg", "new");
        r.round().unwrap();
        // More of them go, and that look fails before it is shown.
        fewer(&mut r, MANY);
        if here_too {
            let mut w = r.w();
            let left: Vec<Id> = w.photos.keys().take(MANY + 1).cloned().collect();
            w.files
                .retain(|_, f| f.id.as_ref().is_none_or(|i| !left.contains(i)));
        }
        let files = r.w().files.len();
        for _ in 0..2 {
            r.w().lose = vec![false; 5];
            assert!(matches!(r.round(), Err(Fail::Later(_))));
        }
        r.w().lose.clear();
        assert_ne!(r.s.question(), Some(shown));
        for yes in [true, false] {
            r.answer_to(yes, shown);
            assert!(r.settle().ask.is_some());
            let trash = r.count().1;
            assert_eq!((r.w().files.len(), trash), (files, 0));
        }
    }
}

#[test]
fn a_yes_is_for_once() {
    let mut r = Rig::new();
    many(&mut r, 30);
    let all = r.w().photos.clone();
    for _ in 0..2 {
        fewer(&mut r, MANY + 1);
        assert!(r.settle().ask.is_some());
        r.answer(true);
        assert_eq!(r.settle().ask, None);
        // The account has them again.
        r.w().photos = all.clone();
        r.settle();
        assert_eq!(r.w().files.len(), 30);
    }
}

#[test]
fn another_storage_is_never_taken_for_one_whose_photos_are_gone() {
    let id = |s: &str| Some(s.to_string());
    // Whether the first storage was known by its id, before another one took its place.
    for known in [true, false] {
        for left in [0, 1, 12] {
            let mut r = Rig::new();
            r.w().library = known.then(|| "l1".into());
            many(&mut r, 12);
            assert_eq!(r.kept.library, known.then(|| "l1".into()));
            r.calls();
            {
                let mut w = r.w();
                (w.library, w.remade) = (id("l2"), true);
                while w.photos.len() > left {
                    w.photos.pop_first();
                }
            }
            for blind in [false, known, false] {
                r.w().blind = blind;
                assert!(matches!(r.round(), Err(Fail::Other)));
                r.restart();
            }
            assert_eq!(r.calls(), Vec::<String>::new());
            assert_eq!(r.w().files.len(), 12);
            assert_eq!(r.kept.photos.len(), 12);
        }
    }
    // Not known by its id, but still the same one: from now on it is known.
    let mut r = Rig::new();
    many(&mut r, 12);
    r.w().library = id("l1");
    r.settle();
    assert_eq!(r.kept.library, id("l1"));
    // It is known and no photo is: what is in the folder was for that one.
    r.kept = Base {
        library: id("l1"),
        ..Base::default()
    };
    r.restart();
    r.w().library = id("l2");
    r.w().photos.clear();
    assert!(matches!(r.round(), Err(Fail::Other)));
    // It says so only when something is to be changed.
    let mut r = Rig::new();
    many(&mut r, 3);
    r.w().other = true;
    r.w().files.pop_first();
    r.round().unwrap();
    assert!(matches!(r.round(), Err(Fail::Other)));
    assert_eq!((r.kept.photos.len(), r.count()), (3, (3, 0, 1)));
    // Neither is known: whichever it is, it is the one.
    let mut r = Rig::new();
    r.w().library = id("l2");
    r.w().remade = true;
    r.w().add("a.jpg", "one", &[]);
    r.settle();
    r.agrees();
    assert_eq!((r.kept.library.clone(), r.show().len()), (id("l2"), 1));
    // An account that stops saying it is still the same one.
    r.w().library = None;
    r.settle();
    assert_eq!(r.kept.library, id("l2"));
}

#[test]
fn what_was_kept_before_storages_had_ids_is_still_read() {
    let old = r#"{"photos":{},"dirs":{},"old":["a"]}"#;
    let base: Base = serde_json::from_str(old).unwrap();
    assert_eq!(base.old.len(), 1);
    assert!(base.library.is_none() && base.gone.is_empty() && base.open.is_empty());
    let new = Base {
        library: Some("l1".into()),
        gone: [("a".into(), 5)].into(),
        open: ["b".into()].into(),
        ..base
    };
    let text = serde_json::to_string(&new).unwrap();
    assert_eq!(serde_json::from_str::<Base>(&text).unwrap(), new);
}

#[test]
fn a_downloaded_photo_that_is_gone_in_the_account_goes_to_the_bin_or_stays() {
    for no_bin in [false, true] {
        let mut r = Rig::new();
        let ids = ["one", "two"].map(|t| r.w().add(&format!("{t}.jpg"), t, &[]));
        r.settle();
        let at = Place::new(None, "one.jpg");
        r.w().files.get_mut(&at).unwrap().here = true;
        r.w().no_bin = no_bin;
        ids.iter().for_each(|id| drop(r.w().photos.remove(id)));
        let d = r.settle();
        // Nothing of the other one is here.
        if !no_bin {
            assert_eq!((r.show().len(), d.left.len()), (0, 0));
            assert_eq!(r.w().bin, ["one"]);
            continue;
        }
        let stays = |r: &Rig, d: Done| {
            assert_eq!(d.left, [(at.clone(), Why::NoBin)]);
            assert_eq!((r.show(), r.calls()), (vec!["one.jpg".into()], vec![]));
        };
        stays(&r, d);
        // Also after a restart it does not go back to the account it was deleted in.
        r.restart();
        let d = r.settle();
        stays(&r, d);
        // Written to since, also by a program that puts the date back, it is a photo of its own.
        {
            let mut w = r.w();
            let f = w.files.get_mut(&at).unwrap();
            (f.text, f.clean) = ("own".into(), false);
        }
        assert_eq!(r.settle().left, []);
        r.agrees();
        assert_eq!(r.calls(), ["send one.jpg from false"]);
    }
    // With a bin again, it goes.
    let mut r = Rig::new();
    let id = r.w().add("one.jpg", "one", &[]);
    r.settle();
    r.w().files.values_mut().for_each(|f| f.here = true);
    r.w().no_bin = true;
    r.w().photos.remove(&id);
    r.settle();
    r.w().no_bin = false;
    assert_eq!(r.settle().left.len(), 1);
    r.s.again();
    r.settle();
    assert_eq!((r.show().len(), r.w().bin.len()), (0, 1));
}

/// The folder is switched off and on again: the files are ordinary ones, and only what was kept tells of them.
fn off_and_on(r: &mut Rig) {
    {
        let mut w = r.w();
        w.files.retain(|_, f| f.here);
        let all = w.files.values_mut();
        all.for_each(|f| (f.id, f.clean) = (None, false));
        w.dirs.values_mut().for_each(|d| *d = None);
    }
    let base = super::still_there(r.kept.clone(), &Pc(r.w.clone()).look().unwrap());
    r.s = Sync::new(base);
}

#[test]
fn what_stays_without_a_bin_never_goes_back_to_the_account() {
    let mut r = Rig::new();
    r.w().no_bin = true;
    r.w().albums.insert("a1".into(), "Coast".into());
    let id = r.w().add("one.jpg", "one", &[&"a1".into()]);
    r.settle();
    r.w().files.values_mut().for_each(|f| f.here = true);
    r.settle();
    r.calls();
    // Its album goes with it.
    let photo = r.w().photos.remove(&id).unwrap();
    r.w().albums.clear();
    let stays = |r: &mut Rig, at: &str| {
        let d = r.settle();
        let left: Vec<_> = d.left.iter().map(|(p, w)| (p.text(), *w)).collect();
        assert_eq!(left, [(at.to_string(), Why::NoBin)]);
        assert_eq!((r.calls(), r.count()), (vec![], (0, 0, 0)));
    };
    stays(&mut r, "Coast\\one.jpg");
    off_and_on(&mut r);
    stays(&mut r, "Coast\\one.jpg");
    r.w().move_dir("Coast", "Old");
    stays(&mut r, "Old\\one.jpg");
    off_and_on(&mut r);
    stays(&mut r, "Old\\one.jpg");
    // Taken out of the trash in the account, it is an ordinary photo again.
    r.w().photos.insert(id.clone(), photo);
    r.w().photos.get_mut(&id).unwrap().0.albums.clear();
    r.settle();
    r.agrees();
    assert_eq!((r.s.base.photos[&id].stays.clone(), r.count().0), (None, 1));
}

#[test]
fn a_photo_that_stayed_is_new_when_the_account_has_it_again_and_its_file_is_deleted() {
    let mut r = Rig::new();
    r.w().no_bin = true;
    let id = r.w().add("one.jpg", "one", &[]);
    r.settle();
    r.w().files.values_mut().for_each(|f| f.here = true);
    let photo = r.w().photos.remove(&id).unwrap();
    assert_eq!(r.settle().left.len(), 1);
    // Both before the folder is looked at again: the file that is deleted was not the account's photo.
    r.w().files.clear();
    r.w().photos.insert(id, photo);
    r.settle();
    r.agrees();
    assert_eq!((r.show().len(), r.calls()), (1, vec![]));
}

#[test]
fn a_photo_that_stays_is_known_by_its_bytes_when_the_account_never_said_what_they_are() {
    let mut r = Rig::new();
    (r.w().no_bin, r.w().bare) = (true, true);
    let id = r.w().add("one.jpg", "one", &[]);
    r.settle();
    r.w().files.values_mut().for_each(|f| f.here = true);
    r.w().photos.remove(&id);
    assert_eq!(r.settle().left.len(), 1);
    off_and_on(&mut r);
    assert_eq!(r.settle().left.len(), 1);
    assert_eq!((r.show().len(), r.calls()), (1, vec![]));
}

#[test]
fn a_yes_to_many_holds_for_those_that_stay_without_a_bin() {
    let mut r = Rig::new();
    many(&mut r, 20);
    r.w().files.values_mut().for_each(|f| f.here = true);
    r.settle();
    r.calls();
    r.w().no_bin = true;
    let gone: Vec<Id> = r.w().photos.keys().take(MANY + 1).cloned().collect();
    r.w().photos.retain(|id, _| !gone.contains(id));
    assert!(matches!(r.settle().ask, Some(Ask::Remove(ids)) if ids.len() == MANY + 1));
    r.answer(true);
    assert_eq!(r.settle().left.len(), MANY + 1);
    r.restart();
    let d = r.settle();
    assert_eq!((d.ask, d.left.len(), r.calls()), (None, MANY + 1, vec![]));
    // They are none of those that go next.
    let next = r.w().photos.keys().next().unwrap().clone();
    r.w().photos.remove(&next);
    let d = r.settle();
    assert_eq!((d.ask, d.left.len()), (None, MANY + 2));
    r.w().no_bin = false;
    r.restart();
    let d = r.settle();
    assert_eq!((d.left.len(), r.show().len()), (0, 20 - MANY - 2));
    r.agrees();
}

#[test]
fn an_edit_that_keeps_the_size_and_the_date_is_an_edit() {
    for (gone, renamed, marked, bare) in [
        (false, false, true),
        (false, true, true),
        (false, false, false),
        (true, false, true),
        (true, false, false),
    ]
    .into_iter()
    .flat_map(|case| [(case, false), (case, true)])
    .map(|((a, b, c), bare)| (a, b, c, bare))
    {
        let mut r = Rig::new();
        r.w().bare = bare;
        let id = r.w().add("a.jpg", "one", &[]);
        r.settle();
        {
            let mut w = r.w();
            let mut f = w.files.remove(&Place::new(None, "a.jpg")).unwrap();
            (f.text, f.here, f.clean) = ("two".into(), true, false);
            if !marked {
                f.id = None;
            }
            let name = if renamed { "b.jpg" } else { "a.jpg" };
            w.files.insert(Place::new(None, name), f);
            if gone {
                let p = w.photos.remove(&id).unwrap();
                w.trash.insert(id.clone(), p);
            }
        }
        r.settle();
        r.agrees();
        let w = r.w();
        let edit = w.photos.values().find(|p| p.1 == "two").unwrap();
        let original = (!gone).then_some(&id);
        assert_eq!(edit.0.original.as_ref(), original, "{gone} {renamed}");
        assert_eq!(w.photos.contains_key(&id), !gone);
    }
}

#[test]
fn a_file_that_only_lost_its_mark_is_not_sent_again() {
    let mut r = Rig::new();
    r.w().add("a.jpg", "one", &[]);
    r.settle();
    r.w().files.values_mut().for_each(|f| f.here = true);
    // The account does not know what a second one with the same bytes is.
    r.w().write(None, "b.jpg", "one");
    r.settle();
    r.calls();
    let renamed = Place::new(None, "c.jpg");
    {
        let mut w = r.w();
        let mut f = w.files.remove(&Place::new(None, "b.jpg")).unwrap();
        f.clean = false;
        w.files.insert(renamed.clone(), f);
        w.files.values_mut().for_each(|f| f.clean = false);
    }
    r.settle();
    r.agrees();
    assert_eq!(r.calls(), ["rename c.jpg"]);
    // Gone in the account, it goes here too.
    let id = r.w().files[&renamed].id.clone().unwrap();
    r.w().files.get_mut(&renamed).unwrap().clean = false;
    r.w().photos.remove(&id);
    r.settle();
    assert_eq!((r.show(), r.calls()), (vec!["a.jpg".into()], vec![]));
}

#[test]
fn a_photo_the_account_has_no_hash_of_is_not_taken_for_an_edit() {
    let unmark = |r: &Rig| r.w().files.values_mut().for_each(|f| f.clean = false);
    for looked in [true, false] {
        let mut r = Rig::new();
        r.w().bare = true;
        let id = r.w().add("a.jpg", "one", &[]);
        r.settle();
        r.w().files.values_mut().for_each(|f| f.here = true);
        if looked {
            // While the file says that it is the photo, its own bytes tell.
            r.settle();
        }
        for _ in 0..2 {
            unmark(&r);
            r.settle();
            r.agrees();
        }
        // Else the account's do, read once.
        assert_eq!((r.calls(), r.w().read), (vec![], usize::from(!looked)));
        // Only its date is another one.
        let written = r.w().tick();
        r.w()
            .files
            .values_mut()
            .for_each(|f| (f.written, f.clean) = (written, false));
        r.settle();
        assert_eq!(r.calls(), Vec::<String>::new());
        // Gone in the account, it goes here and does not come back.
        unmark(&r);
        r.w().photos.remove(&id);
        r.settle();
        assert_eq!((r.show().len(), r.calls()), (0, vec![]));
    }
}

#[test]
fn a_photo_the_account_does_not_give_is_sent_from_here() {
    let mut r = Rig::new();
    r.w().bare = true;
    let id = r.w().add("a.jpg", "one", &[]);
    r.settle();
    r.w().lost.insert(id);
    r.w()
        .files
        .values_mut()
        .for_each(|f| (f.here, f.clean) = (true, false));
    r.settle();
    // Twice before that is so, and once more when it is sent.
    assert_eq!(
        (r.calls(), r.w().read),
        (vec!["send a.jpg from true".into()], 3)
    );
}

#[test]
fn a_file_that_cannot_be_marked_keeps_no_other_from_going() {
    for (n, asks) in [(MANY - 1, false), (MANY, true)] {
        let mut r = Rig::new();
        many(&mut r, 20);
        r.w().files.values_mut().for_each(|f| f.here = true);
        r.settle();
        let at = r.w().files.keys().next().unwrap().clone();
        r.w().stuck.insert(at.clone());
        r.w().files.get_mut(&at).unwrap().clean = false;
        // It and `n` others.
        let gone: Vec<Id> = {
            let w = r.w();
            let ids = w.files.values().map(|f| f.id.clone().unwrap());
            ids.take(n + 1).collect()
        };
        r.w().photos.retain(|id, _| !gone.contains(id));
        let first = r.round().unwrap();
        for _ in 0..3 {
            // It counts, from the first look on.
            assert_eq!(r.round().unwrap().ask, first.ask);
        }
        if asks {
            assert!(matches!(&first.ask, Some(Ask::Remove(ids)) if ids.len() == n + 1));
            assert_eq!(r.show().len(), 20);
            r.answer(true);
            r.round().unwrap();
        }
        assert_eq!(r.show().len(), 20 - n);
        r.w().stuck.clear();
        r.settle();
        r.agrees();
        assert_eq!(r.show().len(), 19 - n);
    }
}

#[test]
fn a_photo_that_cannot_go_is_shown_and_not_tried_all_the_time() {
    for here in [true, false] {
        let mut r = Rig::new();
        let ids = ["one", "two"].map(|t| r.w().add(&format!("{t}.jpg"), t, &[]));
        r.settle();
        let at = Place::new(None, "one.jpg");
        r.w().files.values_mut().for_each(|f| f.here = here);
        r.settle();
        r.w().held.insert(at.clone());
        ids.iter().for_each(|id| drop(r.w().photos.remove(id)));
        // It can be over in a moment.
        for _ in 0..2 {
            let d = r.round().unwrap();
            assert_eq!((d.soon, d.left), (true, vec![]));
        }
        for _ in 0..3 {
            let d = r.round().unwrap();
            assert_eq!((d.soon, d.left), (false, vec![(at.clone(), Why::InUse)]));
            assert_eq!((r.show(), r.calls()), (vec!["one.jpg".into()], vec![]));
        }
        // It goes at the next look after that is over.
        r.w().held.clear();
        let d = r.round().unwrap();
        assert_eq!((d.soon, d.left, r.show().len()), (true, vec![], 0));
        assert_eq!(r.w().bin.len(), if here { 2 } else { 0 });
        assert!(!r.settle().soon);
        // The next one of that name begins anew.
        let id = r.w().add("one.jpg", "one", &[]);
        r.settle();
        r.w().held.insert(at);
        r.w().photos.remove(&id);
        assert!(r.round().unwrap().soon);
    }
}

#[test]
fn what_is_written_while_a_file_is_sent_is_not_lost() {
    let mut r = Rig::new();
    r.w().write(None, "a.jpg", "one");
    r.w().sneak = Some("two".into());
    r.settle();
    r.agrees();
    assert_eq!(texts(&r.w()), ["one", "two"].map(String::from).into());
}

#[test]
fn nothing_more_is_begun_once_it_is_switched_off() {
    let mut r = Rig::new();
    for i in 0..5 {
        r.w().write(None, &format!("{i}.jpg"), &format!("text {i}"));
    }
    r.round().unwrap();
    r.w().stop_after = Some(2);
    assert!(matches!(r.round(), Err(Fail::Stop)));
    assert_eq!(r.calls().len(), 2);
}

#[test]
fn a_photo_changed_here_and_gone_there_is_kept() {
    let mut r = Rig::new();
    let id = r.w().add("a.jpg", "one", &[]);
    r.settle();
    let mut w = r.w();
    let written = w.tick();
    let f = w.files.get_mut(&Place::new(None, "a.jpg")).unwrap();
    (f.text, f.here, f.clean, f.written) = ("mine".into(), true, false, written);
    let p = w.photos.remove(&id).unwrap();
    w.trash.insert(id, p);
    drop(w);
    r.settle();
    r.agrees();
    assert_eq!(
        r.w()
            .photos
            .values()
            .map(|p| p.1.as_str())
            .collect::<Vec<_>>(),
        ["mine"]
    );
}

#[test]
fn names_and_folders_go_both_ways() {
    let mut r = Rig::new();
    r.w().albums.insert("a1".into(), "Coast".into());
    r.w().albums.insert("a2".into(), "Zoo".into());
    let id = r.w().add("a.jpg", "one", &[&"a1".into(), &"a2".into()]);
    r.settle();
    assert_eq!(r.show(), ["Coast\\a.jpg"]);
    let mv = |r: &mut Rig, from: (Option<&str>, &str), to: (Option<&str>, &str)| {
        let f = r.w().files.remove(&Place::new(from.0, from.1)).unwrap();
        r.w().files.insert(Place::new(to.0, to.1), f);
        r.settle();
        r.agrees();
    };
    mv(&mut r, (Some("Coast"), "a.jpg"), (Some("Coast"), "b.jpg"));
    assert_eq!(r.w().photos[&id].0.name, "b.jpg");
    // Out of the one folder and into the other: it stays in the albums it was not taken out of.
    mv(&mut r, (Some("Coast"), "b.jpg"), (Some("Zoo"), "b.jpg"));
    assert_eq!(r.w().photos[&id].0.albums, ["a2"]);
    r.w().photos.get_mut(&id).unwrap().0.albums = vec!["a1".into(), "a2".into()];
    r.settle();
    assert_eq!(r.show(), ["Zoo\\b.jpg"]);
    // Beside the folders: in no album.
    mv(&mut r, (Some("Zoo"), "b.jpg"), (None, "b.jpg"));
    assert!(r.w().photos[&id].0.albums.is_empty());
    r.w().move_dir("Coast", "Seaside");
    r.settle();
    assert_eq!(r.w().albums["a1"], "Seaside");
    {
        let mut w = r.w();
        w.albums.insert("a2".into(), "What? A zoo".into());
        let p = &mut w.photos.get_mut(&id).unwrap().0;
        (p.name, p.albums) = ("c.jpg".into(), vec!["a2".into()]);
    }
    r.settle();
    assert_eq!(r.show(), ["What_ A zoo\\c.jpg"]);
    r.w().albums.clear();
    r.w().photos.get_mut(&id).unwrap().0.albums.clear();
    r.settle();
    assert_eq!(r.show(), ["c.jpg"]);
    assert_eq!(r.w().dirs.len(), 0);
    // Two albums cannot have one name: the folder keeps its own.
    r.w().albums.insert("a3".into(), "One".into());
    r.w().albums.insert("a4".into(), "Two".into());
    r.settle();
    let one = r.w().dirs.remove("One").unwrap();
    let two = r.w().dirs.remove("Two").unwrap();
    r.w().dirs.insert("one".into(), two);
    r.w().dirs.insert("Uno".into(), one);
    r.settle();
    r.agrees();
}

#[test]
fn a_folder_inside_a_folder_is_left_alone_and_nothing_of_it_is_lost() {
    let mut r = Rig::new();
    many(&mut r, 3);
    r.w().dirs.insert("Year".into(), None);
    r.w().write(Some("Year"), "x.jpg", "year");
    r.w().move_dir("Coast", "Year\\Coast");
    let d = r.settle();
    assert_eq!((d.left.len(), r.count()), (3, (4, 0, 2)));
    assert!(d.left.iter().all(|l| l.1 == Why::TooDeep));
    r.w().move_dir("Year\\Coast", "Coast");
    assert_eq!(r.settle().left, []);
    r.agrees();
}

#[test]
fn a_hidden_folder_is_no_album_and_nothing_of_it_goes_to_the_account() {
    let mut r = Rig::new();
    r.w().dirs.insert(".thumbnails".into(), None);
    r.w().dirs.insert(".thumbnails\\256".into(), None);
    r.w().write(Some(".thumbnails"), "a.jpg", "small");
    r.w().write(Some(".thumbnails"), "notes.txt", "x");
    r.w().write(Some(".thumbnails\\256"), "b.jpg", "smaller");
    assert_eq!(r.settle().left, []);
    assert_eq!(r.calls(), Vec::<String>::new());
    // An album of that name in the account gets a folder of its own: nobody said yes to what is in this one.
    let album = r.w().id();
    r.w().albums.insert(album.clone(), ".thumbnails".into());
    let there = r.w().add("c.jpg", "one", &[&album]);
    r.settle();
    assert_eq!(r.calls(), Vec::<String>::new());
    let w = r.w();
    assert_eq!(w.dirs[".thumbnails"], None);
    assert_eq!(w.at(&there), [Place::new(Some(".thumbnails (2)"), "c.jpg")]);
}

/// One photo of the account, moved from the root into a hidden folder that has something of the person's own.
fn moved_away(here: bool) -> (Rig, Id, Place) {
    let mut r = Rig::new();
    let id = r.w().add("a.jpg", "one", &[]);
    r.settle();
    r.w().files.values_mut().for_each(|f| f.here = here);
    r.w().dirs.insert(".old".into(), None);
    r.w().write(Some(".old"), "mine.jpg", "mine");
    let f = r.w().files.remove(&Place::new(None, "a.jpg")).unwrap();
    let at = Place::new(Some(".old"), "a.jpg");
    r.w().files.insert(at.clone(), f);
    (r, id, at)
}

/// The account has the photo and lost none, and the photo is in its place. Nothing was sent.
fn is_whole(r: &mut Rig, id: &str, places: &[&str]) {
    r.settle();
    r.settle();
    r.agrees();
    assert_eq!(r.calls(), Vec::<String>::new());
    let w = r.w();
    assert!(w.photos.contains_key(id) && w.trash.is_empty() && w.albums.is_empty());
    let at: Vec<String> = w.at(id).iter().map(Place::text).collect();
    assert_eq!(at, places);
}

#[test]
fn a_photo_that_is_moved_into_a_hidden_folder_takes_nothing_with_it_and_comes_back() {
    for here in [true, false] {
        let (mut r, id, at) = moved_away(here);
        is_whole(&mut r, &id, &["a.jpg"]);
        assert!(r.w().files.contains_key(&at));
        // Moved out again: there is one of it still.
        let mut f = r.w().files.remove(&at).unwrap();
        f.clean = false;
        r.w().files.insert(Place::new(None, "b.jpg"), f);
        r.settle();
        r.agrees();
        assert!(r.w().photos.contains_key(&id) && r.w().trash.is_empty());
    }
}

#[test]
fn an_edit_in_a_hidden_folder_trashes_no_photo() {
    // Written over, or another file put in its place. After a restart, or when the folder was off for a while.
    for (mark, off) in [(true, 0), (false, 0), (false, 1), (false, 2)] {
        let (mut r, id, at) = moved_away(true);
        r.round().unwrap();
        let written = r.w().tick();
        {
            let mut w = r.w();
            let f = w.files.get_mut(&at).unwrap();
            (f.text, f.clean, f.written) = ("changed".into(), false, written);
            if !mark {
                f.id = None;
            }
        }
        match off {
            1 => r.restart(),
            2 => off_and_on(&mut r),
            _ => {}
        }
        is_whole(&mut r, &id, &["a.jpg"]);
        assert_eq!(r.w().files[&at].text, "changed");
    }
}

#[test]
fn a_new_file_in_the_place_of_a_photo_that_was_put_away_is_no_version_of_it() {
    for off in [false, true] {
        let (mut r, id, at) = moved_away(true);
        r.w().write(None, "a.jpg", "another");
        r.settle();
        if off {
            off_and_on(&mut r);
            r.settle();
        }
        r.agrees();
        let w = r.w();
        assert!(w.trash.is_empty() && w.files.contains_key(&at));
        assert_eq!((w.photos.len(), &*w.photos[&id].1), (2, "one"));
        assert!(w.photos.values().all(|p| p.0.original.is_none()));
    }
}

#[test]
fn a_photo_that_is_gone_in_the_account_leaves_no_empty_file_in_a_hidden_folder() {
    for here in [true, false] {
        let (mut r, id, at) = moved_away(here);
        r.settle();
        r.w().photos.remove(&id);
        r.settle();
        r.settle();
        r.agrees();
        // What is all there is the person's own.
        assert_eq!(r.w().files.contains_key(&at), here);
        assert!(r.w().photos.is_empty() && r.w().bin.is_empty());
        assert_eq!(r.calls(), Vec::<String>::new());
    }
}

#[test]
fn a_photo_that_is_gone_in_the_account_does_not_come_back_from_a_hidden_folder() {
    // The file that was put away has its bytes or not, there is a bin or none, and so many go that it is a question.
    for (away_here, no_bin, more) in [
        (true, false, 0),
        (false, false, 0),
        (true, true, 0),
        (false, true, 0),
        (true, false, 12),
        (false, false, 12),
    ] {
        let (mut r, id, at) = moved_away(away_here);
        r.w().no_bin = no_bin;
        for n in 0..more {
            r.w().add(&format!("p{n}.jpg"), &format!("photo {n}"), &[]);
        }
        r.settle();
        let place = Place::new(None, "a.jpg");
        {
            // The one in its place was opened, and both have the date of the photo.
            let mut w = r.w();
            let written = w.files[&place].written;
            w.files.get_mut(&at).unwrap().written = written;
            let ordinary: Vec<Place> = w
                .files
                .keys()
                .filter(|p| p.dir.is_none())
                .cloned()
                .collect();
            for p in ordinary {
                w.files.get_mut(&p).unwrap().here = true;
            }
        }
        r.settle();
        assert_eq!(r.w().at(&id), std::slice::from_ref(&place));
        r.calls();
        r.w().photos.clear();
        let asked = r.settle().ask.is_some();
        assert_eq!(asked, more > 0);
        assert!(r.w().photos.is_empty() && r.w().files.contains_key(&place) == (asked || no_bin));
        if asked {
            r.answer(true);
        }
        r.settle();
        r.settle();
        let seen = format!("{away_here} {no_bin} {more}");
        assert_eq!(r.calls(), Vec::<String>::new(), "{seen}");
        let w = r.w();
        assert!(w.photos.is_empty(), "{seen}");
        // One with nothing in it waits for the photo's own file: what is known of that must not be forgotten.
        assert_eq!(w.files.contains_key(&at), away_here || no_bin, "{seen}");
        assert_eq!(w.files.contains_key(&place), no_bin, "{seen}");
        assert_eq!(w.bin.len(), if no_bin { 0 } else { more + 1 }, "{seen}");
    }
}

#[test]
fn a_folder_in_a_hidden_one_is_hidden_too_and_a_second_file_that_is_too_deep_is_not_the_photo() {
    let (mut r, id, at) = moved_away(false);
    {
        // The hidden folder has the mark of an album that is gone, and the photo lies in a folder of it.
        let mut w = r.w();
        w.dirs.insert(".old".into(), Some("gone".into()));
        w.dirs.insert(".old\\256".into(), None);
        let f = w.files.remove(&at).unwrap();
        w.files.insert(Place::new(Some(".old\\256"), "a.jpg"), f);
    }
    is_whole(&mut r, &id, &["a.jpg"]);
    // Named like any other now, and before the photo in the order of the folder.
    r.w().dirs.insert("A".into(), None);
    r.w().move_dir(".old\\256", "A\\256");
    r.settle();
    r.settle();
    let w = r.w();
    assert!(w.photos.contains_key(&id) && w.trash.is_empty());
    assert!(w.files.contains_key(&Place::new(None, "a.jpg")));
}

#[test]
fn a_folder_that_is_hidden_no_more_is_like_any_other() {
    let (mut r, id, _) = moved_away(true);
    r.settle();
    r.w().move_dir(".old", "Old");
    r.settle();
    r.agrees();
    let w = r.w();
    assert_eq!(w.albums.values().collect::<Vec<_>>(), ["Old"]);
    assert!(w.photos.contains_key(&id) && w.trash.is_empty());
}

#[test]
fn an_empty_hidden_folder_becomes_the_album_that_it_was_made_for() {
    let mut r = Rig::new();
    r.w().albums.insert("a1".into(), ".old".into());
    // It was made, and the app ended before it was marked.
    r.w().dirs.insert(".old".into(), None);
    r.settle();
    r.agrees();
    assert_eq!(r.w().dirs.keys().collect::<Vec<_>>(), [".old"]);
}

#[test]
fn a_hidden_folder_that_is_an_album_already_stays_one() {
    let mut r = Rig::new();
    r.w().dirs.insert("Old".into(), None);
    r.w().write(Some("Old"), "a.jpg", "one");
    r.settle();
    r.w().move_dir("Old", ".old");
    r.w().write(Some(".old"), "b.jpg", "two2");
    r.settle();
    r.agrees();
    // Also when it lost its mark, as after the folder was off for a while.
    off_and_on(&mut r);
    r.w().write(Some(".old"), "c.jpg", "three");
    r.settle();
    r.agrees();
    let w = r.w();
    assert_eq!(w.albums.values().collect::<Vec<_>>(), [".old"]);
    assert!(w.trash.is_empty() && w.photos.len() == 3);
}

#[test]
fn what_stayed_in_a_hidden_folder_makes_no_album_of_it_when_the_account_has_the_photo_again() {
    // The folder of the album is hidden, or in one that is. The file lost its mark, and was written over or not.
    for (dir, edit) in [
        (".old", true),
        (".old", false),
        (".put\\Coast", true),
        (".put\\Coast", false),
    ] {
        let mut r = Rig::new();
        r.w().no_bin = true;
        r.w().albums.insert("a1".into(), "Coast".into());
        let id = r.w().add("one.jpg", "one", &[&"a1".into()]);
        r.settle();
        {
            let mut w = r.w();
            w.files.values_mut().for_each(|f| f.here = true);
            if dir.contains('\\') {
                w.dirs.insert(".put".into(), None);
            }
            w.move_dir("Coast", dir);
        }
        r.settle();
        // The photo goes in the account, and then its album. The folder is the person's own after that.
        let (mut photo, text) = r.w().photos.remove(&id).unwrap();
        assert_eq!(r.settle().left.len(), 1, "{dir}");
        r.w().albums.clear();
        r.w().write(Some(dir), "mine.jpg", "mine");
        r.settle();
        assert!(r.s.base.dirs.is_empty() && r.s.base.photos[&id].stays.is_some());
        r.calls();
        let at = Place::new(Some(dir), "one.jpg");
        let now = if edit { "changed" } else { "one" };
        if edit {
            save(&r, &at, now);
        }
        r.w().files.get_mut(&at).unwrap().id = None;
        photo.albums.clear();
        r.w().photos.insert(id.clone(), (photo, text));
        is_whole(&mut r, &id, &["one.jpg"]);
        let w = r.w();
        assert_eq!(w.photos.len(), 1, "{dir}");
        assert_eq!(w.files[&at].text, now);
        assert!(w.files.contains_key(&Place::new(Some(dir), "mine.jpg")));
    }
}

#[test]
fn the_question_about_a_hidden_album_that_is_gone_in_the_account_waits_for_an_answer() {
    // The folder of the album is hidden, or in one that is.
    for (dir, yes) in [
        (".old", true),
        (".old", false),
        (".put\\Coast", true),
        (".put\\Coast", false),
    ] {
        let mut r = Rig::new();
        many(&mut r, 12);
        {
            let mut w = r.w();
            if dir.contains('\\') {
                w.dirs.insert(".put".into(), None);
            }
            w.move_dir("Coast", dir);
        }
        r.settle();
        let kept = Place::new(Some(dir), "3.jpg");
        {
            let mut w = r.w();
            let f = w.files.get_mut(&kept).unwrap();
            (f.here, f.clean) = (true, true);
            w.photos.clear();
            w.albums.clear();
        }
        let asks = |d: Done| matches!(d.ask, Some(Ask::Remove(ids)) if ids.len() == 12);
        assert!(asks(r.settle()), "{dir}");
        // Nor does what is saved in there meanwhile go to the account.
        r.w().write(Some(dir), "new.jpg", "mine");
        r.calls();
        for _ in 0..3 {
            assert!(asks(r.settle()), "{dir}");
        }
        r.restart();
        assert!(asks(r.settle()), "{dir}");
        assert_eq!(r.w().files.len(), 13);
        r.answer(yes);
        assert!(r.settle().ask.is_none());
        assert_eq!(r.calls(), Vec::<String>::new());
        let mut left = vec![Place::new(Some(dir), "new.jpg").text()];
        if !yes {
            left.insert(0, kept.text());
        }
        assert_eq!(r.show(), left);
        let w = r.w();
        assert_eq!(w.bin.len(), usize::from(yes));
        assert!(w.photos.is_empty() && r.s.base.dirs.is_empty() && r.s.base.photos.is_empty());
    }
}

/// The album "Coast" is gone in the account with its 12 photos, and the question about them is open. Its folder is ".old" now. The
/// photo "live.jpg" is still in the account: in the album "Zoo", or in none.
fn open_question(in_zoo: bool) -> (Rig, Id) {
    let mut r = Rig::new();
    many(&mut r, 12);
    let zoo = r.w().id();
    r.w().albums.insert(zoo.clone(), "Zoo".into());
    let albums: &[&Id] = if in_zoo { &[&zoo] } else { &[] };
    let id = r.w().add("live.jpg", "live", albums);
    r.settle();
    r.w().move_dir("Coast", ".old");
    r.settle();
    {
        let mut w = r.w();
        w.files.values_mut().for_each(|f| f.here = true);
        w.photos.retain(|i, _| *i == id);
        w.albums.retain(|a, _| *a == zoo);
    }
    assert!(asks(&r.settle()));
    r.calls();
    (r, id)
}

/// The question about the 12 photos is still the same one.
fn asks(d: &Done) -> bool {
    matches!(&d.ask, Some(Ask::Remove(ids)) if ids.len() == 12)
}

/// Moves a file as Windows does.
fn shift(r: &Rig, from: &Place, to: &Place) {
    let mut w = r.w();
    let mut f = w.files.remove(from).unwrap();
    f.clean = false;
    w.files.insert(to.clone(), f);
}

fn save(r: &Rig, at: &Place, text: &str) {
    let mut w = r.w();
    let written = w.tick();
    let f = w.files.get_mut(at).unwrap();
    (f.text, f.clean, f.written) = (text.into(), false, written);
}

#[test]
fn a_photo_moved_into_a_hidden_album_that_a_question_is_about_goes_back_to_its_place() {
    // As it was or with another name; not saved again, saved without a change, or changed.
    for (name, saved, sent) in [
        ("live.jpg", None, None),
        ("new.jpg", None, Some("rename new.jpg")),
        ("live.jpg", Some("live"), None),
        ("new.jpg", Some("live"), Some("rename new.jpg")),
        ("live.jpg", Some("edited"), Some("send live.jpg from true")),
        ("new.jpg", Some("edited"), Some("send new.jpg from true")),
    ] {
        for n in 0..16 {
            let on = |bit: usize| n & bit != 0;
            let (in_zoo, here, yes, restart) = (on(1), on(2), on(4), on(8));
            if saved.is_some() && !here {
                continue;
            }
            let seen = format!("{name} {saved:?} {in_zoo} {here} {yes} {restart}");
            let (mut r, id) = open_question(in_zoo);
            let dir = in_zoo.then_some("Zoo");
            let away = Place::new(Some(".old"), name);
            let place = Place::new(dir, "live.jpg");
            r.w().files.get_mut(&place).unwrap().here = here;
            shift(&r, &place, &away);
            if let Some(text) = saved {
                save(&r, &away, text);
            }
            if restart {
                // The app ends right after the file went back.
                for _ in 0..5 {
                    if r.w().files.contains_key(&away) {
                        r.round().unwrap();
                    }
                }
                assert!(!r.w().files.contains_key(&away), "{seen}");
                r.restart();
            }
            assert!(asks(&r.settle()), "{seen}");
            let sent: Vec<String> = sent
                .iter()
                .map(|s| match (s.strip_prefix("send "), dir) {
                    (Some(rest), Some(d)) => format!("send {d}\\{rest}"),
                    _ => s.to_string(),
                })
                .collect();
            assert_eq!(r.calls(), sent, "{seen}");
            assert!(asks(&r.settle()), "{seen}");
            assert_eq!(r.calls(), Vec::<String>::new(), "{seen}");
            let edit = saved == Some("edited");
            {
                let w = r.w();
                assert!(!w.files.contains_key(&away), "{seen}");
                let f = &w.files[&Place::new(dir, name)];
                assert_eq!(f.id.as_ref() == Some(&id), !edit, "{seen}");
                assert_eq!(f.here, here, "{seen}");
                assert_eq!(w.photos.len(), if edit { 2 } else { 1 }, "{seen}");
                let kept = if edit { "live.jpg" } else { name };
                assert_eq!(w.photos[&id].0.name, kept, "{seen}");
                // An edit is in the album of the photo that it was made from.
                let albums = usize::from(in_zoo);
                assert!(
                    w.photos.values().all(|(p, _)| p.albums.len() == albums),
                    "{seen}"
                );
            }
            r.answer(yes);
            assert!(r.settle().ask.is_none(), "{seen}");
            r.agrees();
            assert!(r.w().trash.is_empty(), "{seen}");
        }
    }
}

#[test]
fn a_photo_that_goes_back_from_a_hidden_album_is_put_over_nothing() {
    for edit in [false, true] {
        let (mut r, id) = open_question(true);
        let place = Place::new(Some("Zoo"), "live.jpg");
        let away = Place::new(Some(".old"), "live.jpg");
        shift(&r, &place, &away);
        if edit {
            save(&r, &away, "edited");
        }
        r.w().write(Some("Zoo"), "live.jpg", "another");
        assert!(asks(&r.settle()));
        r.agrees();
        let w = r.w();
        assert_eq!(w.files[&place].text, "another");
        let back = &w.files[&Place::new(Some("Zoo"), "live (2).jpg")];
        assert_eq!(back.text, if edit { "edited" } else { "live" });
        assert!(w.photos.contains_key(&id) && w.photos.len() == if edit { 3 } else { 2 });
    }
}

#[test]
fn a_photo_in_a_hidden_album_that_has_no_place_to_go_back_to_waits_and_an_edit_of_it_is_kept() {
    for edit in [false, true] {
        let (mut r, id) = open_question(true);
        // The folder of its album is in another one, until it is back.
        r.w().dirs.insert("Year".into(), None);
        r.w().move_dir("Zoo", "Year\\Zoo");
        let away = Place::new(Some(".old"), "live.jpg");
        shift(&r, &Place::new(Some("Year\\Zoo"), "live.jpg"), &away);
        if edit {
            save(&r, &away, "edited");
        }
        assert!(asks(&r.settle()));
        // An edit is kept in the account all the same.
        let sent: &[&str] = if edit {
            &["send .old\\live.jpg from true"]
        } else {
            &[]
        };
        assert_eq!(r.calls(), sent);
        assert!(asks(&r.settle()));
        assert_eq!(r.calls(), Vec::<String>::new());
        let w = r.w();
        assert!(w.photos.contains_key(&id) && w.trash.is_empty());
        let at = if edit {
            Place::new(None, "live.jpg")
        } else {
            away
        };
        assert_eq!(w.files[&at].text, if edit { "edited" } else { "live" });
        assert_eq!(w.photos.len(), if edit { 2 } else { 1 });
    }
}

#[test]
fn an_edit_that_has_no_room_goes_back_from_a_hidden_album_and_waits_in_its_place() {
    let (mut r, id) = open_question(true);
    let place = Place::new(Some("Zoo"), "live.jpg");
    let away = Place::new(Some(".old"), "live.jpg");
    shift(&r, &place, &away);
    save(&r, &away, "edited");
    let room = std::mem::take(&mut r.w().room);
    let d = r.settle();
    assert!(asks(&d));
    assert_eq!(d.left, [(place.clone(), Why::NoRoom)]);
    r.answer(true);
    assert_eq!(r.settle().left, [(place, Why::NoRoom)]);
    r.w().room = room;
    r.s.again();
    assert_eq!(r.settle().left, []);
    r.agrees();
    assert!(r.w().photos.contains_key(&id) && r.w().photos.len() == 2);
}

#[test]
fn an_edit_that_the_account_does_not_take_goes_back_from_a_hidden_album_too() {
    let (mut r, id) = open_question(true);
    // Saved as something that is no photo.
    let away = Place::new(Some(".old"), "live.txt");
    shift(&r, &Place::new(Some("Zoo"), "live.jpg"), &away);
    save(&r, &away, "edited");
    let left = [(Place::new(Some("Zoo"), "live.txt"), Why::Kind)];
    let d = r.settle();
    assert!(asks(&d));
    assert_eq!(d.left, left);
    // It is still told of when the hidden folder is no album any more.
    r.answer(true);
    assert_eq!(r.settle().left, left);
    assert_eq!(r.calls(), Vec::<String>::new());
    assert!(r.w().photos.contains_key(&id) && r.w().trash.is_empty());
}

#[test]
fn a_copy_in_a_hidden_album_that_a_question_is_about_is_not_the_photo() {
    let (mut r, id) = open_question(true);
    let (place, copy) = (
        Place::new(Some("Zoo"), "live.jpg"),
        Place::new(Some(".old"), "live.jpg"),
    );
    // It says too that it is the photo, and comes first in the order of the folder.
    let f = r.w().files[&place].clone();
    r.w().files.insert(copy.clone(), f);
    assert!(asks(&r.settle()));
    let untouched = |r: &Rig| {
        assert_eq!(r.calls(), Vec::<String>::new());
        let w = r.w();
        assert_eq!(w.files[&place].id.as_ref(), Some(&id));
        assert!(w.files.contains_key(&copy) && w.photos.len() == 1);
    };
    untouched(&r);
    r.answer(true);
    r.settle();
    untouched(&r);
    r.agrees();
}

#[test]
fn a_photo_moved_into_an_album_that_waits_for_a_hidden_one_in_it_waits_too() {
    // "Trip" is an album too, gone as well, and stays one until the question about the hidden folder in it has its answer.
    let mut r = Rig::new();
    many(&mut r, 12);
    r.w().dirs.insert("Trip".into(), None);
    r.w().write(Some("Trip"), "t.jpg", "trip");
    let id = r.w().add("live.jpg", "live", &[]);
    r.settle();
    r.w().move_dir("Coast", "Trip\\.old");
    r.settle();
    {
        let mut w = r.w();
        w.files.values_mut().for_each(|f| f.here = true);
        w.photos.retain(|i, _| *i == id);
        w.albums.clear();
    }
    assert!(r.settle().ask.is_some());
    r.calls();
    shift(
        &r,
        &Place::new(None, "live.jpg"),
        &Place::new(Some("Trip"), "live.jpg"),
    );
    assert!(r.settle().ask.is_some());
    assert_eq!(r.calls(), Vec::<String>::new());
    // Another name from the account does not take it out again.
    r.w().photos.get_mut(&id).unwrap().0.name = "named.jpg".into();
    assert!(r.settle().ask.is_some());
    assert_eq!(r.calls(), Vec::<String>::new());
    let to = Place::new(Some("Trip"), "named.jpg");
    assert!(r.w().files.contains_key(&to));
    r.answer(true);
    r.settle();
    r.agrees();
    let w = r.w();
    assert_eq!(w.albums.values().collect::<Vec<_>>(), ["Trip"]);
    assert_eq!(w.photos[&id].0.albums.len(), 1);
    assert!(w.files.contains_key(&to) && w.trash.is_empty());
}

#[test]
fn a_copy_is_a_photo_of_its_own() {
    let mut r = Rig::new();
    r.w().add("a.jpg", "one", &[]);
    r.settle();
    r.w().write(None, "a - Copy.jpg", "one");
    // Two at once, too.
    r.w().write(None, "b.jpg", "bee");
    r.w().write(None, "b - Copy.jpg", "bee");
    let d = r.settle();
    r.agrees();
    assert_eq!((r.w().photos.len(), d.left.len()), (4, 0));
}

#[test]
fn without_room_a_file_waits_and_is_not_sent_again_and_again() {
    let mut r = Rig::new();
    r.w().room = 3;
    r.w().write(None, "a.jpg", "four");
    r.settle();
    assert_eq!(r.settle().left, [(Place::new(None, "a.jpg"), Why::NoRoom)]);
    assert_eq!(r.calls(), Vec::<String>::new());
    r.w().room = 100;
    r.s.again();
    r.settle();
    r.agrees();
}

#[test]
fn what_is_switched_off_and_on_again_finds_its_files() {
    let mut r = Rig::new();
    many(&mut r, 4);
    r.w().write(Some("Coast"), "new.jpg", "new");
    r.settle();
    r.calls();
    // Off: what was only in the account goes from the folder, and the files that stay are ordinary ones.
    let off = |r: &Rig| {
        let mut w = r.w();
        let stays = Place::new(Some("Coast"), "2.jpg");
        w.files.get_mut(&stays).unwrap().here = true;
        w.files.retain(|_, f| f.here);
        w.files.values_mut().for_each(|f| f.id = None);
        w.dirs.values_mut().for_each(|d| *d = None);
    };
    off(&r);
    let base = super::still_there(r.kept.clone(), &Pc(r.w.clone()).look().unwrap());
    r.s = Sync::new(base);
    assert!(r.settle().ask.is_none());
    r.agrees();
    // The same when nothing at all is known any more.
    off(&r);
    r.s = Sync::default();
    r.settle();
    r.agrees();
    assert_eq!((r.count(), r.calls()), ((5, 0, 1), vec![]));
}

#[test]
fn names_fit_windows() {
    for (name, is) in [
        ("beach.jpg", "beach.jpg"),
        ("a/b:c?.jpg", "a_b_c_.jpg"),
        ("CON.jpg", "_CON.jpg"),
        ("com1", "_com1"),
        ("com10.jpg", "com10.jpg"),
        ("Trip. ", "Trip"),
        ("...", "_"),
        ("~$x.jpg", "_~$x.jpg"),
        ("a\u{1}b.jpg", "a_b.jpg"),
        ("Été 港.jpg", "Été 港.jpg"),
    ] {
        assert_eq!(fit(name), is, "{name}");
    }
    let long = fit(&format!("{}.jpeg", "🌊".repeat(300)));
    assert!(long.ends_with("🌊.jpeg") && long.encode_utf16().count() <= 180);
}

struct Dice(u64);
impl Dice {
    fn to(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
    fn of<T: Clone>(&mut self, all: &[T]) -> Option<T> {
        (!all.is_empty()).then(|| all[self.to(all.len())].clone())
    }
}

/// One thing that the person, another device or a program does.
fn something(w: &mut World, d: &mut Dice) {
    const NAMES: [&str; 6] = [
        "a.jpg",
        "A.jpg",
        "b.jpg",
        "a (2).jpg",
        "a (original).jpg",
        "c.png",
    ];
    const DIRS: [&str; 5] = ["Coast", "coast", "Zoo", "New folder", ".old"];
    let files: Vec<Place> = w.files.keys().cloned().collect();
    let dirs: Vec<String> = w.dirs.keys().cloned().collect();
    let photos: Vec<Id> = w.photos.keys().cloned().collect();
    let albums: Vec<Id> = w.albums.keys().cloned().collect();
    let name = NAMES[d.to(NAMES.len())];
    let text = format!("t{}", d.to(12));
    let dir = if d.to(2) == 0 { None } else { d.of(&dirs) };
    match d.to(18) {
        0 | 1 => {
            let at = Place::new(dir.as_deref(), name);
            if !w.taken(&at) {
                w.write(dir.as_deref(), name, &text);
            }
        }
        2 | 3 => {
            // Saved again, in place or by putting another in its place.
            if let Some(at) = d.of(&files) {
                let written = w.tick();
                let f = w.files.get_mut(&at).unwrap();
                (f.text, f.here, f.clean, f.written) = (text, true, false, written);
                if d.to(2) == 0 {
                    f.id = None;
                }
            }
        }
        4 | 5 => {
            if let Some(from) = d.of(&files) {
                let to = Place::new(dir.as_deref(), name);
                if !w.taken(&to) {
                    let mut f = w.files.remove(&from).unwrap();
                    f.clean = false;
                    w.files.insert(to, f);
                }
            }
        }
        6 => {
            if let Some(at) = d.of(&files) {
                w.files.remove(&at);
            }
        }
        7 => {
            // Opened, so that all of it is here.
            if let Some(at) = d.of(&files) {
                w.files.get_mut(&at).unwrap().here = true;
            }
        }
        8 => {
            let name = DIRS[d.to(DIRS.len())];
            if !w.taken(&Place::new(None, name)) {
                w.dirs.insert(name.into(), None);
            }
        }
        9 => {
            let name = DIRS[d.to(DIRS.len())];
            if let Some(from) = d.of(&dirs)
                && !w.taken(&Place::new(None, name))
            {
                w.move_dir(&from, name);
            }
        }
        10 => {
            if let (Some(from), Some(to)) = (d.of(&dirs), d.of(&dirs)) {
                let at = format!("{to}\\{}", from.rsplit('\\').next().unwrap());
                if from != to && !to.starts_with(&format!("{from}\\")) && w.dir(&at).is_none() {
                    w.move_dir(&from, &at);
                }
            }
        }
        11 => {
            if let Some(gone) = d.of(&dirs) {
                let inside = format!("{gone}\\");
                w.dirs.retain(|d, _| *d != gone && !d.starts_with(&inside));
                w.files.retain(|at, _| {
                    !at.dir
                        .as_ref()
                        .is_some_and(|d| *d == gone || d.starts_with(&inside))
                });
            }
        }
        12 => {
            let album = d.of(&albums);
            w.bare = d.to(3) == 0;
            w.add(name, &text, &album.iter().collect::<Vec<_>>());
        }
        13 => {
            if let Some(id) = d.of(&photos) {
                let p = w.photos.remove(&id).unwrap();
                w.trash.insert(id, p);
            } else if let Some((id, p)) = w.trash.pop_first() {
                w.photos.insert(id, p);
            }
        }
        14 => {
            if let Some(id) = d.of(&photos) {
                w.photos.get_mut(&id).unwrap().0.name = name.into();
            }
        }
        15 => {
            if let (Some(id), Some(a)) = (d.of(&photos), d.of(&albums)) {
                let all = &mut w.photos.get_mut(&id).unwrap().0.albums;
                match all.iter().position(|x| *x == a) {
                    Some(i) => drop(all.remove(i)),
                    None => all.push(a),
                }
                all.sort();
            }
        }
        16 => {
            // Written to by a program that puts the date back.
            if let Some(at) = d.of(&files) {
                let f = w.files.get_mut(&at).unwrap();
                if f.text.len() == text.len() {
                    (f.text, f.here, f.clean) = (text, true, false);
                    if d.to(2) == 0 {
                        f.id = None;
                    }
                }
            }
        }
        _ => {
            let name = DIRS[d.to(DIRS.len())];
            let free = !w
                .albums
                .values()
                .any(|a| a.to_lowercase() == name.to_lowercase());
            match (d.of(&albums), d.to(3)) {
                (Some(a), 0) => {
                    w.albums.remove(&a);
                    for (p, _) in w.photos.values_mut().chain(w.trash.values_mut()) {
                        p.albums.retain(|x| *x != a);
                    }
                }
                (Some(a), 1) if free => drop(w.albums.insert(a, name.into())),
                _ if free => {
                    let id = w.id();
                    w.albums.insert(id, name.into());
                }
                _ => {}
            }
        }
    }
}

/// Until nothing is asked any more.
fn answer_all(r: &mut Rig, d: &mut Dice, seed: u64) {
    for _ in 0..20 {
        if r.settle().ask.is_none() {
            return;
        }
        let yes = d.to(2) == 0;
        r.answer(yes);
    }
    panic!("seed {seed}: it never stops asking");
}

/// Everything the account has, its trash included.
fn texts(w: &World) -> BTreeSet<String> {
    w.photos
        .values()
        .chain(w.trash.values())
        .map(|p| p.1.clone())
        .collect()
}

#[test]
fn whatever_happens_both_sides_agree_in_the_end_and_nothing_is_lost() {
    // Which ones, for a longer run: FOLDER_SEEDS=4001-100000.
    let range = std::env::var("FOLDER_SEEDS").ok();
    let (from, to) = range
        .as_deref()
        .and_then(|r| r.split_once('-'))
        .unwrap_or(("1", "4000"));
    for seed in from.parse::<u64>().unwrap()..=to.parse().unwrap() {
        let mut d = Dice(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let mut r = Rig::new();
        if seed % 4 == 0 {
            many(&mut r, 25);
            r.w().files.values_mut().for_each(|f| f.here = true);
        }
        // What goes in the account goes for good, so what was here is all there is.
        let for_good = seed % 3 == 0;
        for _ in 0..3 {
            r.late = d.to(2) == 0;
            r.w().no_bin = d.to(3) == 0;
            for _ in 0..d.to(12) + 1 {
                something(&mut r.w(), &mut d);
                r.now += d.to(20_000) as u64;
                if d.to(6) == 0 {
                    // Several at once are gone in the account.
                    let n = d.to(8);
                    let mut w = r.w();
                    for _ in 0..n {
                        if let Some((id, p)) = w.photos.pop_first()
                            && !for_good
                        {
                            w.trash.insert(id, p);
                        }
                    }
                    drop(w);
                    if d.to(2) == 0 {
                        let _ = r.round();
                    }
                }
                if d.to(3) == 0 {
                    // Answers get lost, and the app ends at any moment.
                    let lose = (0..d.to(3)).map(|_| d.to(2) == 0).collect();
                    r.w().lose = lose;
                    let _ = r.round();
                    r.w().lose.clear();
                }
                if d.to(8) == 0 {
                    r.restart();
                }
            }
            let mut before = texts(&r.w());
            // What someone wrote on this computer, too.
            {
                let w = r.w();
                let wrote = |(at, f): (&Place, &F)| {
                    let deep = at.dir.as_deref().is_some_and(|d| d.contains('\\'));
                    (f.here && !deep && !w.put_away(at)).then(|| f.text.clone())
                };
                before.extend(w.files.iter().filter_map(wrote));
            }
            // What was put away is touched by nobody. A folder that was an album until now is still settled as one.
            let albums: Vec<String> =
                r.s.base
                    .dirs
                    .values()
                    .map(|d| d.file.to_lowercase())
                    .collect();
            let known: BTreeSet<Id> = r.s.base.dirs.keys().cloned().collect();
            let was_album = |w: &World, at: &Place| {
                let dir = at.dir.as_deref().unwrap_or_default();
                let mut all = dir.match_indices('\\').map(|(i, _)| &dir[..i]).chain([dir]);
                all.any(|d| {
                    let says = w.dirs.get(d).and_then(|id| id.as_ref());
                    (d == dir || is_dot(d))
                        && (says.is_some_and(|a| known.contains(a) || w.albums.contains_key(a))
                            || albums.contains(&d.to_lowercase()))
                })
            };
            // One that a yes was given to, or needed none, goes once there is a bin.
            let stays: Vec<Place> =
                r.s.base
                    .photos
                    .values()
                    .filter_map(|k| k.stays.clone())
                    .collect();
            // By name: the folder around it can get another one from the account.
            let put_away = |w: &World| -> Vec<(String, String)> {
                let of = |(at, f): (&Place, &F)| {
                    let away = f.here && w.put_away(at) && !was_album(w, at) && !stays.contains(at);
                    away.then(|| (at.file.clone(), f.text.clone()))
                };
                w.files.iter().filter_map(of).collect()
            };
            let mut may_go = before.clone();
            {
                let w = r.w();
                let in_one =
                    |(at, f): (&Place, &F)| (f.here && was_album(&w, at)).then(|| f.text.clone());
                may_go.extend(w.files.iter().filter_map(in_one));
            }
            let away = put_away(&r.w());
            answer_all(&mut r, &mut d, seed);
            // A file that could not go is tried again when it is asked for, which can be a question too.
            r.s.again();
            answer_all(&mut r, &mut d, seed);
            let seen = format!(
                "seed {seed} {:?}
{:?}
{:?}",
                r.w,
                r.s.base,
                r.kept == r.s.base
            );
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| r.agrees())).is_err() {
                panic!("{seen}");
            }
            r.agrees();
            let after = texts(&r.w());
            let mut all = after.clone();
            if for_good {
                let w = r.w();
                all.extend(w.bin.iter().cloned());
                all.extend(w.files.values().filter(|f| f.here).map(|f| f.text.clone()));
            }
            assert!(before.is_subset(&all), "seed {seed}");
            // Nothing got into the account that was only in a hidden folder.
            assert!(after.is_subset(&may_go), "seed {seed}: {after:?}");
            let mut still: Vec<(String, String)> = {
                let w = r.w();
                let here = w.files.iter().filter(|(_, f)| f.here);
                here.map(|(at, f)| (at.file.clone(), f.text.clone()))
                    .collect()
            };
            for one in away {
                let i = still.iter().position(|x| *x == one);
                still.remove(i.unwrap_or_else(|| panic!("seed {seed}: {one:?} was touched")));
            }
            let w = r.w();
            for (at, f) in &w.files {
                let deep = at.dir.as_deref().is_some_and(|d| d.contains('\\'));
                assert!(
                    deep || w.put_away(at)
                        || (if for_good && f.here { &all } else { &after }).contains(&f.text),
                    "seed {seed}: {}",
                    at.text()
                );
            }
            drop(w);
            // Nothing is done over and over.
            r.calls();
            assert!(r.settle().ask.is_none(), "seed {seed}");
            assert_eq!(r.calls(), Vec::<String>::new(), "seed {seed}");
        }
    }
}

#[test]
fn the_account_is_asked_often_only_while_someone_may_be_waiting() {
    use super::{NEAR, POLL, QUICK, pace};
    use std::time::Duration;
    let second = Duration::from_secs(1);
    assert_eq!(pace(Duration::ZERO), QUICK);
    assert_eq!(pace(NEAR - second), QUICK);
    assert_eq!(pace(NEAR), POLL);
    assert_eq!(pace(Duration::MAX), POLL);
}

#[test]
fn a_yes_to_some_photos_is_none_to_as_many_others() {
    use super::question;
    let ids = |all: [&str; 2]| all.map(str::to_string).to_vec();
    let of = |all: [&str; 2]| question(&Some(Ask::Remove(ids(all))));
    assert_eq!(of(["a", "b"]), of(["b", "a"]));
    assert_ne!(of(["a", "b"]), of(["a", "c"]));
    assert_ne!(of(["a", "b"]), question(&Some(Ask::Trash(ids(["a", "b"])))));
}

#[test]
fn the_folder_stays_one_persons_and_a_no_to_starting_with_windows_is_kept() {
    let mut s = super::Settings {
        on: true,
        user: Some("one".into()),
        ..Default::default()
    };
    assert!(s.is_theirs("one").is_ok() && s.is_theirs("two").is_err());
    s.off(false);
    assert_eq!((s.on, s.login), (false, None));
    s.off(true);
    assert_eq!(s.login, Some(false));
    // Settings that name nobody: what is known of the folder does.
    assert!(super::Settings::default().is_theirs("two").is_ok());
    let kept = || super::Kept {
        user: "one".into(),
        folder: "C:/Photos".into(),
        exe: Some("app.exe".into()),
        ..Default::default()
    };
    let of = |user: &str, root: &str| kept().of(user, std::path::Path::new(root));
    assert!(of("one", "C:/Photos").is_ok_and(|k| k.exe.is_some()));
    assert!(of("two", "C:/Photos").is_err());
    // Another folder: nothing is known of it.
    assert!(of("two", "C:/Else").is_ok_and(|k| k.exe.is_none() && k.user == "two"));
}

#[test]
fn an_earlier_photo_folder_stays_the_one_of_the_person_it_was() {
    use super::{Earlier, Kept, Settings, was_others};
    let root = std::env::temp_dir().join(format!("editmamei-earlier-{}", std::process::id()));
    let (x, y) = (root.join("x"), root.join("y"));
    for dir in [&x, &y] {
        std::fs::create_dir_all(dir).unwrap();
    }
    let kept = |folder: &std::path::Path, user: &str| Kept {
        user: user.into(),
        folder: folder.into(),
        ..Default::default()
    };
    // One person has the first folder, and then another one.
    let mut s = Settings::default().turned_on(&x, "one", &Kept::default());
    s.off(false);
    s.choose(y.clone());
    let mut s = s.turned_on(&y, "one", &kept(&x, "one"));
    s.off(false);
    let s: Settings = serde_json::from_str(&serde_json::to_string(&s).unwrap()).unwrap();
    let last = kept(&y, "one");
    assert!(was_others(&last, &s, &x, "two"));
    assert!(!was_others(&last, &s, &x, "one"));
    assert!(!was_others(&last, &s, &root, "two"));
    // An earlier version kept no list: what it says of its last folders is taken over.
    let old = format!(
        r#"{{"on":false,"folder":{:?},"user":"one","login":null}}"#,
        x
    );
    let mut old: Settings = serde_json::from_str(&old).unwrap();
    old.choose(y.clone());
    assert!(was_others(&Kept::default(), &old, &x, "two"));
    let old = Settings::default().turned_on(&y, "one", &kept(&x, "one"));
    assert!(was_others(&last, &old, &x, "two"));
    // Emptied and then switched on by someone else, it is theirs.
    let mut s = s.turned_on(&x, "two", &last);
    assert!(was_others(&Kept::default(), &s, &x, "one"));
    assert!(!was_others(&Kept::default(), &s, &x, "two"));
    // A folder that is gone is forgotten, and so is the oldest of many.
    std::fs::remove_dir_all(&y).unwrap();
    s.remember(&x, "two");
    assert_eq!(
        s.earlier,
        [Earlier {
            folder: x.clone(),
            user: "two".into()
        }]
    );
    for n in 0..30 {
        let dir = root.join(n.to_string());
        std::fs::create_dir(&dir).unwrap();
        s.remember(&dir, "one");
    }
    assert_eq!(s.earlier.len(), 20);
    assert!(was_others(&Kept::default(), &s, &root.join("29"), "two"));
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_folder_around_or_in_an_earlier_one_of_someone_else_is_not_added() {
    use super::{Earlier, Kept, Settings, to_ask, was_others};
    use std::path::Path;
    let root = std::env::temp_dir().join(format!("editmamei-around-{}", std::process::id()));
    let inner = root.join("Editmamei Photos");
    let album = inner.join("Trip");
    let beside = root.join("Editmamei Photos 2");
    for dir in [&album, &beside] {
        std::fs::create_dir_all(dir).unwrap();
        std::fs::write(dir.join("a.jpg"), "one").unwrap();
    }
    std::fs::write(inner.join("b.jpg"), "two").unwrap();
    // The app made the photo folder of the first person in the one they chose.
    let by_list = Settings {
        earlier: vec![Earlier {
            folder: inner.clone(),
            user: "one".into(),
        }],
        ..Default::default()
    };
    let by_settings = Settings {
        folder: Some(inner.clone()),
        user: Some("one".into()),
        ..Default::default()
    };
    let by_kept = Kept {
        user: "one".into(),
        folder: inner.clone(),
        ..Default::default()
    };
    let (no_kept, no_set) = (Kept::default(), Settings::default());
    for (kept, s) in [
        (&no_kept, &by_list),
        (&no_kept, &by_settings),
        (&by_kept, &no_set),
    ] {
        let ask = |dir: &Path, user: &str| to_ask(dir, false, was_others(kept, s, dir, user), None);
        for dir in [&root, &inner, &album] {
            assert!(ask(dir, "two").is_err());
            assert!(ask(dir, "one").is_ok_and(|f| f.is_some()));
        }
        // One beside it, with a name that begins the same, has nothing of theirs.
        assert!(ask(&beside, "two").is_ok_and(|f| f.is_some()));
    }
    // An empty folder in it has nothing of anyone.
    let empty = inner.join("New");
    std::fs::create_dir(&empty).unwrap();
    let others = was_others(&no_kept, &by_list, &empty, "two");
    assert_eq!(to_ask(&empty, false, others, None), Ok(None));
    // Of two that were photo folders, the last one says whose the photos are.
    let both = |first: (&Path, &str), then: (&Path, &str)| {
        let mut s = Settings::default();
        s.remember(first.0, first.1);
        s.remember(then.0, then.1);
        s
    };
    let s = both((&inner, "one"), (&root, "two"));
    assert!(!was_others(&no_kept, &s, &root, "two"));
    let s = both((&root, "two"), (&inner, "one"));
    assert!(was_others(&no_kept, &s, &root, "two"));
    // With nothing left in it, the folder around it is free.
    std::fs::remove_dir_all(&inner).unwrap();
    std::fs::create_dir(&inner).unwrap();
    assert!(!was_others(&no_kept, &by_list, &root, "two"));
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn what_is_in_a_folder_from_the_account_of_someone_else_is_not_added() {
    use std::path::Path;
    let root = Path::new("C:/Photos");
    let kept = |user: &str| super::Kept {
        user: user.into(),
        folder: root.into(),
        ..Default::default()
    };
    let set = |user: &str| super::Settings {
        folder: Some(root.into()),
        user: Some(user.into()),
        ..Default::default()
    };
    let (no_kept, no_set) = (super::Kept::default(), super::Settings::default());
    assert!(!super::was_others(&no_kept, &no_set, root, "two"));
    assert!(super::was_others(&kept("one"), &no_set, root, "two"));
    assert!(super::was_others(&no_kept, &set("one"), root, "two"));
    assert!(!super::was_others(&kept("two"), &set("two"), root, "two"));
    // One who comes after chooses a folder of their own, and then the first one's again.
    let mut s = set("one");
    s.choose("C:/Pictures".into());
    assert!(!super::was_others(
        &kept("one"),
        &s,
        Path::new("C:/Pictures"),
        "two"
    ));
    s.choose(root.into());
    assert!(super::was_others(&kept("one"), &s, root, "two"));
    // Another folder has nothing to do with it.
    assert!(!super::was_others(
        &kept("one"),
        &set("one"),
        Path::new("C:/Else"),
        "two"
    ));
}

#[test]
fn the_photos_in_a_folder_are_counted_and_a_yes_is_to_those_alone() {
    let root = std::env::temp_dir().join(format!("editmamei-found-{}", std::process::id()));
    std::fs::create_dir_all(root.join("Trip/Deep")).unwrap();
    std::fs::create_dir_all(root.join(".thumbnails")).unwrap();
    let put = |name: &str, n: usize| std::fs::write(root.join(name), vec![1u8; n]).unwrap();
    // None of these goes to an account.
    put("notes.txt", 5);
    put("empty.jpg", 0);
    put(".hidden.jpg", 5);
    put("Trip/Deep/c.jpg", 5);
    put(".thumbnails/a.jpg", 5);
    std::fs::create_dir(root.join("Own")).unwrap();
    put("Own/a.jpg", 7);
    let mark = |sign: &str| {
        let done = std::process::Command::new("attrib")
            .arg(sign)
            .arg(root.join("Own"))
            .status();
        assert!(done.unwrap().success());
    };
    mark("+h");
    assert_eq!(super::found(&root), Ok(None));
    // One with an icon of its own has the mark of the system, and is seen like any other.
    mark("-h");
    mark("+s");
    let own = super::found(&root).unwrap().unwrap();
    assert_eq!((own.photos, own.bytes), (1, 7));
    mark("-s");
    std::fs::remove_dir_all(root.join("Own")).unwrap();
    put("a.jpg", 100);
    put("Trip/b.png", 20);
    let two = super::found(&root).unwrap().unwrap();
    assert_eq!((two.photos, two.bytes), (2, 120));
    assert_eq!(super::found(&root), Ok(Some(two)));
    put("d.jpg", 1);
    let three = super::found(&root).unwrap().unwrap();
    assert_eq!(three.photos, 3);
    assert_ne!(three.of, two.of);
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn no_photo_goes_to_an_account_without_a_yes_to_it() {
    use super::{is_itself, to_ask};
    let root = std::env::temp_dir().join(format!("editmamei-asks-{}", std::process::id()));
    let inner = root.join("Editmamei Photos");
    std::fs::create_dir_all(&inner).unwrap();
    let ask = |dir: &std::path::Path, agreed| to_ask(dir, false, false, agreed).unwrap();
    // Nothing in it, or nothing that would go.
    assert_eq!(ask(&inner, None), None);
    std::fs::write(root.join("notes.txt"), "mine").unwrap();
    assert_eq!(ask(&root, None), None);
    assert!(!is_itself(&root, false, None, &[]));
    std::fs::write(root.join("a.jpg"), "one").unwrap();
    let one = ask(&root, None).unwrap();
    assert_eq!(ask(&root, Some(one.of)), None);
    assert_eq!(ask(&root, Some(one.of ^ 1)), Some(one));
    // One more, one that changed, one less, and the same in another folder: the yes was not to these.
    std::fs::write(root.join("b.jpg"), "two").unwrap();
    assert_eq!(ask(&root, Some(one.of)).unwrap().photos, 2);
    std::fs::remove_file(root.join("b.jpg")).unwrap();
    std::fs::write(root.join("a.jpg"), "longer").unwrap();
    assert!(ask(&root, Some(one.of)).is_some());
    std::fs::write(inner.join("a.jpg"), "one").unwrap();
    assert!(ask(&inner, Some(one.of)).is_some());
    // From another account: not even with a yes. Their own from before: nothing to ask.
    let now = ask(&root, None).unwrap();
    assert!(to_ask(&root, false, true, Some(now.of)).is_err());
    assert_eq!(to_ask(&root, true, false, None), Ok(None));
    // It is the photo folder itself with photos in it, unless it holds the whole home folder.
    let home = root.with_extension("home");
    assert!(is_itself(&root, false, Some(&home), &[]));
    assert!(!is_itself(&root, false, Some(&inner), &[]));
    assert!(!is_itself(&root, true, Some(&root), &[]));
    // Nor when it is Documents or holds it, with photos or empty, unless it was theirs before. A folder in Documents can be.
    let empty = inner.join("Empty");
    std::fs::create_dir(&empty).unwrap();
    for (dir, documents) in [(&root, &root), (&root, &inner), (&empty, &empty)] {
        let documents = [home.clone(), documents.clone()];
        assert!(!is_itself(dir, false, None, &documents));
        assert!(is_itself(dir, true, None, &documents));
    }
    assert!(is_itself(&inner, false, None, std::slice::from_ref(&root)));
    // The same for one that is in the settings already.
    let documents = [home.clone(), inner.clone()];
    assert!(
        super::is_mixed(&inner, false, &documents) && super::is_mixed(&root, false, &documents)
    );
    assert!(
        !super::is_mixed(&inner, true, &documents) && !super::is_mixed(&empty, false, &documents)
    );
    // With a yes it is that folder only while there are photos in it. To which ones, `to_ask` checks.
    let goes = |dir: &std::path::Path, ours, agreed| {
        super::goes_inside(dir, ours, &[home.clone(), dir.to_path_buf()], agreed)
    };
    assert!(goes(&inner, false, None) && !goes(&inner, false, Some(now.of)));
    assert!(goes(&empty, false, None) && goes(&empty, false, Some(now.of)));
    std::fs::write(empty.join("notes.txt"), "mine").unwrap();
    assert!(goes(&empty, false, Some(now.of)));
    assert!(goes(&root.join("None"), false, Some(now.of)));
    assert!(!goes(&empty, true, None) && !goes(&inner, true, Some(now.of)));
    assert!(!super::goes_inside(
        &empty,
        false,
        std::slice::from_ref(&home),
        None
    ));
    std::fs::remove_dir_all(&root).unwrap();
    // What cannot be read is no empty folder.
    assert!(to_ask(&root, false, false, None).is_err());
}

#[test]
fn a_folder_is_off_before_what_is_known_of_it_is_forgotten() {
    use super::{Kept, forget, read, to_ask};
    let root = std::env::temp_dir().join(format!("editmamei-forget-{}", std::process::id()));
    std::fs::create_dir_all(&root).unwrap();
    let known = root.with_extension("json");
    let kept = Kept {
        user: "one".into(),
        folder: root.clone(),
        ..Default::default()
    };
    super::write_own(&known, &kept).unwrap();
    let knows = || read::<Kept>(Some(known.clone())).folder == root;
    // Still on: nothing else may happen.
    let no = forget(|| Err("no".into()), || panic!("left"), Some(&known));
    assert!(no == Err("no".into()) && knows());
    let off = std::cell::Cell::new(false);
    let leave = || {
        assert!(off.get() && knows());
        // What was downloaded is an ordinary file from here on.
        std::fs::write(root.join("a.jpg"), "one").unwrap();
        Some("said".into())
    };
    let turn_off = || {
        assert!(knows());
        off.set(true);
        Ok(())
    };
    assert_eq!(
        forget(turn_off, leave, Some(&known)),
        Ok(Some("said".into()))
    );
    // So it is a folder with a photo in it, and asks.
    assert!(!knows());
    let asks = to_ask(&root, knows(), false, None).unwrap();
    assert_eq!(asks.map(|f| f.photos), Some(1));
    std::fs::remove_dir_all(&root).unwrap();
    std::fs::remove_file(&known).unwrap();
}

#[test]
fn an_empty_folder_can_be_the_same_as_any_storage() {
    let base = Base {
        library: Some("l1".into()),
        ..Base::default()
    };
    let r = Rig::new();
    let still = |r: &Rig| {
        let disk = Pc(r.w.clone()).look().unwrap();
        super::still_there(base.clone(), &disk).library
    };
    assert_eq!(still(&r), None);
    // With a file in it, that was for the one that is known.
    r.w().write(None, "a.jpg", "one");
    assert_eq!(still(&r), Some("l1".into()));
}

/// Another program has the folder in it for itself, so nobody can list it, an administrator neither.
#[test]
#[cfg(windows)]
fn a_folder_that_cannot_be_read_whole_is_not_taken_for_one_without_photos() {
    use super::shell::Shell;
    use std::os::windows::fs::OpenOptionsExt;
    const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    let root = std::env::temp_dir().join(format!("editmamei-shut-{}", std::process::id()));
    // A hidden one too, though nothing of it goes: the sync could not tell what became of the photos in it.
    for name in ["Trip", ".thumbnails"] {
        let shut = root.join(name);
        std::fs::create_dir_all(&shut).unwrap();
        std::fs::write(shut.join("a.jpg"), "one").unwrap();
        let alone = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&shut)
            .unwrap();
        let asked = super::to_ask(&root, false, false, None);
        let look = || Shell::new(&root).unwrap().look();
        let seen = look();
        drop(alone);
        assert!(asked.unwrap_err().contains("could not be read"), "{name}");
        assert!(
            seen.is_err_and(|e| e.contains("could not be read")),
            "{name}"
        );
        assert!(look().is_ok_and(|d| !d.files.is_empty()), "{name}");
    }
    assert_eq!(super::found(&root).unwrap().unwrap().photos, 1);
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn it_waits_for_what_counts_and_pauses_longer_after_each_failure() {
    use super::{AGAIN, Kind, Question, Word, after, listen};
    use std::time::{Duration, Instant};
    let (say, words) = std::sync::mpsc::channel();
    let long = Duration::from_secs(600);
    let q = Question {
        kind: Kind::Trash,
        count: 11,
        of: 7,
    };
    // While the account is not reached, what is done in the folder does not make it ask sooner. An answer does.
    say.send(Word::Nudge).unwrap();
    say.send(Word::Answer(true, q)).unwrap();
    assert!(matches!(listen(&words, long, false), Word::Answer(true, a) if a == q));
    // Nor does it wait any longer once this computer is in the account again.
    say.send(Word::Anew).unwrap();
    assert!(matches!(listen(&words, long, false), Word::Anew));
    // Else it looks soon after, once for all that was done.
    (0..3).for_each(|_| say.send(Word::Nudge).unwrap());
    let began = Instant::now();
    assert!(matches!(listen(&words, long, true), Word::Nudge));
    assert!(began.elapsed() < Duration::from_secs(30) && words.try_recv().is_err());
    drop(say);
    assert!(matches!(listen(&words, long, true), Word::Stop));
    assert_eq!(after(0), Duration::from_secs(AGAIN[0]));
    assert_eq!(after(99), Duration::from_secs(300));
}

#[test]
fn a_folder_waits_while_its_computer_is_not_in_the_account() {
    use super::{End, over};
    let later = || Fail::Later(String::new());
    for (why, gone, is) in [
        (Fail::Out, false, None),
        (Fail::Out, true, None),
        (later(), false, None),
        (later(), true, Some(End::Gone)),
        (Fail::Changed, true, None),
        (Fail::Full, true, None),
        (Fail::No("refused".into()), true, None),
        (Fail::Stop, false, Some(End::Stop)),
        (Fail::Other, false, Some(End::Other)),
    ] {
        assert_eq!(over(&why, || gone), is, "{why:?} {gone}");
    }
}

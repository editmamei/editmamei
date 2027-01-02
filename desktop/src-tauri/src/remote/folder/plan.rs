//! What has to be done so that the folder on this computer and the person's photo storage show the same: `plan` compares
//! both with what was last known of them. It does nothing itself, and looks at nothing but what it is given.
//!
//! - A photo is one file: in the folder of an album that it is in, or beside those folders when it is in none.
//! - A change on one side is made on the other. What was done here counts before what was done there at the same time.
//! - A file that was saved again is a new photo, made from the one before: nothing stored is written over.
//! - Neither side loses more than a few photos at once without the person's yes.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub type Id = String;

/// More photos than this going at once is a question first. From this computer: within a day.
pub const MANY: usize = 10;

/// At most so many files are read at one look only to know their bytes.
const WEIGHED: usize = 5;

// ---- in the account

#[derive(Clone, Debug, PartialEq)]
pub struct Photo {
    pub name: String,
    pub bytes: u64,
    /// When it was taken, or else added, in milliseconds since 1970.
    pub at: i64,
    pub original: Option<Id>,
    pub hash: Option<String>,
    /// Always in the same order.
    pub albums: Vec<Id>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Cloud {
    pub photos: BTreeMap<Id, Photo>,
    /// Their names.
    pub albums: BTreeMap<Id, String>,
    /// Bytes that can still be kept.
    pub room: u64,
    /// Which storage it is: another one after the first was deleted. None: the account does not say.
    pub library: Option<Id>,
}

// ---- on this computer

/// A file of the folder. `dir`: the folder it is in, by its name, or by its path when that is deeper than one.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Place {
    pub dir: Option<String>,
    pub file: String,
}

impl Place {
    pub fn new(dir: Option<&str>, file: &str) -> Self {
        Self {
            dir: dir.map(str::to_string),
            file: file.into(),
        }
    }

    pub fn text(&self) -> String {
        match &self.dir {
            Some(d) => format!("{d}\\{}", self.file),
            None => self.file.clone(),
        }
    }
}

/// Why a file is not in the account.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// Not a photo of a kind that is kept.
    Kind,
    TooLarge,
    /// In a folder inside a folder.
    TooDeep,
    NoRoom,
    /// Its folder could not become an album.
    NoAlbum,
    /// The account did not take it.
    Refused,
    /// It is gone in the account, and Windows has no Recycle Bin for it.
    NoBin,
    /// It is gone in the account, and could not be moved from here so far. It is tried again.
    InUse,
}

#[derive(Clone, Debug)]
pub struct File {
    pub at: Place,
    pub deep: bool,
    pub bytes: u64,
    /// When it was last written, as the disk counts.
    pub written: u64,
    /// The photo it says it is.
    pub id: Option<Id>,
    /// All of it is on the disk.
    pub here: bool,
    /// Nobody wrote to it since it was marked as that photo.
    pub clean: bool,
    /// It was the same when last looked at.
    pub steady: bool,
    /// It cannot go to the account.
    pub not: Option<Why>,
    /// A file of the system's or a program's own: nobody has to know of it.
    pub hidden: bool,
}

#[derive(Clone, Debug)]
pub struct Dir {
    /// Its name, or its path when it is in another folder.
    pub file: String,
    pub deep: bool,
    pub id: Option<Id>,
    /// By its own name or mark, whatever it is in: what is in it goes to nobody, unless it is an album already.
    pub hidden: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Disk {
    pub files: Vec<File>,
    pub dirs: Vec<Dir>,
}

// ---- what was last known

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Known {
    /// The album whose folder it is in.
    pub dir: Option<Id>,
    /// Its name on the disk, which can differ from `name`: two photos may have one name there.
    pub file: String,
    /// Its name in the account.
    pub name: String,
    pub bytes: u64,
    /// 0: the file has other bytes than the photo, whatever its size and date.
    pub written: u64,
    /// A version that was saved in this folder: the next one takes its place.
    #[serde(default)]
    pub mine: bool,
    /// What its bytes are, for when the account has the photo no more.
    #[serde(default)]
    pub hash: Option<String>,
    /// It is gone in the account and stays here, as there is no Recycle Bin for it. Where: its album is gone too, maybe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stays: Option<Place>,
}

impl Known {
    /// Where it was on the disk, in small letters. `dir`: the folder of an album. None: that is gone.
    pub fn place<'a>(
        &'a self,
        dir: impl Fn(&Id) -> Option<&'a str>,
    ) -> Option<(Option<String>, String)> {
        if let Some(at) = &self.stays {
            return Some((at.dir.as_deref().map(low), low(&at.file)));
        }
        let dir = match &self.dir {
            None => None,
            Some(a) => Some(low(dir(a)?)),
        };
        Some((dir, low(&self.file)))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct KnownDir {
    pub file: String,
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Base {
    pub photos: BTreeMap<Id, Known>,
    pub dirs: BTreeMap<Id, KnownDir>,
    /// Versions saved here that a later one took the place of: still to go to the trash.
    #[serde(default)]
    pub old: BTreeSet<Id>,
    /// The storage that all of this is of, where the account said so.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub library: Option<Id>,
    /// Photos that went from this computer without a question, as the account had them no more. When, in seconds since 1970.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub gone: BTreeMap<Id, u64>,
    /// Photos of a question that has no answer yet. None of them goes on either side, however few are left of them.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub open: BTreeSet<Id>,
}

/// What earlier looks and the person said.
#[derive(Default)]
pub struct Notes {
    /// Photos and albums that were not here at the last look either.
    pub missing: BTreeSet<Id>,
    /// Photos that the person agreed to lose, on either side.
    pub agreed: BTreeSet<Id>,
    /// Files that could not go to the account, or not to the Recycle Bin, as they were then.
    pub refused: BTreeMap<Place, (u64, u64, Why)>,
    /// Folders that could not become albums.
    pub no_album: BTreeSet<String>,
}

// ---- what to do

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum How {
    New,
    Version { mine: bool },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Act {
    // Here.
    /// The folder of an album: made, or an ordinary one that is there becomes it.
    MakeDir {
        album: Id,
        file: String,
    },
    RenameDir {
        album: Id,
        from: String,
        to: String,
    },
    /// Only when it is empty.
    RemoveDir {
        album: Id,
        file: String,
    },
    Create {
        id: Id,
        at: Place,
    },
    Move {
        id: Id,
        from: Place,
        to: Place,
        dir: Option<Id>,
        /// It was saved again, which is still to be sent: a name that either side gave it meanwhile stays to be seen.
        edit: bool,
    },
    Remove {
        id: Id,
        at: Place,
    },
    /// The file has the size and the date of this photo. It is to say that it is the photo if its bytes are the same too:
    /// some programs write to a file and put its date back.
    Check {
        id: Id,
        at: Place,
        bytes: u64,
        written: u64,
    },
    /// Its bytes are not known, and it says that they are the photo's: they are looked at while it does.
    Weigh {
        id: Id,
        at: Place,
        bytes: u64,
        written: u64,
    },
    /// Nothing of the file is here, and it is to say that it is this photo.
    Bind {
        id: Id,
        at: Place,
        bytes: u64,
        written: u64,
    },
    // In the account.
    Send {
        at: Place,
        bytes: u64,
        written: u64,
        dir: Option<Id>,
        from: Option<Id>,
        how: How,
    },
    Rename {
        id: Id,
        name: String,
    },
    Rearrange {
        id: Id,
        from: Option<Id>,
        to: Option<Id>,
    },
    Trash {
        ids: Vec<Id>,
    },
    NewAlbum {
        file: String,
    },
    RenameAlbum {
        album: Id,
        name: String,
    },
    DropAlbum {
        album: Id,
    },
    // Only what is known.
    Learn {
        id: Id,
        known: Known,
    },
    Forget {
        id: Id,
    },
    ForgetDir {
        album: Id,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Ask {
    /// These are gone here. Do they go to the trash in the account?
    Trash(Vec<Id>),
    /// These are gone in the account. Do they go here?
    Remove(Vec<Id>),
}

#[derive(Debug, Default)]
pub struct Plan {
    pub acts: Vec<Act>,
    pub ask: Option<Ask>,
    /// What `Base::open` is from now on.
    pub open: BTreeSet<Id>,
    pub left: Vec<(Place, Why)>,
    /// Photos and albums that are not here at this look.
    pub missing: BTreeSet<Id>,
    /// Something is still changing or has to be seen twice: look again soon.
    pub soon: bool,
}

// ---- names

fn low(s: &str) -> String {
    s.to_lowercase()
}

/// `name` as Windows can have it for a file or a folder.
pub fn fit(name: &str) -> String {
    const MAX: usize = 180;
    let plain: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let plain = plain.trim().trim_end_matches(['.', ' ']);
    let (stem, ext) = parts(plain);
    let room = MAX.saturating_sub(ext.encode_utf16().count());
    let mut units = 0;
    let short: String = stem
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= room
        })
        .collect();
    let first = low(short.split('.').next().unwrap_or("").trim_end());
    let device = matches!(
        first.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) || (first.chars().count() == 4
        && (first.starts_with("com") || first.starts_with("lpt"))
        && first.ends_with(|c: char| c.is_ascii_digit() || "¹²³".contains(c)));
    let short = short.trim_end();
    if device || short.is_empty() || short.starts_with("~$") || low(plain) == "desktop.ini" {
        return format!("_{short}{ext}");
    }
    format!("{short}{ext}")
}

/// "a.b.jpg" as "a.b" and ".jpg".
fn parts(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(i) if i > 0 && name.len() - i <= 9 => name.split_at(i),
        _ => (name, ""),
    }
}

/// The names that are taken in each folder; `None` is the root, whose folders take names too.
struct Names(HashMap<Option<String>, HashSet<String>>);

impl Names {
    fn of(disk: &Disk) -> Self {
        let mut all: HashMap<Option<String>, HashSet<String>> = HashMap::new();
        for f in &disk.files {
            let dir = f.at.dir.as_deref().map(low);
            all.entry(dir).or_default().insert(low(&f.at.file));
        }
        for d in disk.dirs.iter().filter(|d| !d.deep) {
            all.entry(None).or_default().insert(low(&d.file));
        }
        Self(all)
    }

    fn has(&self, dir: Option<&str>, file: &str) -> bool {
        self.0
            .get(&dir.map(low))
            .is_some_and(|n| n.contains(&low(file)))
    }

    /// The first of "a.jpg", "a (2).jpg", ... that nothing has, now taken. `tag`: "a (original).jpg" comes before those.
    fn free(&mut self, dir: Option<&str>, file: &str, tag: Option<&str>) -> String {
        let (stem, ext) = parts(file);
        let tagged = tag.map(|t| format!("{stem} ({t}){ext}"));
        let numbered = (2..).map(|n| format!("{stem} ({n}){ext}"));
        let name = std::iter::once(file.to_string())
            .chain(tagged)
            .chain(numbered)
            .find(|n| !self.has(dir, n))
            .expect("the numbers have no end");
        let taken = self.0.entry(dir.map(low)).or_default();
        taken.insert(low(&name));
        name
    }
}

// ---- the plan

/// The album of a folder: `None` when it is none yet.
type DirOf<'a> = HashMap<&'a str, Option<&'a str>>;

pub fn plan(base: &Base, disk: &Disk, cloud: &Cloud, notes: &Notes) -> Plan {
    let mut out = Plan {
        open: base.open.clone(),
        ..Plan::default()
    };
    let mut names = Names::of(disk);

    // The folders first. Their names are in the place of every file, so with any to be changed the files wait for the next look.
    let mut folder: HashMap<&str, &Dir> = HashMap::new();
    for d in &disk.dirs {
        if let Some(id) = d.id.as_deref()
            && (base.dirs.contains_key(id) || cloud.albums.contains_key(id))
        {
            folder.entry(id).or_insert(d);
        }
    }
    let bound: HashSet<&str> = folder.values().map(|d| d.file.as_str()).collect();
    let mut plain: Vec<&Dir> = disk
        .dirs
        .iter()
        .filter(|d| !d.deep && !bound.contains(d.file.as_str()))
        .collect();
    // `known`: it was the folder of that album before. A hidden one that was not never becomes it, unless nothing is in it: nobody
    // was asked about what is in there.
    let has_any = |d: &Dir| {
        let inside = format!("{}\\", d.file);
        disk.files
            .iter()
            .filter_map(|f| f.at.dir.as_deref())
            .chain(disk.dirs.iter().map(|d| d.file.as_str()))
            .any(|x| x.starts_with(&inside))
            || disk
                .files
                .iter()
                .any(|f| f.at.dir.as_ref() == Some(&d.file))
    };
    let mut take = |name: &str, known: bool| -> Option<&Dir> {
        let i = plain
            .iter()
            .position(|d| low(&d.file) == low(name) && (known || !d.hidden || !has_any(d)))?;
        Some(plain.remove(i))
    };
    let mut acts = Vec::new();
    let mut ends = Vec::new();
    for (album, known) in &base.dirs {
        let there = cloud.albums.get(album);
        let mut here = folder.get(album.as_str()).copied();
        if here.is_none()
            && let Some(d) = take(&known.file, true)
        {
            // It lost its mark, as when the folder was switched off for a while.
            if there.is_some() {
                acts.push(Act::MakeDir {
                    album: album.clone(),
                    file: d.file.clone(),
                });
            }
            folder.insert(album, d);
            here = Some(d);
        }
        match (here, there) {
            (None, None) => acts.push(Act::ForgetDir {
                album: album.clone(),
            }),
            (None, Some(_)) => {
                out.missing.insert(album.clone());
                if notes.missing.contains(album) {
                    ends.push(Act::DropAlbum {
                        album: album.clone(),
                    });
                } else {
                    out.soon = true;
                }
            }
            (Some(d), None) => ends.push(Act::RemoveDir {
                album: album.clone(),
                file: d.file.clone(),
            }),
            // Moved into another folder: left alone until it is back.
            (Some(d), Some(_)) if d.deep => {}
            (Some(d), Some(name)) => {
                if d.file != known.file {
                    acts.push(Act::RenameAlbum {
                        album: album.clone(),
                        name: d.file.clone(),
                    });
                } else if *name != known.name {
                    let want = fit(name);
                    let to = if low(&want) == low(&d.file) {
                        want
                    } else {
                        names.free(None, &want, None)
                    };
                    acts.push(Act::RenameDir {
                        album: album.clone(),
                        from: d.file.clone(),
                        to,
                    });
                }
            }
        }
    }
    for (album, name) in cloud
        .albums
        .iter()
        .filter(|(a, _)| !base.dirs.contains_key(*a))
    {
        let file = match folder.get(album.as_str()) {
            Some(d) if d.deep => continue,
            Some(d) => d.file.clone(),
            None => match take(&fit(name), false) {
                Some(d) => d.file.clone(),
                None => names.free(None, &fit(name), None),
            },
        };
        acts.push(Act::MakeDir {
            album: album.clone(),
            file,
        });
    }
    if !acts.is_empty() {
        out.acts = acts;
        out.soon = true;
        return out;
    }
    let mut dir_of: DirOf = disk.dirs.iter().map(|d| (d.file.as_str(), None)).collect();
    for (album, d) in &folder {
        dir_of.insert(&d.file, Some(album));
    }
    let hidden: HashSet<&str> = disk
        .dirs
        .iter()
        .filter(|d| d.hidden)
        .map(|d| d.file.as_str())
        .collect();
    // In a hidden folder that is no album, or in a folder of such a one, unless that is an album itself.
    let put_away = |f: &File, is_album: &dyn Fn(&str) -> bool| {
        f.at.dir.as_deref().is_some_and(|d| {
            let mut all = d.match_indices('\\').map(|(i, _)| &d[..i]).chain([d]);
            !is_album(d) && all.any(|a| hidden.contains(a) && !is_album(a))
        })
    };
    let album_of = |d: &str| dir_of.get(d).copied().flatten();
    let in_hidden = |f: &File| put_away(f, &|d| album_of(d).is_some());
    // The same once the folders of albums that the account has no more are the person's own.
    let will_be_hidden = |f: &File| {
        put_away(f, &|d| {
            album_of(d).is_some_and(|a| cloud.albums.contains_key(a))
        })
    };

    // Which file is which photo: by what it says it is, else by where it was.
    let mut files: HashMap<&str, &File> = HashMap::new();
    let mut loose: Vec<&File> = Vec::new();
    // Photos whose file was put in a hidden folder. That file is the person's own from then on, and the photo comes back to its
    // place: a file in there that says no more what it is must not look like a photo that was deleted.
    let mut taken_out: HashSet<&str> = HashSet::new();
    // Of two that say they are the same photo, the one that is not too deep is it. For a photo that the account has, one in the
    // folder of a hidden album that is gone there comes after those: it goes back only when it is the only one.
    let (deep, flat): (Vec<&File>, Vec<&File>) = disk.files.iter().partition(|f| f.deep);
    let (away, flat): (Vec<&File>, Vec<&File>) = flat.into_iter().partition(|f| {
        let has = |id: &Id| cloud.photos.contains_key(id);
        f.id.as_ref().is_some_and(has) && will_be_hidden(f)
    });
    for f in flat.into_iter().chain(away).chain(deep) {
        match f.id.as_deref() {
            // Never the photo itself, also when the account has it no more: then the file in its place is the one that goes.
            Some(id) if in_hidden(f) => {
                if cloud.photos.contains_key(id) {
                    taken_out.insert(id);
                }
                loose.push(f);
            }
            Some(id)
                if (base.photos.contains_key(id) || cloud.photos.contains_key(id))
                    && !files.contains_key(id) =>
            {
                files.insert(id, f);
            }
            _ => loose.push(f),
        }
    }
    for (id, known) in &base.photos {
        if files.contains_key(id.as_str()) || taken_out.contains(id.as_str()) {
            continue;
        }
        let of_album = |a: &Id| folder.get(a.as_str()).map(|d| d.file.as_str());
        let Some((dir, file)) = known.place(of_album) else {
            continue;
        };
        // One with nothing in it stands for another photo, whatever its name. One that stayed in a folder that is hidden and no
        // album is the person's own once the account has the photo again: as that photo it would make an album of the folder.
        let own = |f: &File| cloud.photos.contains_key(id) && in_hidden(f);
        let same = |f: &&File| {
            f.here && f.at.dir.as_deref().map(low) == dir && low(&f.at.file) == file && !own(f)
        };
        if let Some(i) = loose.iter().position(same) {
            files.insert(id, loose.remove(i));
        }
    }

    let mut need_albums = BTreeSet::new();
    let mut weighed = 0;
    let mut gone_here = Vec::new();
    // `None`: the file is not known to be unchanged yet. It counts, and stays until it is.
    let mut gone_there: Vec<(Id, Option<Place>)> = Vec::new();
    for (id, known) in &base.photos {
        let there = cloud.photos.get(id);
        let Some(&f) = files.get(id.as_str()) else {
            if taken_out.contains(id.as_str()) {
                out.acts.push(Act::Forget { id: id.clone() });
                out.soon = true;
                continue;
            }
            // One that only stayed was gone in the account: if it is there again, it is new.
            if there.is_none() || known.stays.is_some() {
                out.acts.push(Act::Forget { id: id.clone() });
                continue;
            }
            out.missing.insert(id.clone());
            if notes.missing.contains(id) {
                gone_here.push(id.clone());
            } else {
                out.soon = true;
            }
            continue;
        };
        let differs = (f.bytes, f.written) != (known.bytes, known.written);
        let changed = differs && f.here;
        let says = f.id.as_deref() == Some(id) && f.clean;
        let check = || Act::Check {
            id: id.clone(),
            at: f.at.clone(),
            bytes: f.bytes,
            written: f.written,
        };
        let Some(p) = there else {
            if changed {
                // Saved again since: what is here is the only one there is.
                out.acts.push(Act::Forget { id: id.clone() });
                loose.push(f);
            } else if f.here && !says {
                gone_there.push((id.clone(), None));
                out.acts.push(check());
            } else if let Some(why) = refused(f, notes).filter(|w| *w == Why::NoBin) {
                out.left.push((f.at.clone(), why));
            } else {
                gone_there.push((id.clone(), Some(f.at.clone())));
            }
            continue;
        };
        if f.deep {
            out.left.push((f.at.clone(), Why::TooDeep));
            continue;
        }
        let album =
            f.at.dir
                .as_deref()
                .and_then(|d| dir_of.get(d).copied().flatten());
        let new_dir = f.at.dir.as_deref().filter(|_| album.is_none());
        if let Some(d) = new_dir {
            if notes.no_album.contains(d) {
                out.left.push((f.at.clone(), Why::NoAlbum));
            } else {
                need_albums.insert(d.to_string());
            }
            continue;
        }
        // Where the photo belongs. None: its folder is gone here, or lies too deep, so it stays until that is settled.
        let want = home(p, known.dir.as_deref());
        let place = match want.map(|w| folder.get(w)) {
            None => Some(None),
            Some(Some(d)) if !d.deep => Some(Some(d.file.clone())),
            Some(_) => None,
        };
        // The account has this album no more, and its folder is one only until a question has its answer. Nothing can be put in
        // that album, and once it is none the file would be out of sight: it goes back first, and an edit goes on from there.
        let away = will_be_hidden(f);
        if changed {
            if away && let Some(dir) = &place {
                if f.steady {
                    let file = names.free(dir.as_deref(), &f.at.file, None);
                    out.acts.push(Act::Move {
                        id: id.clone(),
                        from: f.at.clone(),
                        to: Place::new(dir.as_deref(), &file),
                        dir: want.map(str::to_string),
                        edit: true,
                    });
                } else {
                    out.soon = true;
                }
            } else if let Some(why) = held(f, notes) {
                out.left.push((f.at.clone(), why));
            } else if f.steady {
                out.acts.push(Act::Send {
                    at: f.at.clone(),
                    bytes: f.bytes,
                    written: f.written,
                    dir: album.map(str::to_string),
                    from: Some(id.clone()),
                    how: How::Version { mine: known.mine },
                });
            } else {
                out.soon = true;
            }
            continue;
        }
        if differs || known.stays.is_some() {
            // Only its date: nothing of it is here to have changed. Or the account has it again.
            let known = Known {
                bytes: f.bytes,
                written: f.written,
                stays: None,
                ..known.clone()
            };
            out.acts.push(Act::Learn {
                id: id.clone(),
                known,
            });
        }
        if !says && f.here {
            out.acts.push(check());
        } else if f.here && known.hash.is_none() && weighed < WEIGHED {
            weighed += 1;
            out.acts.push(Act::Weigh {
                id: id.clone(),
                at: f.at.clone(),
                bytes: f.bytes,
                written: f.written,
            });
        } else if !says {
            out.acts.push(Act::Bind {
                id: id.clone(),
                at: f.at.clone(),
                bytes: f.bytes,
                written: f.written,
            });
        }
        let mut to = f.at.clone();
        let mut to_dir = album;
        if album != known.dir.as_deref() && !away {
            // One that the account has no more is a new album at the next look, or once what waits in it is settled.
            if album.is_none_or(|a| cloud.albums.contains_key(a)) {
                // Beside the folders is in no album at all, so there it leaves every one.
                let from = known
                    .dir
                    .clone()
                    .filter(|d| album.is_some() && p.albums.contains(d));
                out.acts.push(Act::Rearrange {
                    id: id.clone(),
                    from,
                    to: album.map(str::to_string),
                });
            } else {
                to_dir = known.dir.as_deref();
            }
        } else if want != album
            && let Some(dir) = place
        {
            (to.dir, to_dir) = (dir, want);
        }
        if f.at.file != known.file {
            out.acts.push(Act::Rename {
                id: id.clone(),
                name: f.at.file.clone(),
            });
        } else if p.name != known.name {
            to.file = fit(&p.name);
        }
        if to != f.at {
            let only_case = to.dir == f.at.dir && low(&to.file) == low(&f.at.file);
            if !only_case {
                to.file = names.free(to.dir.as_deref(), &to.file, None);
            }
            out.acts.push(Act::Move {
                id: id.clone(),
                from: f.at.clone(),
                to,
                dir: to_dir.map(str::to_string),
                edit: false,
            });
        } else if p.name != known.name && f.at.file == known.file {
            // The new name makes the same one on the disk.
            let known = Known {
                name: p.name.clone(),
                ..known.clone()
            };
            out.acts.push(Act::Learn {
                id: id.clone(),
                known,
            });
        }
    }

    // Files that no photo is known for. One may be a photo that was here before: those of its size are not made yet.
    let mut maybe: HashSet<u64> = HashSet::new();
    for f in loose {
        if f.hidden {
            continue;
        }
        if will_be_hidden(f) {
            // One with nothing in it goes when nobody has its photo any more, after the file in the photo's place.
            if let Some(id) = f.id.as_ref().filter(|id| {
                !f.here && !cloud.photos.contains_key(*id) && !base.photos.contains_key(*id)
            }) && refused(f, notes).is_none()
            {
                out.acts.push(Act::Remove {
                    id: id.clone(),
                    at: f.at.clone(),
                });
            }
            continue;
        }
        let why = if f.deep {
            Some(Why::TooDeep)
        } else {
            held(f, notes)
        };
        if let Some(why) = why {
            out.left.push((f.at.clone(), why));
            continue;
        }
        if !f.here {
            // It stands for a photo that nobody has any more: there is nothing in it.
            if let Some(why) = refused(f, notes) {
                out.left.push((f.at.clone(), why));
            } else if let Some(id) = &f.id {
                out.acts.push(Act::Remove {
                    id: id.clone(),
                    at: f.at.clone(),
                });
            }
            continue;
        }
        let album =
            f.at.dir
                .as_deref()
                .and_then(|d| dir_of.get(d).copied().flatten());
        if let Some(d) = f.at.dir.as_deref().filter(|_| album.is_none()) {
            maybe.insert(f.bytes);
            if notes.no_album.contains(d) {
                out.left.push((f.at.clone(), Why::NoAlbum));
            } else if f.steady && f.bytes > 0 {
                need_albums.insert(d.to_string());
            } else {
                out.soon = true;
            }
            continue;
        }
        maybe.insert(f.bytes);
        if !f.steady || f.bytes == 0 {
            // An empty file is one that a program has only begun.
            out.soon |= !f.steady;
            continue;
        }
        out.acts.push(Act::Send {
            at: f.at.clone(),
            bytes: f.bytes,
            written: f.written,
            dir: album.map(str::to_string),
            from: None,
            how: How::New,
        });
    }

    // Photos that are not here yet. A version comes before its original, which then gets the longer name.
    let mut new: Vec<(&Id, &Photo)> = cloud
        .photos
        .iter()
        .filter(|(id, _)| !base.photos.contains_key(*id) && !base.old.contains(*id))
        .collect();
    new.sort_by_key(|(_, p)| p.original.is_none());
    let same_name: HashSet<(&str, String)> = cloud
        .photos
        .values()
        .filter_map(|p| Some((p.original.as_deref()?, low(&fit(&p.name)))))
        .collect();
    for (id, p) in new {
        if let Some(f) = files.get(id.as_str()) {
            // It says what it is, though nothing is known of it any more.
            if f.deep {
                out.left.push((f.at.clone(), Why::TooDeep));
                continue;
            }
            let dir =
                f.at.dir
                    .as_deref()
                    .and_then(|d| dir_of.get(d).copied().flatten());
            let known = Known {
                dir: dir.map(str::to_string),
                file: f.at.file.clone(),
                name: p.name.clone(),
                bytes: p.bytes,
                // Never the date of a file that is changed: then it is looked into.
                written: if f.here && !f.clean { 0 } else { f.written },
                mine: false,
                hash: p.hash.clone(),
                stays: None,
            };
            out.acts.push(Act::Learn {
                id: id.clone(),
                known,
            });
            continue;
        }
        if maybe.contains(&p.bytes) && p.hash.is_some() {
            out.soon = true;
            continue;
        }
        let dir = match home(p, None) {
            None => None,
            Some(a) => match folder.get(a) {
                Some(d) if !d.deep => Some(d.file.as_str()),
                _ => continue,
            },
        };
        let file = fit(&p.name);
        let tag = same_name
            .contains(&(id.as_str(), low(&file)))
            .then_some("original");
        let file = names.free(dir, &file, tag);
        out.acts.push(Act::Create {
            id: id.clone(),
            at: Place::new(dir, &file),
        });
    }

    out.acts
        .extend(need_albums.into_iter().map(|file| Act::NewAlbum { file }));
    let old: Vec<Id> = base.old.iter().cloned().collect();
    if !old.is_empty() {
        out.acts.push(Act::Trash { ids: old });
    }

    // Last, what is lost on one side or the other.
    let asks = |ids: &[Id], before: usize| {
        (ids.len() + before > MANY || ids.iter().any(|i| base.open.contains(i)))
            && !ids.iter().all(|i| notes.agreed.contains(i))
    };
    // One that is missing for the first time since the app began is looked for again before it counts.
    out.open.retain(|id| out.missing.contains(id));
    if asks(&gone_here, 0) {
        out.open.extend(gone_here.iter().cloned());
        out.ask = Some(Ask::Trash(gone_here));
        ends.retain(|a| !matches!(a, Act::DropAlbum { .. }));
    } else if !gone_here.is_empty() {
        out.acts.push(Act::Trash { ids: gone_here });
    }
    // A hidden folder is an album until the photos in it are gone: after that nothing in it is a photo, and nobody could be asked.
    let waits: Vec<&str> = gone_there
        .iter()
        .map(|(id, _)| files[id.as_str()])
        .filter(|f| will_be_hidden(f))
        .filter_map(|f| f.at.dir.as_deref())
        .collect();
    let holds = |file: &str| {
        waits.iter().any(|d| {
            d.strip_prefix(file)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('\\'))
        })
    };
    ends.retain(|a| !matches!(a, Act::RemoveDir { file, .. } if holds(file)));
    // Those that stayed for want of a bin were to go already.
    let (again, gone_there): (Vec<_>, Vec<_>) = gone_there
        .into_iter()
        .partition(|(id, _)| base.photos[id].stays.is_some());
    let remove = |(id, at): (Id, Option<Place>)| Some(Act::Remove { id, at: at? });
    out.acts.extend(again.into_iter().filter_map(remove));
    let ids: Vec<Id> = gone_there.iter().map(|(id, _)| id.clone()).collect();
    let before = base.gone.keys().filter(|id| !ids.contains(id)).count();
    if asks(&ids, before) {
        out.open.extend(ids.iter().cloned());
        out.ask.get_or_insert(Ask::Remove(ids));
    } else {
        out.acts.extend(gone_there.into_iter().filter_map(remove));
    }
    out.acts.extend(ends);
    out
}

/// The album whose folder a photo belongs in: the one it is in already, else the first.
fn home<'a>(p: &'a Photo, now: Option<&str>) -> Option<&'a str> {
    let same = p.albums.iter().find(|a| Some(a.as_str()) == now);
    same.or(p.albums.first()).map(String::as_str)
}

/// Why this file does not go to the account, as long as it is what it was when that was found.
fn held(f: &File, notes: &Notes) -> Option<Why> {
    // Without a bin it only stays: what is written to it goes to the account.
    f.not
        .or_else(|| refused(f, notes).filter(|w| *w != Why::NoBin))
}

/// What was found when it was tried, as long as it is what it was then.
fn refused(f: &File, notes: &Notes) -> Option<Why> {
    let (bytes, written, why) = notes.refused.get(&f.at)?;
    ((*bytes, *written) == (f.bytes, f.written)).then_some(*why)
}

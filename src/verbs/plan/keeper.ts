/**
 * What is known of each open photo's edit: how it looked at the start, the checklist it is held to,
 * and where the parts of that list are after a crop. Nothing here reaches an editor.
 */
import { isDeepStrictEqual } from 'node:util';
import type { Box } from '../correct/read.js';
import type { Moves } from '../correct/tone.js';
import {
  castBetween,
  colorsIn,
  croppedTo,
  hueWord,
  meanLab,
  sameShape,
  type Cells,
  type Lab,
} from './cells.js';
import { wishOf, type Point } from './checklist.js';

export interface Size {
  width: number;
  height: number;
}

export const sameSize = (a: Size, b: Size): boolean => a.width === b.width && a.height === b.height;

/** A checklist at work. */
export interface Kept {
  readonly points: readonly Point[];
  /** The photo when the list was written, cropped along with it. */
  base?: Cells;
  /** The part of that photo still in the frame, in the pixels it had then. */
  frame?: Box;
  cropped: boolean;
  /** The photo changed in a way its parts can't be followed through: it is compared with nothing. */
  lost: boolean;
  /** Written before the photo was seen: the next look at it, with no edit before that, is its base. */
  unseen: boolean;
  /** How often it was checked. */
  checked: number;
  /** The first photo of a set done with one list: the others are compared with it. */
  first?: string;
}

/** Whether a list that is handed in is the one there, not checked yet and still of use. */
export const sameList = (there: Readonly<Kept>, points: readonly Point[], first?: string) =>
  there.checked === 0 &&
  !there.lost &&
  there.first === first &&
  isDeepStrictEqual(there.points, points);

/**
 * Whether a list is the one there with its places put right or added: the same goals, asking for
 * the same. It is about the photo as it was then, or an edit that was made would be asked for once
 * more. So is a list of a set that is sent for one of its photos, with the places in that one.
 */
const corrects = (there: Readonly<Kept>, points: readonly Point[]): boolean =>
  there.base !== undefined &&
  there.points.length === points.length &&
  points.every(
    (p, i) => p.goal === there.points[i]!.goal && wishOf(p) === wishOf(there.points[i]!)
  ) &&
  points.some((p, i) => p.region && !isDeepStrictEqual(p.region, there.points[i]!.region));

/** The photo before a crop or a resize, for when that is taken back. */
interface Frame {
  size?: Size;
  start?: Cells;
  list?: Kept;
  lost?: boolean;
  base?: Cells;
  frame?: Box;
  cropped?: boolean;
}

export interface Photo {
  /** As it was first seen, cropped along with it. */
  start?: Cells;
  last?: Cells;
  size?: Size;
  list?: Kept;
  /** A mindset plans this edit: its own critic judges the look. */
  mindset: boolean;
  edits: number;
  /** Every call that worked on it, also one that changes no pixel of the picture. */
  calls: number;
  /** What was done since it was last seen: edits of its tones, or steps back and forward. */
  since: Set<'tones' | 'back'>;
  /** The way the last cast went that an edit of the tones gave it. */
  tint?: { a: number; b: number };
  /** Opened from a file here, so it is no page of a new design. */
  opened: boolean;
  /** Made here as an empty page. */
  made: boolean;
  /** The edits there were when the points to judge by eye were last shown. */
  shownAt?: number;
  asked: boolean;
  saidCast: boolean;
  wrote: boolean;
  /** Where repairs were made, in shares of the photo's sides. */
  repaired: Box[];
  /** The frames it had before, the newest last. */
  frames: Frame[];
  /** It was turned or its canvas changed, which no size gives away when it is taken back. */
  turned: boolean;
}

/** What is known of a call besides that it worked. */
export interface After {
  /** What a crop left, in the pixels before it. */
  left?: Box;
  repaired?: readonly Box[];
  /** The size of the photo now. */
  size?: Size;
  moves?: Moves;
  /** How many calls a step back or forward went over; none when that is not known. */
  steps?: number;
}

/** How a call came to its document: it made it, opened a photo, or worked on one that was there. */
export type Came = 'made' | 'opened' | 'met';

/** Photos remembered at once; the longest unused goes first. */
const MOST = 100;
/** Repairs remembered for one photo, the newest. */
const MOST_REPAIRS = 3;
/** Crops and resizes in a row that can be taken back with the list still in place. */
const MOST_FRAMES = 3;

/** Calls that give a new document, or a photo from its beginning. */
const OPENS = new Set(['open_photo', 'new_canvas']);
/** Calls that can bring back or take away an edit of the tones. */
const BRINGS_BACK = new Set(['history', 'manage_filters', 'convert_mode']);
/** From this cosine on two casts go the same way. */
const SAME_WAY = 0.8;

/** Grays that moved so far off the line from cold to warm light have a cast nobody asks for. */
const OFF_LIGHT = 5;
const OFF_LIGHT_STRICT = 3;
/** Grays that moved so far to warm or cold are no longer a gentle change of the light. */
const MUCH_WARMER = 10;
const MUCH_WARMER_STRICT = 6;
/** Warmer light moves a gray this much toward red for each step toward yellow. */
const RED_IN_WARM = 0.3;

function lose(list: Kept | undefined): void {
  if (!list) return;
  list.lost = true;
  delete list.base;
}

const sameBox = (a: Box, b: Box): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** Gives `o` the fields it had in `was`, and no others. */
function putBack<T extends object>(o: T, was: T): void {
  for (const k of Object.keys(o) as (keyof T)[]) if (!(k in was)) delete o[k];
  Object.assign(o, was);
}

const round = (v: number): string => `${v > 0 ? '+' : ''}${Math.round(v)}`;

const castSaid = ({ a, b }: { a: number; b: number }): string =>
  `What was gray or white in the photo has turned ${hueWord(a, b)} (a* ${round(a)}, b* ${round(b)}): ease off the change of color, or limit it to the part that needs it.`;

export class PlanKeeper {
  private readonly photos = new Map<string, Photo>();
  /** Lists written before there was a document for them, by conversation. */
  private readonly waiting = new Map<
    string,
    { points: readonly Point[]; design: boolean; before: Set<string> }
  >();

  private of(photo: string): Photo {
    const known = this.photos.get(photo) ?? {
      mindset: false,
      edits: 0,
      calls: 0,
      since: new Set(),
      opened: false,
      made: false,
      asked: false,
      saidCast: false,
      wrote: false,
      repaired: [],
      frames: [],
      turned: false,
    };
    this.photos.delete(photo);
    this.photos.set(photo, known);
    if (this.photos.size > MOST) this.photos.delete(this.photos.keys().next().value as string);
    return known;
  }

  get(photo: string): Readonly<Photo> | undefined {
    return this.photos.get(photo);
  }

  forget(photo: string): void {
    this.photos.delete(photo);
  }

  forgetWhere(test: (photo: string) => boolean): void {
    for (const k of [...this.photos.keys()]) if (test(k)) this.photos.delete(k);
  }

  /** Photos that are known by another name from here on. `to`: the new name, for those it changes. */
  rename(to: (photo: string) => string | undefined): void {
    const names = new Map<string, string>();
    for (const [k, p] of [...this.photos]) {
      const name = to(k);
      if (name === undefined || name === k) continue;
      names.set(k, name);
      this.photos.delete(k);
      this.photos.set(name, p);
    }
    for (const { list } of names.size ? this.photos.values() : []) {
      if (list?.first !== undefined) list.first = names.get(list.first) ?? list.first;
    }
    for (const { before } of names.size ? this.waiting.values() : []) {
      for (const [was, name] of names) if (before.delete(was)) before.add(name);
    }
  }

  /** The photo as it is known now. The answer puts that back, unless the photo was closed since. */
  mark(photo: string): () => void {
    const p = this.photos.get(photo);
    if (!p) return () => undefined;
    const was = { ...p, repaired: [...p.repaired], frames: [...p.frames], since: new Set(p.since) };
    const { list } = p;
    const listed = list && { ...list };
    return () => {
      if (this.photos.get(photo) !== p) return;
      putBack(p, was);
      if (list && listed) putBack(list, listed);
    };
  }

  endSession(key: string): void {
    this.waiting.delete(key);
  }

  /** Keeps a list for a photo. `now`: how it looks, for a list that follows edits already made. */
  keep(photo: string, points: readonly Point[], size?: Size, now?: Cells, first?: string): Kept {
    const p = this.of(photo);
    if (size) p.size = size;
    // The first list may come after the first edit: it is about the photo as it was before that.
    const same = p.list && corrects(p.list, points) ? p.list : undefined;
    const of = first ?? same?.first;
    const base = same?.base ?? (p.list || p.mindset ? (now ?? p.last) : (p.start ?? now));
    if (now) {
      p.start ??= now;
      p.last = now;
    }
    p.list = {
      points,
      cropped: same?.cropped ?? false,
      lost: false,
      unseen: !base && p.edits === 0,
      checked: same?.checked ?? 0,
      ...(base ? { base } : {}),
      ...(size ? { frame: { x: 0, y: 0, ...size } } : {}),
      ...(of !== undefined ? { first: of } : {}),
    };
    p.asked = true;
    delete p.shownAt;
    return p.list;
  }

  /**
   * Keeps a list for a document of a conversation that is not there yet. `design`: not a photo.
   * `there`: the document in use, which it is not for.
   */
  keepForNext(key: string, points: readonly Point[], design: boolean, there?: string): void {
    this.waiting.delete(key);
    const before = new Set(this.photos.keys());
    if (there !== undefined) before.add(there);
    this.waiting.set(key, { points, design, before });
    if (this.waiting.size > MOST) this.waiting.delete(this.waiting.keys().next().value as string);
  }

  /**
   * The waiting list that a document is for. A new design's goes to no photo opened for it. A
   * document that was made or opened outside these calls gets the list where it is first met.
   */
  waits(key: string | undefined, photo: string, came: Came): readonly Point[] | undefined {
    const w = key === undefined ? undefined : this.waiting.get(key);
    if (!w) return undefined;
    if (came === 'opened' && w.design) return undefined;
    if (came === 'met' && (w.before.has(photo) || this.photos.get(photo)?.opened)) return undefined;
    this.waiting.delete(key!);
    return w.points;
  }

  tookMindset(photo: string): void {
    this.of(photo).mindset = true;
  }

  /** The size a check found: another than was followed means the frame changed unseen. */
  sized(photo: string, size: Size): void {
    const p = this.photos.get(photo);
    if (!p) return;
    if (p.size && !sameSize(p.size, size)) lose(p.list);
    p.size = size;
  }

  /** What a call that worked did to the photo. */
  did(photo: string, verb: string, edits: boolean, after: After = {}): void {
    if (OPENS.has(verb)) this.forget(photo);
    const p = this.of(photo);
    p.calls += 1;
    if (verb === 'open_photo') p.opened = true;
    if (verb === 'new_canvas') p.made = true;
    if (edits && !OPENS.has(verb) && verb !== 'history') {
      p.edits += 1;
      if (p.list) p.list.unseen = false;
    }
    if (edits && after.moves === 'tones') p.since.add('tones');
    if (edits && BRINGS_BACK.has(verb)) p.since.add('back');
    if (verb === 'text') p.wrote = true;
    if (verb === 'crop' || verb === 'resize') {
      const { size, start, list } = p;
      p.frames.push({
        ...(size ? { size } : {}),
        ...(start ? { start } : {}),
        ...(list ? { list, cropped: list.cropped, lost: list.lost } : {}),
        ...(list?.base ? { base: list.base } : {}),
        ...(list?.frame ? { frame: list.frame } : {}),
      });
      p.frames = p.frames.slice(-MOST_FRAMES);
      if (verb === 'crop') this.cropTo(p, after.left);
      p.size = after.size;
      if (!p.size) lose(list);
    } else if (verb === 'transform_image' || verb === 'canvas_size') {
      p.start = undefined;
      p.frames = [];
      p.turned = true;
      p.repaired = [];
      p.size = after.size;
      lose(p.list);
    } else if (verb === 'history') {
      if (edits) this.stepped(p, after.size, after.steps);
    } else if (p.size && after.repaired) {
      const { width, height } = p.size;
      p.repaired.push(
        ...after.repaired.map((r) => ({
          x: r.x / width,
          y: r.y / height,
          width: r.width / width,
          height: r.height / height,
        }))
      );
      p.repaired = p.repaired.slice(-MOST_REPAIRS);
    }
  }

  private cropTo(p: Photo, left: Box | undefined): void {
    const { size, list, start } = p;
    const part = left &&
      size && {
        x: left.x / size.width,
        y: left.y / size.height,
        width: left.width / size.width,
        height: left.height / size.height,
      };
    p.repaired = [];
    p.start = part && start ? croppedTo(start, part) : undefined;
    if (!list) return;
    list.cropped = true;
    const f = list.frame;
    if (!part || !f) return lose(list);
    if (list.base) list.base = list.base === start ? p.start : croppedTo(list.base, part);
    list.frame = {
      x: f.x + part.x * f.width,
      y: f.y + part.y * f.height,
      width: part.width * f.width,
      height: part.height * f.height,
    };
  }

  /** A step back or forward: the frame is the one it was, one there was before, or not known. */
  private stepped(p: Photo, size: Size | undefined, steps: number | undefined): void {
    const { list, frames, turned } = p;
    const kept = size && p.size ? sameSize(size, p.size) : !frames.length;
    // Over several calls, one size can stand for more than one frame.
    const alike =
      !size || steps === 1 ? [] : frames.filter((f) => f.size && sameSize(f.size, size));
    const part = kept ? list?.frame : alike[0]?.frame;
    const unclear = alike.some(
      (f) => f.list !== list || !f.frame || !part || !sameBox(f.frame, part)
    );
    if (kept && !turned) {
      if (unclear) lose(list);
      return;
    }
    let at = -1;
    if (size && !turned) {
      frames.forEach((f, i) => {
        if (f.size && sameSize(f.size, size)) at = i;
      });
    }
    const f = frames[at];
    p.frames = frames.slice(0, Math.max(0, at));
    p.start = f?.start;
    p.size = size;
    p.repaired = [];
    if (!list) return;
    if (!f || f.list !== list || !f.frame || f.lost || unclear) return lose(list);
    list.lost = false;
    list.frame = f.frame;
    list.cropped = f.cropped === true;
    if (f.base) list.base = f.base;
    else delete list.base;
  }

  /** The photo as a call left it. Returns what to say of a cast the call's edit gave its grays. */
  seen(photo: string, now: Cells, moves: Moves | undefined, strict = false): string | undefined {
    const p = this.of(photo);
    const before = p.last;
    p.last = now;
    const toned = moves === 'tones' || p.since.has('tones');
    const back = p.since.has('back');
    p.since.clear();
    const { list } = p;
    if (list?.unseen) {
      list.unseen = false;
      list.base = now;
    }
    if (list?.base && !sameShape(list.base, now)) lose(list);
    if (!p.start || !sameShape(p.start, now)) {
      p.start = now;
      p.saidCast = false;
      return undefined;
    }
    if (moves === 'content' && before) {
      // What came into the frame brings its own colors: they are not an edit's doing.
      this.startsAt(p, now);
      return undefined;
    }
    const by = this.castBy(p, now, strict);
    if (by && toned) p.tint = by;
    const known =
      by &&
      p.tint &&
      by.a * p.tint.a + by.b * p.tint.b >=
        SAME_WAY * Math.hypot(by.a, by.b) * Math.hypot(p.tint.a, p.tint.b);
    const uncovers = moves === 'anew' && !back && !known;
    if (by && uncovers && before && !this.castBy(p, before, strict)) {
      // Layers were moved, masked or taken away: other parts show, with colors of their own.
      this.startsAt(p, now);
      return undefined;
    }
    if (!by) p.saidCast = false;
    if (!by || p.saidCast || !toned || moves === undefined) return undefined;
    p.saidCast = true;
    return castSaid(by);
  }

  private startsAt(p: Photo, now: Cells): void {
    p.start = now;
    // An older start holds no longer, so none is gone back to.
    for (const f of p.frames) delete f.start;
  }

  /** The cast the photo has now and did not have at its start, in words. */
  cast(photo: string, strict = false): string | undefined {
    const p = this.photos.get(photo);
    const by = p?.last && this.castBy(p, p.last, strict);
    return by && castSaid(by);
  }

  private castBy(p: Photo, now: Cells, strict: boolean): { a: number; b: number } | undefined {
    // A mindset's look may color the grays on purpose.
    if (p.mindset || !p.start) return undefined;
    const by = castBetween(p.start, now);
    if (!by) return undefined;
    const off = Math.abs(by.a - RED_IN_WARM * by.b) >= (strict ? OFF_LIGHT_STRICT : OFF_LIGHT);
    const lit = Math.abs(by.b) >= (strict ? MUCH_WARMER_STRICT : MUCH_WARMER);
    const asked = p.list?.points.some((x) => x.check === 'warmer' || x.check === 'cooler');
    return off || (lit && !asked) ? { a: by.a, b: by.b } : undefined;
  }

  /** Whether to ask for the list: once, at the first edit made without one. */
  asks(photo: string): boolean {
    const p = this.photos.get(photo);
    if (!p || p.asked || p.list || p.mindset || !p.edits) return false;
    p.asked = true;
    return true;
  }

  checkedNow(photo: string, shown: boolean): void {
    const p = this.photos.get(photo);
    if (p?.list) p.list.checked += 1;
    if (p && shown) p.shownAt = p.edits;
  }
}

/** The average color of a photo, to hold the photos of a set against each other. */
export const lookOf = (c: Cells): Lab => meanLab(colorsIn(c));

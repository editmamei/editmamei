/**
 * What is known of each open photo's edit: how it looked at the start, the checklist it is held to,
 * and where the parts of that list are after a crop. Nothing here reaches an editor.
 */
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
import type { Point } from './checklist.js';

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

/** The photo before a crop or a resize, for when that is taken back. */
interface Frame {
  size?: Size;
  start?: Cells;
  list?: Kept;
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
}

/** Photos remembered at once; the longest unused goes first. */
const MOST = 100;
/** Repairs remembered for one photo, the newest. */
const MOST_REPAIRS = 3;
/** Crops and resizes in a row that can be taken back with the list still in place. */
const MOST_FRAMES = 3;

/** Calls that give a new document, or a photo from its beginning. */
const OPENS = new Set(['open_photo', 'new_canvas']);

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

const round = (v: number): string => `${v > 0 ? '+' : ''}${Math.round(v)}`;

export class PlanKeeper {
  private readonly photos = new Map<string, Photo>();
  /** Lists written before there was a document for them, by conversation. */
  private readonly waiting = new Map<string, { points: readonly Point[]; design: boolean }>();

  private of(photo: string): Photo {
    const known = this.photos.get(photo) ?? {
      mindset: false,
      edits: 0,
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
  }

  endSession(key: string): void {
    this.waiting.delete(key);
  }

  /** Keeps a list for a photo. `now`: how it looks, for a list that follows edits already made. */
  keep(photo: string, points: readonly Point[], size?: Size, now?: Cells, first?: string): Kept {
    const p = this.of(photo);
    if (size) p.size = size;
    // The first list may come after the first edit: it is about the photo as it was before that.
    const base = p.list || p.mindset ? (now ?? p.last) : (p.start ?? now);
    if (now) {
      p.start ??= now;
      p.last = now;
    }
    p.list = {
      points,
      cropped: false,
      lost: false,
      unseen: !base,
      checked: 0,
      ...(base ? { base } : {}),
      ...(size ? { frame: { x: 0, y: 0, ...size } } : {}),
      ...(first !== undefined && first !== photo ? { first } : {}),
    };
    p.asked = true;
    delete p.shownAt;
    return p.list;
  }

  /** Keeps a list for a document of a conversation that is not there yet. `design`: not a photo. */
  keepForNext(key: string, points: readonly Point[], design: boolean): void {
    this.waiting.delete(key);
    this.waiting.set(key, { points, design });
    if (this.waiting.size > MOST) this.waiting.delete(this.waiting.keys().next().value as string);
  }

  /**
   * The waiting list that a call's document is for: a new design's goes to no photo opened for it.
   * `made`: the call made the document.
   */
  waits(key: string | undefined, verb: string, made: boolean): readonly Point[] | undefined {
    const w = key === undefined ? undefined : this.waiting.get(key);
    if (!w) return undefined;
    if (!made && (verb !== 'open_photo' || w.design)) return undefined;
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
    if (edits && !OPENS.has(verb) && verb !== 'history') {
      p.edits += 1;
      if (p.list) p.list.unseen = false;
    }
    if (verb === 'text') p.wrote = true;
    if (verb === 'crop' || verb === 'resize') {
      const { size, start, list } = p;
      p.frames.push({
        ...(size ? { size } : {}),
        ...(start ? { start } : {}),
        ...(list ? { list, cropped: list.cropped } : {}),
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
      if (edits) this.stepped(p, after.size);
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
  private stepped(p: Photo, size: Size | undefined): void {
    const { list, frames, turned } = p;
    const kept = size && p.size ? sameSize(size, p.size) : !frames.length;
    if (kept && !turned) return;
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
    if (!f || f.list !== list || !f.frame) return lose(list);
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
    const cast = this.castOf(p, now, strict);
    if (cast && moves === 'anew' && before && !this.castOf(p, before, strict)) {
      // Layers were moved, masked or taken away: other parts show, with colors of their own.
      this.startsAt(p, now);
      return undefined;
    }
    if (!cast) p.saidCast = false;
    if (!cast || p.saidCast || moves !== 'tones') return undefined;
    p.saidCast = true;
    return cast;
  }

  private startsAt(p: Photo, now: Cells): void {
    p.start = now;
    // An older start holds no longer, so none is gone back to.
    for (const f of p.frames) delete f.start;
  }

  /** The cast the photo has now and did not have at its start, in words. */
  cast(photo: string, strict = false): string | undefined {
    const p = this.photos.get(photo);
    return p?.last && this.castOf(p, p.last, strict);
  }

  private castOf(p: Photo, now: Cells, strict: boolean): string | undefined {
    // A mindset's look may color the grays on purpose.
    if (p.mindset || !p.start) return undefined;
    const by = castBetween(p.start, now);
    if (!by) return undefined;
    const off = Math.abs(by.a - RED_IN_WARM * by.b) >= (strict ? OFF_LIGHT_STRICT : OFF_LIGHT);
    const lit = Math.abs(by.b) >= (strict ? MUCH_WARMER_STRICT : MUCH_WARMER);
    const asked = p.list?.points.some((x) => x.check === 'warmer' || x.check === 'cooler');
    if (!off && !(lit && !asked)) return undefined;
    return `What was gray or white in the photo has turned ${hueWord(by.a, by.b)} (a* ${round(by.a)}, b* ${round(by.b)}): ease off the change of color, or limit it to the part that needs it.`;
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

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

/** A checklist at work. */
export interface Kept {
  readonly points: readonly Point[];
  /** The photo when the list was written, cropped along with it. */
  base?: Cells;
  /** The part of that photo still in the frame, in the pixels it had then. */
  frame?: Box;
  cropped: boolean;
  /** The photo was turned or put back in a way its parts can't be followed through. */
  lost: boolean;
  /** How often it was checked. */
  checked: number;
  /** The first photo of a set done with one list: the others are compared with it. */
  readonly first?: string;
}

interface Photo {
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
}

/** Photos remembered at once; the longest unused goes first. */
const MOST = 100;
/** Repairs remembered for one photo, the newest. */
const MOST_REPAIRS = 3;

/** Grays that moved so far off the line from cold to warm light have a cast nobody asks for. */
const OFF_LIGHT = 5;
const OFF_LIGHT_STRICT = 3;
/** Grays that moved so far to warm or cold are no longer a gentle change of the light. */
const MUCH_WARMER = 10;
const MUCH_WARMER_STRICT = 6;
/** Warmer light moves a gray this much toward red for each step toward yellow. */
const RED_IN_WARM = 0.3;

const round = (v: number): string => `${v > 0 ? '+' : ''}${Math.round(v)}`;

export class PlanKeeper {
  private readonly photos = new Map<string, Photo>();
  /** Lists written before there was a document for them, by conversation. */
  private readonly waiting = new Map<string, { points: readonly Point[]; known: Set<string> }>();

  private of(photo: string): Photo {
    const known = this.photos.get(photo) ?? {
      mindset: false,
      edits: 0,
      asked: false,
      saidCast: false,
      wrote: false,
      repaired: [],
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
      checked: 0,
      ...(base ? { base } : {}),
      ...(size ? { frame: { x: 0, y: 0, ...size } } : {}),
      ...(first !== undefined && first !== photo ? { first } : {}),
    };
    p.asked = true;
    delete p.shownAt;
    return p.list;
  }

  /** Keeps a list for the next document of a conversation: a new design has none yet. */
  keepForNext(key: string, points: readonly Point[]): void {
    this.waiting.delete(key);
    this.waiting.set(key, { points, known: new Set(this.photos.keys()) });
    if (this.waiting.size > MOST) this.waiting.delete(this.waiting.keys().next().value as string);
  }

  /** Whether a photo is one that a waiting list was written for. */
  waits(key: string | undefined, photo: string): readonly Point[] | undefined {
    const w = key === undefined ? undefined : this.waiting.get(key);
    if (!w || w.known.has(photo) || this.photos.get(photo)?.list) return undefined;
    this.waiting.delete(key!);
    return w.points;
  }

  tookMindset(photo: string): void {
    this.of(photo).mindset = true;
  }

  sized(photo: string, size: Size | undefined): void {
    const p = this.photos.get(photo);
    if (p && size) p.size = size;
  }

  /** What a call that worked did to the photo. `kept`: what a crop left, in the pixels before it. */
  did(
    photo: string,
    verb: string,
    edits: boolean,
    kept?: Box,
    repaired: readonly Box[] = []
  ): void {
    if (verb === 'open_photo' || verb === 'new_canvas') this.forget(photo);
    const p = this.of(photo);
    if (edits && verb !== 'open_photo' && verb !== 'history') p.edits += 1;
    if (verb === 'text') p.wrote = true;
    const { size, list } = p;
    if (verb === 'crop') {
      const part = kept &&
        size && {
          x: kept.x / size.width,
          y: kept.y / size.height,
          width: kept.width / size.width,
          height: kept.height / size.height,
        };
      p.repaired = [];
      p.start = part && p.start ? croppedTo(p.start, part) : undefined;
      if (!list) return;
      list.cropped = true;
      if (part && list.base) list.base = croppedTo(list.base, part);
      if (part && list.frame) {
        const f = list.frame;
        list.frame = {
          x: f.x + part.x * f.width,
          y: f.y + part.y * f.height,
          width: part.width * f.width,
          height: part.height * f.height,
        };
      } else list.lost = true;
      return;
    }
    if (verb === 'transform_image' || verb === 'canvas_size') {
      p.start = undefined;
      p.repaired = [];
      if (list) list.lost = true;
    }
    // A step back can take a crop with it.
    if (verb === 'history' && list?.cropped) list.lost = true;
    if (size) {
      for (const r of repaired) {
        p.repaired.push({
          x: r.x / size.width,
          y: r.y / size.height,
          width: r.width / size.width,
          height: r.height / size.height,
        });
      }
      p.repaired = p.repaired.slice(-MOST_REPAIRS);
    }
  }

  /** The photo as a call left it. Returns what to say of a cast the call's edit gave its grays. */
  seen(photo: string, now: Cells, moves: Moves | undefined, strict = false): string | undefined {
    const p = this.of(photo);
    const before = p.last;
    p.last = now;
    if (!p.start || !sameShape(p.start, now)) {
      p.start = now;
      p.saidCast = false;
      return undefined;
    }
    if (moves === 'content' && before) {
      // What came into the frame brings its own colors: they are not an edit's doing.
      p.start = now;
      return undefined;
    }
    const cast = this.castOf(p, now, strict);
    if (!cast) p.saidCast = false;
    if (!cast || p.saidCast || moves !== 'tones') return undefined;
    p.saidCast = true;
    return cast;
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

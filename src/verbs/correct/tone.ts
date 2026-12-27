/**
 * What an edit did to the photo's lightest and darkest parts, read off the small picture its answer
 * carries. Two kinds of damage are easy to miss in a small picture and plain in numbers: light
 * parts that wash out, and blacks that turn gray.
 */
import { decode } from 'jpeg-js';
import type { ToolResult } from '../../core/tool-registry.js';
import type { Args } from './work.js';

export interface Tone {
  /** Percent of the picture near white. */
  nearWhite: number;
  /** The level, 0-255, that the darkest hundredth of the picture stays under. */
  black: number;
}

/** From this level on, a part reads as white. */
const NEAR_WHITE = 240;
/** So much more of the photo near white, in percent of it, is washing out. */
const WASHED = 10;
/** A photo whose darkest tones were under this had true blacks. */
const HAD_BLACK = 30;
/** Darkest tones at this level or over look gray. */
const GRAY_BLACK = 45;
/** The pictures measured are small; a larger one is not worth the time. */
const MAX_PIXELS = 3_000_000;

/** The tones of a JPEG, or undefined when it can't be read. */
export function toneOf(jpeg: Buffer): Tone | undefined {
  try {
    const { data } = decode(jpeg, {
      useTArray: true,
      formatAsRGBA: false,
      maxResolutionInMP: MAX_PIXELS / 1e6,
      maxMemoryUsageInMB: 64,
    });
    const pixels = Math.floor(data.length / 3);
    if (!pixels) return undefined;
    const levels = new Uint32Array(256);
    for (let i = 0; i < pixels * 3; i += 3) {
      levels[Math.round(0.3 * data[i]! + 0.59 * data[i + 1]! + 0.11 * data[i + 2]!)]!++;
    }
    let white = 0;
    for (let l = NEAR_WHITE; l < 256; l++) white += levels[l]!;
    let black = 0;
    for (let seen = levels[0]!; seen < pixels / 100; seen += levels[++black]!);
    return { nearWhite: (white / pixels) * 100, black };
  } catch {
    return undefined;
  }
}

/** The tones of the first JPEG in a result. */
export function toneIn(result: ToolResult | undefined): Tone | undefined {
  const image = (result?.content ?? []).find(
    (c) => c.type === 'image' && c.mimeType === 'image/jpeg'
  );
  return image?.type === 'image' ? toneOf(Buffer.from(image.data, 'base64')) : undefined;
}

/** The calls that change the tones of what is there: what they do to the photo is watched. */
const TONAL: Readonly<Record<string, readonly string[] | true>> = {
  add_adjustment: true,
  develop: ['adjust_layer'],
  match_layer: true,
  relight: ['render'],
  add_effect: ['shadows_highlights', 'color_lookup', 'equalize'],
};
/** The calls that bring something large into the frame, or change what is in it. */
const NEW_CONTENT = new Set([
  'place_image',
  'shape',
  'fill',
  'paint',
  'canvas_size',
  'replace_sky',
]);

/** What a call does to the tones: changes them, or changes what they are the tones of (new content, or less of the photo). */
export type Moves = 'tones' | 'content' | 'framing' | undefined;

export function moves(verb: string, op: string): Moves {
  const ops = Object.hasOwn(TONAL, verb) ? TONAL[verb] : undefined;
  if (ops === true || ops?.includes(op)) return 'tones';
  if (verb === 'crop') return 'framing';
  return NEW_CONTENT.has(verb) ? 'content' : undefined;
}

/**
 * What a list of calls does. New content wins, as its tones can't be told from the edit's; a crop
 * does not hide an edit of the tones beside it.
 */
export function both(a: Moves, b: Moves): Moves {
  return (['content', 'tones', 'framing'] as const).find((m) => a === m || b === m);
}

interface Watched {
  /** The photo before any edit of its tones. */
  start: Tone;
  /** The last picture seen. */
  last: Tone;
  /** What was said and still holds. */
  said: { white?: number; black?: true };
}

const minus = (a: Tone, b: Tone): Tone => ({
  nearWhite: a.nearWhite - b.nearWhite,
  black: a.black - b.black,
});

/** The photos open now, each as it was first seen, so an edit can be told apart from its start. */
export class ToneWatch {
  private readonly photos = new Map<string, Watched>();

  knows(photo: string): boolean {
    return this.photos.has(photo);
  }

  forget(photo: string): void {
    this.photos.delete(photo);
  }

  forgetWhere(test: (photo: string) => boolean): void {
    for (const k of [...this.photos.keys()]) if (test(k)) this.photos.delete(k);
  }

  /** The photo was looked at and not edited: the first look is its start. */
  looked(photo: string, now: Tone): void {
    if (!this.photos.has(photo)) this.photos.set(photo, { start: now, last: now, said: {} });
  }

  /** What to say after a call that left the photo at `now`. Each thing is said once while it holds. */
  after(photo: string, now: Tone, did: Moves): string | undefined {
    const w = this.photos.get(photo);
    if (!w) {
      // Never seen before the edit, so there is nothing to compare it with.
      this.looked(photo, now);
      return undefined;
    }
    if (did === 'content' || did === 'framing') {
      // A white page or a dark band brings its own tones: they are not the edit's doing.
      const by = minus(now, w.last);
      w.start = { nearWhite: w.start.nearWhite + by.nearWhite, black: w.start.black + by.black };
    }
    w.last = now;
    const grown = now.nearWhite - w.start.nearWhite;
    const washed = grown >= WASHED;
    const hazy = w.start.black <= HAD_BLACK && now.black >= GRAY_BLACK;
    if (!washed) delete w.said.white;
    if (!hazy) delete w.said.black;
    if (did !== 'tones') return undefined;
    const say: string[] = [];
    if (washed && (w.said.white === undefined || now.nearWhite >= w.said.white + WASHED)) {
      w.said.white = now.nearWhite;
      say.push(
        `${Math.round(now.nearWhite)}% of the photo is near white now; before the edits of its tones it was ${Math.max(0, Math.round(w.start.nearWhite))}%. Light parts may be washing out: look whether the whites keep their texture, and if not, brighten less, or only the dark parts.`
      );
    }
    if (hazy && !w.said.black) {
      w.said.black = true;
      say.push(
        'The blacks have turned gray, which looks hazy: keep the curve’s first point at [0, 0] and exposure’s offset at 0, and open dark areas with levels gamma.'
      );
    }
    return say.length ? `${say.join(' ')} Keep it only if that look was asked for.` : undefined;
  }
}

/** The result with what was said of its tones, where a client reads it. */
export function withTone(result: ToolResult, said: string | undefined): ToolResult {
  if (!said) return result;
  const sc: Args = result.structuredContent ?? {};
  const warning = sc.warning ? `${String(sc.warning)} ${said}` : said;
  const at = (result.content ?? []).findIndex((c) => c.type === 'image');
  const content = [...(result.content ?? [])];
  content.splice(at < 0 ? content.length : at, 0, { type: 'text', text: said });
  return { ...result, content, structuredContent: { ...sc, warning } };
}

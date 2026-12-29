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
/** So much more of the photo near white, in percent of it, is washing out; for a strict critic, less is. */
const WASHED = 10;
const WASHED_STRICT = 4;
/** A photo whose darkest tones were under this had true blacks. */
const HAD_BLACK = 30;
/** Darkest tones at this level or over look gray. A dark photo that looks right ends in the 20s. */
const GRAY_BLACK = 36;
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

/**
 * What a shown call does to the tones of the photo:
 * - tones: it edits them, so what it did is told;
 * - slight: it changes little of them (a repair, a blur), and hides no edit beside it;
 * - framing: it leaves less of the photo, or more, and hides no edit beside it;
 * - content: it brings something into the frame with tones of its own;
 * - anew: it may take edits back, or change how far they reach, so the photo is compared from here.
 */
export type Moves = 'tones' | 'slight' | 'framing' | 'content' | 'anew';

const TONAL: Readonly<Record<string, readonly string[]>> = {
  develop: ['adjust_layer'],
  match_layer: ['default'],
  relight: ['render'],
  add_effect: ['shadows_highlights', 'color_lookup', 'equalize'],
};
/** Adjustments made for a look that has few tones: white or gray is what was asked for. */
const DELIBERATE = new Set(['invert', 'threshold', 'posterize', 'gradient_map']);
const SLIGHT = new Set(['retouch', 'text', 'add_effect']);
const FRAMING = new Set(['crop', 'transform_image']);
const ANEW = new Set([
  'open_photo',
  'new_canvas',
  'history',
  'layer',
  'layer_mask',
  'manage_filters',
  'smart_object',
  'bake',
  'convert_mode',
]);

/** A call not named here counts as new content: its tones are then never put down to an edit. */
export function moves(verb: string, op: string): Moves {
  if (verb === 'add_adjustment') return DELIBERATE.has(op) ? 'anew' : 'tones';
  if (Object.hasOwn(TONAL, verb) && TONAL[verb]!.includes(op)) return 'tones';
  if (SLIGHT.has(verb)) return 'slight';
  if (FRAMING.has(verb)) return 'framing';
  return ANEW.has(verb) ? 'anew' : 'content';
}

/** What calls did together: what can't be told apart from an edit of the tones wins over it. */
export function together(did: Iterable<Moves>): Moves | undefined {
  const all = new Set(did);
  return (['anew', 'content', 'tones', 'framing', 'slight'] as const).find((m) => all.has(m));
}

/** Photos remembered at once; the longest unseen goes first. */
const MOST = 100;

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

  /** What was said of the photo and still holds. */
  standing(photo: string): string[] {
    const w = this.photos.get(photo);
    if (!w) return [];
    return [
      ...(w.said.white === undefined
        ? []
        : [
            `${Math.round(w.last.nearWhite)}% of the photo is near white, and it was ${Math.max(0, Math.round(w.start.nearWhite))}%: light parts may be washed out.`,
          ]),
      ...(w.said.black ? ['The blacks are gray, which looks hazy.'] : []),
    ];
  }

  /** The photo was looked at and not edited: the first look is its start. */
  looked(photo: string, now: Tone): void {
    if (this.photos.has(photo)) return;
    this.photos.set(photo, { start: now, last: now, said: {} });
    if (this.photos.size > MOST) this.photos.delete(this.photos.keys().next().value as string);
  }

  /** Calls changed the photo and no picture of it was measured: its start may hold no longer. */
  unseen(photo: string, did: Iterable<Moves>): void {
    if ([...did].some((m) => m !== 'tones' && m !== 'slight')) this.forget(photo);
  }

  /** What to say after a call that left the photo at `now`. Each thing is said once while it holds. */
  after(photo: string, now: Tone, did: Moves, strict = false): string | undefined {
    const washes = strict ? WASHED_STRICT : WASHED;
    const w = this.photos.get(photo);
    if (!w || did === 'anew') {
      // Nothing to compare it with: never seen before the edit, or another state of the photo now.
      this.forget(photo);
      this.looked(photo, now);
      return undefined;
    }
    // Used last, so forgotten last.
    this.photos.delete(photo);
    this.photos.set(photo, w);
    const before = w.last;
    if (did !== 'tones') {
      // A white page or a dark band brings its own tones: they are not the edit's doing.
      const by = minus(now, before);
      w.start = { nearWhite: w.start.nearWhite + by.nearWhite, black: w.start.black + by.black };
    }
    w.last = now;
    const grown = now.nearWhite - w.start.nearWhite;
    const washed = grown >= washes;
    const hazy = w.start.black <= HAD_BLACK && now.black >= GRAY_BLACK;
    if (!washed) delete w.said.white;
    if (!hazy) delete w.said.black;
    if (did !== 'tones') return undefined;
    const say: string[] = [];
    // Only what this call made worse is told of it.
    if (
      washed &&
      now.nearWhite > before.nearWhite &&
      (w.said.white === undefined || now.nearWhite >= w.said.white + washes)
    ) {
      w.said.white = now.nearWhite;
      say.push(
        `${Math.round(now.nearWhite)}% of the photo is near white now; before the edits of its tones it was ${Math.max(0, Math.round(w.start.nearWhite))}%. Light parts may be washing out: look whether the whites keep their texture, and if not, brighten less, or only the dark parts.`
      );
    }
    if (hazy && now.black > before.black && !w.said.black) {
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

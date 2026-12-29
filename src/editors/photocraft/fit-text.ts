/**
 * text fit in PhotoCraft: the largest size at which a text layer's words fit its box. PhotoCraft
 * reports the lines it laid out and leaves out the ones past the box, so each size is tried and
 * read back. The tries run on a duplicate, so the document's History gets one step.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { layerState } from './layers.js';
import { inThrowaway } from './look.js';
import { step } from './steps.js';

/** What type.info says of a text layer, as far as fitting needs it. Lines are in pixels. */
export interface TypeInfo {
  text: string;
  orientation?: string;
  /** Maps the text's own space, where its box and lines are, onto the document. */
  transform?: number[];
  /** Document pixels per point. */
  pxPerPt?: number;
  runs?: Array<{ style?: { size_pt?: number } }>;
  paragraphs?: Array<{ style?: { align?: string } }>;
  shape?: { Box?: { x?: number; y?: number; width: number; height: number } } | string;
  /** start and end count characters (code points) of `text`. */
  lines?: Array<{
    start: number;
    end: number;
    baseline: number;
    descent: number;
    x0: number;
    x1: number;
  }>;
}

export type Fit = 'no' | 'split' | 'whole';

/** Scripts written without spaces: a line may end after any character. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const WORD = /[\p{L}\p{N}\p{M}]/u;
const inWord = (ch: string | undefined) => ch !== undefined && WORD.test(ch) && !UNSPACED.test(ch);

/** Rounding in PhotoCraft's own layout, in pixels. */
const SLACK_PX = 0.5;

/** Whether the text fits its box: not at all, with a word split across lines, or whole. */
export function fitOf(info: TypeInfo): Fit {
  const box = typeof info.shape === 'object' ? info.shape.Box : undefined;
  if (!box) return 'no';
  const chars = [...info.text];
  let length = chars.length;
  while (length > 0 && /\s/u.test(chars[length - 1]!)) length--;
  if (length === 0) return 'whole';
  const lines = (info.lines ?? []).filter((l) => l.start < length);
  const last = lines[lines.length - 1];
  if (!last || last.end < length) return 'no';
  if (last.baseline + last.descent > box.height + SLACK_PX) return 'no';
  // PhotoCraft breaks a line that is too wide wherever it can: one still too wide is a character
  // (an emoji of several code points, a big letter) wider than the box.
  if (lines.some((l) => Math.abs(l.x1 - l.x0) > box.width + SLACK_PX)) return 'no';
  const split = lines.some(
    (l) => l.end < length && inWord(chars[l.end - 1]) && inWord(chars[l.end])
  );
  return split ? 'split' : 'whole';
}

/**
 * The largest size from `min` to `max` that `fits`, in whole pixels (`max` and `min` are tried as
 * given); undefined when not even `min` does.
 */
export async function largest(
  max: number,
  min: number,
  fits: (size: number) => Promise<boolean>
): Promise<number | undefined> {
  if (await fits(max)) return max;
  if (min >= max || !(await fits(min))) return undefined;
  let [lo, hi] = [min, max];
  for (;;) {
    const mid = Math.floor((lo + hi) / 2);
    if (mid <= lo) return lo;
    if (await fits(mid)) lo = mid;
    else hi = mid;
  }
}

export interface FitResult {
  sizePx: number;
  /** False when even the smallest size overflows: the text is left at it, cut off. */
  fitted: boolean;
  /** A word is broken across lines: whole words don't fit at the smallest size. */
  splitsWord: boolean;
}

/** The smallest size tried when none is given, as the text verb says. */
export const DEFAULT_MIN_PX = 8;

const infoOf = (pc: PhotoCraftBackend, layer: number) =>
  pc.command<TypeInfo>('type.info', { layer });

/** Where in the document the text's box starts, and its height; undefined for point text. */
export async function boxOf(
  pc: PhotoCraftBackend,
  layer: number
): Promise<{ corner: [number, number]; height: number } | undefined> {
  const info = await infoOf(pc, layer);
  const box = typeof info.shape === 'object' ? info.shape.Box : undefined;
  if (!box) return undefined;
  const [a, b, c, d, e, f] = info.transform ?? [1, 0, 0, 1, 0, 0];
  const [x, y] = [box.x ?? 0, box.y ?? 0];
  return { corner: [a! * x + c! * y + e!, b! * x + d! * y + f!], height: box.height };
}

/** How the lines of a text layer are aligned ("center"), when all its paragraphs are the same. */
export async function alignOf(pc: PhotoCraftBackend, layer: number): Promise<string | undefined> {
  const all = (await infoOf(pc, layer)).paragraphs?.map((p) => p.style?.align?.toLowerCase());
  return all?.length && all.every((a) => a === all[0]) ? all[0] : undefined;
}

/** What was done so that text shows, and what is said when some of it still doesn't. */
export interface Room {
  grew?: string;
  cutOff?: string;
}

const GREW = 'Its box was too low for the text, so the box is taller now.';
const CUT_OFF =
  'The text does NOT fit its box, so some or all of it does not show: give a wider or taller box, a smaller size_px, or fit true.';

/**
 * Make the box of text that outgrew it as tall as its lines: PhotoCraft draws no line past the box,
 * so bigger letters in a box one line tall vanish. A height the caller gave stays (`mayGrow`
 * false). The tallest box tried is as tall as the page, or twice as tall as it was. Says what was
 * done, and what its box still hides; the engine says what the canvas edge cuts off.
 */
export async function makeRoom(
  pc: PhotoCraftBackend,
  layer: number,
  mayGrow: boolean,
  pageHeight: () => Promise<number>
): Promise<Room> {
  const info = await infoOf(pc, layer);
  const box = typeof info.shape === 'object' ? info.shape.Box : undefined;
  if (!box || /^vertical/i.test(info.orientation ?? '') || fitOf(info) !== 'no') return {};
  const at = mayGrow ? await boxOf(pc, layer) : undefined;
  if (!at) return { cutOff: CUT_OFF };
  const tall = async (height: number) => {
    const s = step('type.edit', { layer, box: [...at.corner, box.width, height] });
    await pc.run('Make room for the text', [s]);
    return infoOf(pc, layer);
  };
  const tried = await tall(Math.max(await pageHeight(), box.height * 2));
  const last = tried.lines?.at(-1);
  if (!last || fitOf(tried) === 'no') return { grew: GREW, cutOff: CUT_OFF };
  await tall(Math.ceil(last.baseline + last.descent) + 1);
  return { grew: GREW };
}

/** The different sizes in the text, in document pixels, largest first. */
function sizesOf(info: TypeInfo): number[] {
  if (!(Number(info.pxPerPt) > 0)) {
    throw new PhotoCraftError(
      'PhotoCraft did not say how large the text is in pixels.',
      'command_failed'
    );
  }
  const sizes = (info.runs ?? []).map((r) => Number(r.style?.size_pt) * info.pxPerPt!);
  return [...new Set(sizes.filter((s) => s > 0))].sort((a, b) => b - a);
}

/**
 * Refuse text that can't be fitted, before anything changes: vertical text, text scaled or turned
 * as a layer (its size isn't in document pixels), and text of several sizes when none is given to
 * set it all to.
 */
export async function requireFittable(
  pc: PhotoCraftBackend,
  layer: number,
  maxPx?: number
): Promise<void> {
  const info = await infoOf(pc, layer);
  const refuse = (why: string) => {
    throw new PhotoCraftError(why, 'bad_input');
  };
  if (/^vertical/i.test(info.orientation ?? '')) {
    refuse('fit works on horizontal text; this layer is vertical. Nothing was changed.');
  }
  const [a, b, c, d] = info.transform ?? [1, 0, 0, 1];
  if ([a! - 1, b!, c!, d! - 1].some((v) => Math.abs(v) > 1e-4)) {
    refuse('fit works on text that has not been scaled or rotated. Nothing was changed.');
  }
  const sizes = sizesOf(info);
  if (maxPx === undefined && sizes.length > 1) {
    refuse(
      `The text has several sizes (${sizes.map((s) => `${Math.round(s)} px`).join(', ')}), and fit sets one: give size_px, the largest to try. Nothing was changed.`
    );
  }
}

/**
 * Shrink the text layer `id` of document `index` to the largest size, at most `maxPx` (default its
 * size now), at which its words fit its box.
 */
export async function fitText(
  pc: PhotoCraftBackend,
  index: number,
  id: number,
  o: { maxPx?: number; minPx?: number }
): Promise<FitResult> {
  const now = await infoOf(pc, id);
  if (typeof now.shape !== 'object' || !now.shape.Box) {
    throw new PhotoCraftError('PhotoCraft gave the text no box to fit.', 'command_failed');
  }
  const max = o.maxPx ?? sizesOf(now)[0];
  const pxPerPt = Number(now.pxPerPt);
  if (max === undefined || !(pxPerPt > 0)) {
    throw new PhotoCraftError('PhotoCraft did not say what size the text is.', 'command_failed');
  }
  const min = Math.min(o.minPx ?? DEFAULT_MIN_PX, max);
  const style = (layer: number, px: number) => step('type.setStyle', { layer, size: px / pxPerPt });

  const at = (await layerState(pc)).all.findIndex((l) => l.id === id);
  const sizePx = await inThrowaway(
    pc,
    index,
    () => pc.command('image.duplicate', { name: 'Editmamei fit', mergedOnly: false }),
    async () => {
      // The duplicate's layers walk in the same order; its ids are its own.
      const copy = (await layerState(pc)).all[at];
      if (copy?.kind !== 'Type') {
        throw new PhotoCraftError('PhotoCraft made no copy of the text.', 'command_failed');
      }
      const tried = new Map<number, Fit>();
      const fitAt = async (px: number): Promise<Fit> => {
        const known = tried.get(px);
        if (known) return known;
        const s = style(copy.id, px);
        await pc.command(s.id, s.params);
        const fit = fitOf(await infoOf(pc, copy.id));
        tried.set(px, fit);
        return fit;
      };
      const whole = await largest(max, min, async (px) => (await fitAt(px)) === 'whole');
      return whole ?? (await largest(max, min, async (px) => (await fitAt(px)) !== 'no')) ?? min;
    }
  );
  // The document has to be the active one again: the layer's id can mean another layer elsewhere.
  await pc.editing(index);
  await pc.run('Fit text', [style(id, sizePx)]);
  const set = await infoOf(pc, id);
  const fit = fitOf(set);
  return { sizePx: sizesOf(set)[0] ?? sizePx, fitted: fit !== 'no', splitsWord: fit === 'split' };
}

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
  /** Document pixels per point. */
  pxPerPt?: number;
  runs?: Array<{ style?: { size_pt?: number } }>;
  shape?: { Box?: { width: number; height: number } } | string;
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
  // One character alone on its line and still too wide: no line break can help it.
  if (lines.some((l) => l.end - l.start === 1 && l.x1 - l.x0 > box.width + SLACK_PX)) return 'no';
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
  const infoOf = (layer: number) => pc.command<TypeInfo>('type.info', { layer });
  const now = await infoOf(id);
  if (/^vertical/i.test(now.orientation ?? '')) {
    throw new PhotoCraftError('fit works on horizontal text; this layer is vertical.', 'bad_input');
  }
  if (typeof now.shape !== 'object' || !now.shape.Box) {
    throw new PhotoCraftError('PhotoCraft gave the text no box to fit.', 'command_failed');
  }
  const pxPerPt = now.pxPerPt || 1;
  const sizes = (now.runs ?? []).map((r) => Number(r.style?.size_pt)).filter((s) => s > 0);
  const max = o.maxPx ?? Math.max(...sizes, 0) * pxPerPt;
  if (!(max > 0)) {
    throw new PhotoCraftError('PhotoCraft did not say what size the text is.', 'command_failed');
  }
  const min = Math.min(o.minPx ?? DEFAULT_MIN_PX, max);
  const style = (layer: number, px: number) => step('type.setStyle', { layer, size: px / pxPerPt });

  const at = (await layerState(pc)).all.findIndex((l) => l.id === id);
  const found = await inThrowaway(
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
        const fit = fitOf(await infoOf(copy.id));
        tried.set(px, fit);
        return fit;
      };
      const whole = await largest(max, min, async (px) => (await fitAt(px)) === 'whole');
      if (whole !== undefined) return { sizePx: whole, fitted: true, splitsWord: false };
      const split = await largest(max, min, async (px) => (await fitAt(px)) !== 'no');
      return { sizePx: split ?? min, fitted: split !== undefined, splitsWord: split !== undefined };
    }
  );
  await pc.run('Fit text', [style(id, found.sizePx)]);
  return found;
}

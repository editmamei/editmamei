/**
 * Cut one thing out of a picture with the local models: the object finder when it is named, then
 * the segmenter inside its box (or at a point). Shared by every editor whose own selections can't
 * do it; the caller brings the picture and loads the mask.
 */
import type { DecodedImage } from './runtime.js';
import { detectObjects } from './object-detector.js';
import { knownObject, unknownObject } from './object-labels.js';
import type { OnnxSamSegmenter } from './sam-segmenter.js';
import { looksLikeSky, refineSky, skyPoints } from './sky.js';
import { Logger } from '../utils/logger.js';

const logger = new Logger('cut-object');

/**
 * What to cut out, in document pixels: a box, a point (with an optional one to leave out), a label,
 * what the photo is mainly of, or the sky, which no box fits and the object finder has no name for.
 */
export type ObjectPrompt =
  | { box: [number, number, number, number] }
  | { point: [number, number]; exclude?: [number, number] }
  | { label: string; which?: string }
  | { main: true }
  | { sky: true };

type Box = [number, number, number, number];

export class CutObjectError extends Error {
  constructor(
    message: string,
    /** bad_input: another call can work. nothing_found: the model saw no object there. */
    readonly code: 'bad_input' | 'nothing_found'
  ) {
    super(message);
    this.name = 'CutObjectError';
  }
}

/** Said when nothing at the top of the photo looks like a sky. */
export const NO_SKY =
  'No sky was found at the top of this photo. If there is one, take it with mode=magic_wand and a point on it, or mode=object and a region around it.';

/** Said when the object finder knows nothing in the photo. */
export const NO_MAIN =
  'The object finder knows nothing in this photo. Give a point or region on the thing instead.';

/** Said when the segmenter outlines nothing at the box or point it was given. */
export const NOTHING_THERE = 'The AI found nothing there. Nothing is selected.';

/** What has hair or fur, which the segmenter gives a smooth outline. */
const HAIRY = new Set(['person', 'cat', 'dog', 'horse', 'sheep', 'cow', 'bear']);
/**
 * How far hair reaches beyond a smooth outline, as a share of the thing's shorter side. Wider takes
 * in clothes and skin, whose edges then smear.
 */
const HAIR = 0.03;

/** How far to look for hair around the thing in `box`, in document pixels, when it can have any. */
export function hairReach(label: string, box: readonly number[]): number | undefined {
  const px = Math.round(Math.min(box[2]! - box[0]!, box[3]! - box[1]!) * HAIR);
  return HAIRY.has(label) && px >= 1 ? Math.min(px, 250) : undefined;
}

type Found = { label: string; bbox: number[]; confidence: number };
const areaOf = (b: readonly number[]) => (b[2]! - b[0]!) * (b[3]! - b[1]!);

/** What two boxes share, of what they cover together. */
function shared(a: readonly number[], b: readonly number[]): number {
  const w = Math.min(a[2]!, b[2]!) - Math.max(a[0]!, b[0]!);
  const h = Math.min(a[3]!, b[3]!) - Math.max(a[1]!, b[1]!);
  const both = w > 0 && h > 0 ? w * h : 0;
  return both / (areaOf(a) + areaOf(b) - both);
}

/** The most of one kind that a photo is mainly of: past that they are a crowd. */
const MOST_MAIN = 6;
/** How sure the finder has to be of the subject, and surer of one with less than this share of the photo. */
const SURE = 0.5;
const SMALL = { share: 0.05, confidence: 0.8 };
/** A person counts for more than a thing of the same size. */
const PERSON = 1.5;

/**
 * What the photo is mainly of: the surest, biggest and most central thing, and others of its kind
 * at least half its size, such as the people of a group.
 */
export function pickMain<T extends Found>(hits: T[], photo: { width: number; height: number }) {
  const weight = ({ label, bbox: b, confidence }: T) => {
    const away = Math.hypot((b[0]! + b[2]!) / photo.width - 1, (b[1]! + b[3]!) / photo.height - 1);
    const who = label === 'person' ? PERSON : 1;
    return who * confidence * Math.sqrt(areaOf(b)) * (1 - 0.4 * away);
  };
  const small = SMALL.share * photo.width * photo.height;
  const [main, ...rest] = hits
    .filter((h) => h.confidence >= (areaOf(h.bbox) >= small ? SURE : SMALL.confidence))
    .sort((a, b) => weight(b) - weight(a));
  if (!main) return [];
  return [
    main,
    ...rest.filter((h) => h.label === main.label && areaOf(h.bbox) >= areaOf(main.bbox) / 2),
  ].slice(0, MOST_MAIN);
}

/** Which of several found objects: best (surest), a side, a size, or a left-to-right index. */
export function pickObject<T extends { bbox: number[]; confidence: number }>(
  hits: T[],
  which = 'best'
): T | undefined {
  const by = (f: (h: T) => number) => [...hits].sort((a, b) => f(a) - f(b));
  const [x1, y1, x2, y2] = [0, 1, 2, 3];
  const area = (h: T) => (h.bbox[x2] - h.bbox[x1]) * (h.bbox[y2] - h.bbox[y1]);
  switch (which) {
    case 'best':
      return by((h) => -h.confidence)[0];
    case 'leftmost':
      return by((h) => h.bbox[x1])[0];
    case 'rightmost':
      return by((h) => -h.bbox[x2])[0];
    case 'topmost':
      return by((h) => h.bbox[y1])[0];
    case 'bottommost':
      return by((h) => -h.bbox[y2])[0];
    case 'largest':
      return by((h) => -area(h))[0];
    case 'smallest':
      return by(area)[0];
  }
  if (/^\d+$/.test(which)) return by((h) => h.bbox[x1])[Number(which)];
  throw new CutObjectError(
    `which must be best, leftmost, rightmost, topmost, bottommost, largest, smallest or an index; got ${which}.`,
    'bad_input'
  );
}

export interface CutObject {
  /** 255 on the object and 0 elsewhere, `width` x `height`; a sky's edge is in between. */
  gray: Uint8Array;
  width: number;
  height: number;
  /** The segmenter's own estimate of how good the mask is, 0 to 1. */
  quality: number;
  /** Share of the picture the object covers, 0 to 1. */
  coverage: number;
  /** How the object was found (label: its box and confidence). */
  found: Record<string, unknown>;
  /** How far around the outline to look for hair or fur, in document pixels, when it can have any. */
  hair?: number;
}

/** A piece apart from the object with less than this share of its biggest piece is a speck, not a part of it. */
const SPECK = 0.005;

/** Takes the specks out of a mask of 0 and 1, in place: loose bits of what is behind the object. */
export function dropSpecks(mask: Uint8Array, width: number, height: number): void {
  // Runs of each row, joined to those they touch in the row above, corners too.
  const from: number[] = [];
  const to: number[] = [];
  const parent: number[] = [];
  const area: number[] = [];
  const root = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  let above = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const first = from.length;
    let near = above;
    for (let x = 0; x < width; x++) {
      if (!mask[row + x]) continue;
      const start = x;
      while (x < width && mask[row + x]) x++;
      const me = from.length;
      from.push(row + start);
      to.push(row + x);
      parent.push(me);
      area.push(x - start);
      while (near < first && to[near]! + width < row + start) near++;
      for (let i = near; i < first && from[i]! + width <= row + x; i++) {
        const [a, b] = [root(i), root(me)];
        if (a === b) continue;
        parent[b] = a;
        area[a]! += area[b]!;
      }
    }
    above = first;
  }
  const biggest = area.reduce((most, n, i) => (parent[i] === i && n > most ? n : most), 0);
  for (let i = 0; i < from.length; i++) {
    if (area[root(i)]! < biggest * SPECK) mask.fill(0, from[i], to[i]);
  }
}

/** A gray picture at the size asked for, blended between its pixels. */
function graySized(gray: Uint8Array, w: number, h: number, width: number, height: number) {
  if (w === width && h === height) return gray;
  const out = new Uint8Array(width * height);
  const along = (at: number, from: number, to: number) => {
    const v = Math.min(from - 1, Math.max(0, ((at + 0.5) * from) / to - 0.5));
    const low = Math.floor(v);
    return { low, high: Math.min(from - 1, low + 1), part: v - low };
  };
  const cols = Array.from({ length: width }, (_, x) => along(x, w, width));
  for (let y = 0; y < height; y++) {
    const { low, high, part } = along(y, h, height);
    for (let x = 0; x < width; x++) {
      const c = cols[x];
      const row = (r: number) => gray[r * w + c.low] * (1 - c.part) + gray[r * w + c.high] * c.part;
      out[y * width + x] = Math.round(row(low) * (1 - part) + row(high) * part);
    }
  }
  return out;
}

/** The sky of `img`: the segmenter finds it, and its edge comes from the picture's own colors. */
async function cutSky(
  sam: Pick<OnnxSamSegmenter, 'encodeImage' | 'segmentPointsAt'>,
  img: DecodedImage,
  document: { width: number; height: number }
): Promise<CutObject> {
  const { width: w, height: h } = img;
  const none = () => new CutObjectError(NO_SKY, 'nothing_found');
  const points = skyPoints(img);
  if (!points.length) throw none();
  const m = await sam.segmentPointsAt(
    await sam.encodeImage(img),
    points.map(([x, y]) => ({ x, y })),
    [],
    w,
    h
  );
  dropSpecks(m.mask, w, h);
  if (!looksLikeSky(m.mask, img)) throw none();
  const soft = refineSky(m.mask, img);
  const coverage = soft.reduce((sum, v) => sum + v, 0) / 255 / soft.length;
  return {
    gray: graySized(soft, w, h, document.width, document.height),
    ...document,
    quality: Number(m.iou.toFixed(3)),
    coverage: Number(coverage.toFixed(4)),
    found: { prompt: 'sky' },
  };
}

/**
 * Take a mask that stops just short of the photo's own edge out to it, in place. The segmenter draws
 * on a grid of 256 cells along the longer side, and what the photo cuts off comes out up to one cell
 * short of the edge (at most 10 px of 3840 on the photos measured). A thing that really ends within
 * a cell of the edge is taken to it as well: a strip of 0.4% of the photo at most.
 */
export function reachEdges(mask: Uint8Array, w: number, h: number): void {
  const cell = Math.round(Math.max(w, h) / 256);
  const close = (from: number, step: number) => {
    for (let k = 0; k <= cell; k++) {
      if (!mask[from + k * step]) continue;
      for (let j = 0; j < k; j++) mask[from + j * step] = 1;
      return;
    }
  };
  if (cell >= h || cell >= w) return;
  for (let x = 0; x < w; x++) {
    close(x, w);
    close((h - 1) * w + x, -w);
  }
  for (let y = 0; y < h; y++) {
    close(y * w, 1);
    close(y * w + w - 1, -1);
  }
}

/** Cut the prompted object out of `img`, a picture of a `document`-sized photo; the mask is that size. */
export async function cutObject(
  sam: Pick<OnnxSamSegmenter, 'encodeImage' | 'segmentBox' | 'segmentPointsAt'>,
  img: DecodedImage,
  document: { width: number; height: number },
  prompt: ObjectPrompt,
  /** Also look at what is inside a box, to say whether it has hair. A label always says so. */
  opts: { hair?: boolean } = {}
): Promise<CutObject> {
  if ('sky' in prompt) return cutSky(sam, img, document);
  const { width: w, height: h } = document;
  const boxed = async (box: Box) => sam.segmentBox(await sam.encodeImage(img), box, w, h);
  /** What the object finder sees, in document pixels. */
  const seen = async () =>
    (await detectObjects('', { threshold: 0.3 }, img)).objects.map((o) => ({
      ...o,
      bbox: o.bbox.map((v, i) => (v * (i % 2 ? h : w)) / (i % 2 ? img.height : img.width)) as Box,
    }));
  let hair: number | undefined;
  let mask: { mask: Uint8Array; width: number; height: number; iou: number };
  let found: Record<string, unknown>;
  if ('box' in prompt) {
    mask = await boxed(prompt.box);
    found = { prompt: 'box', box: prompt.box };
    if (opts.hair) {
      // Only for a finer edge: the box alone is enough to select by.
      const near = await seen().catch((e: unknown) => {
        logger.warn('The object finder failed, so hair and fur are not followed:', e);
        return [];
      });
      const [in_] = near
        .filter((o) => shared(o.bbox, prompt.box) >= 0.5)
        .sort((a, b) => shared(b.bbox, prompt.box) - shared(a.bbox, prompt.box));
      if (in_) hair = hairReach(in_.label, in_.bbox);
    }
  } else if ('point' in prompt) {
    const [x, y] = prompt.point;
    const bg = prompt.exclude ? [{ x: prompt.exclude[0], y: prompt.exclude[1] }] : [];
    mask = await sam.segmentPointsAt(await sam.encodeImage(img), [{ x, y }], bg, w, h);
    found = { prompt: 'point', point: [x, y] };
  } else if ('main' in prompt) {
    const main = pickMain(await seen(), document);
    if (!main.length) throw new CutObjectError(NO_MAIN, 'nothing_found');
    const [first, ...others] = main as [(typeof main)[number], ...typeof main];
    mask = await boxed(first.bbox);
    for (const o of others) {
      const more = await boxed(o.bbox);
      for (let i = 0; i < more.mask.length; i++) if (more.mask[i]) mask.mask[i] = 1;
      mask.iou = Math.min(mask.iou, more.iou);
    }
    hair = hairReach(first.label, first.bbox);
    found = {
      prompt: 'main',
      label: first.label,
      of: main.length,
      confidence: Number(first.confidence.toFixed(2)),
      box: first.bbox.map(Math.round),
    };
  } else {
    const words = prompt.label.trim();
    const want = knownObject(words);
    if (!want) {
      throw new CutObjectError(
        `${unknownObject(words)} Or give a point or region on it instead.`,
        'bad_input'
      );
    }
    const all = await seen();
    const matches = all.filter((o) => o.label === want);
    if (!matches.length) {
      const others = [...new Set(all.map((o) => o.label))];
      throw new CutObjectError(
        `No ${want} found in the image${others.length ? ` (found: ${others.join(', ')})` : ''}. Give a point or region on it instead.`,
        'bad_input'
      );
    }
    const hit = pickObject(matches, prompt.which);
    if (!hit) {
      throw new CutObjectError(
        `Only ${matches.length} ${want} found; there is no number ${prompt.which}.`,
        'bad_input'
      );
    }
    mask = await boxed(hit.bbox);
    hair = hairReach(want, hit.bbox);
    found = {
      prompt: 'label',
      label: want,
      of: matches.length,
      confidence: Number(hit.confidence.toFixed(2)),
      box: hit.bbox.map(Math.round),
    };
  }
  dropSpecks(mask.mask, mask.width, mask.height);
  // A point to leave out may lie in that strip.
  if (!('exclude' in prompt && prompt.exclude)) reachEdges(mask.mask, mask.width, mask.height);
  let on = 0;
  const gray = new Uint8Array(mask.width * mask.height);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = mask.mask[i] ? 255 : 0;
    on += mask.mask[i]!;
  }
  if (on === 0) {
    throw new CutObjectError(NOTHING_THERE, 'nothing_found');
  }
  return {
    gray,
    width: mask.width,
    height: mask.height,
    quality: Number(mask.iou.toFixed(3)),
    coverage: Number((on / gray.length).toFixed(4)),
    found,
    ...(hair === undefined ? {} : { hair }),
  };
}

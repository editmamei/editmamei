/**
 * Cut one thing out of a picture with the local models: the object finder when it is named, then
 * the segmenter inside its box (or at a point). Shared by every editor whose own selections can't
 * do it; the caller brings the picture and loads the mask.
 */
import type { DecodedImage } from './runtime.js';
import { detectObjects } from './object-detector.js';
import { knownObject, unknownObject } from './object-labels.js';
import type { OnnxSamSegmenter } from './sam-segmenter.js';

/** What to cut out, in document pixels: a box, a point (with an optional one to leave out), or a label. */
export type ObjectPrompt =
  | { box: [number, number, number, number] }
  | { point: [number, number]; exclude?: [number, number] }
  | { label: string; which?: string };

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
  /** 255 on the object and 0 elsewhere, `width` x `height`. */
  gray: Uint8Array;
  width: number;
  height: number;
  /** The segmenter's own estimate of how good the mask is, 0 to 1. */
  quality: number;
  /** Share of the picture the object covers, 0 to 1. */
  coverage: number;
  /** How the object was found (label: its box and confidence). */
  found: Record<string, unknown>;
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

/** Cut the prompted object out of `img`, a picture of a `document`-sized photo; the mask is that size. */
export async function cutObject(
  sam: Pick<OnnxSamSegmenter, 'encodeImage' | 'segmentBox' | 'segmentPointsAt'>,
  img: DecodedImage,
  document: { width: number; height: number },
  prompt: ObjectPrompt
): Promise<CutObject> {
  const { width: w, height: h } = document;
  const boxed = async (box: Box) => sam.segmentBox(await sam.encodeImage(img), box, w, h);
  let mask: { mask: Uint8Array; width: number; height: number; iou: number };
  let found: Record<string, unknown>;
  if ('box' in prompt) {
    mask = await boxed(prompt.box);
    found = { prompt: 'box', box: prompt.box };
  } else if ('point' in prompt) {
    const [x, y] = prompt.point;
    const bg = prompt.exclude ? [{ x: prompt.exclude[0], y: prompt.exclude[1] }] : [];
    mask = await sam.segmentPointsAt(await sam.encodeImage(img), [{ x, y }], bg, w, h);
    found = { prompt: 'point', point: [x, y] };
  } else {
    const words = prompt.label.trim();
    const want = knownObject(words);
    if (!want) {
      throw new CutObjectError(
        `${unknownObject(words)} Or give a point or region on it instead.`,
        'bad_input'
      );
    }
    const det = await detectObjects('', { threshold: 0.3 }, img);
    const matches = det.objects
      .filter((o) => o.label === want)
      .map((o) => ({
        ...o,
        bbox: o.bbox.map((v, i) => (v * (i % 2 ? h : w)) / (i % 2 ? img.height : img.width)) as Box,
      }));
    if (!matches.length) {
      const seen = [...new Set(det.objects.map((o) => o.label))];
      throw new CutObjectError(
        `No ${want} found in the image${seen.length ? ` (found: ${seen.join(', ')})` : ''}. Give a point or region on it instead.`,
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
    found = {
      prompt: 'label',
      label: want,
      of: matches.length,
      confidence: Number(hit.confidence.toFixed(2)),
      box: hit.bbox.map(Math.round),
    };
  }
  dropSpecks(mask.mask, mask.width, mask.height);
  let on = 0;
  const gray = new Uint8Array(mask.width * mask.height);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = mask.mask[i] ? 255 : 0;
    on += mask.mask[i]!;
  }
  if (on === 0) {
    throw new CutObjectError('The AI found nothing there. Nothing is selected.', 'nothing_found');
  }
  return {
    gray,
    width: mask.width,
    height: mask.height,
    quality: Number(mask.iou.toFixed(3)),
    coverage: Number((on / gray.length).toFixed(4)),
    found,
  };
}

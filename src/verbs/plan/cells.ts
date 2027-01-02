/**
 * A photo as a small grid of colors, read off the picture an answer carries: enough to tell what an
 * edit did to a part of it, and small enough to keep for every open photo.
 */
import { decode } from 'jpeg-js';
import type { ToolResult } from '../../core/tool-registry.js';
import type { Box } from '../correct/read.js';

export interface Cells {
  readonly width: number;
  readonly height: number;
  /** Red, green and blue of each cell, row by row. */
  readonly rgb: Uint8Array;
}

/** Lightness 0-100, then green to red, then blue to yellow. */
export type Lab = readonly [number, number, number];

/** The grid's long side. */
const LONG = 96;
/** The pictures measured are small; a larger one is not worth the time. */
const MAX_PIXELS = 3_000_000;

export function cellsOf(jpeg: Buffer): Cells | undefined {
  try {
    const picture = decode(jpeg, {
      useTArray: true,
      formatAsRGBA: false,
      maxResolutionInMP: MAX_PIXELS / 1e6,
      maxMemoryUsageInMB: 64,
    });
    const { width: w, height: h, data } = picture;
    if (!w || !h) return undefined;
    const k = Math.min(1, LONG / Math.max(w, h));
    const width = Math.max(1, Math.round(w * k));
    const height = Math.max(1, Math.round(h * k));
    const sums = new Float64Array(width * height * 3);
    const counts = new Uint32Array(width * height);
    for (let y = 0; y < h; y++) {
      const row = Math.min(height - 1, Math.floor((y * height) / h)) * width;
      for (let x = 0; x < w; x++) {
        const at = row + Math.min(width - 1, Math.floor((x * width) / w));
        const from = (y * w + x) * 3;
        counts[at]!++;
        for (let c = 0; c < 3; c++) sums[at * 3 + c]! += data[from + c]!;
      }
    }
    const rgb = new Uint8Array(sums.length);
    for (let i = 0; i < rgb.length; i++) rgb[i] = Math.round(sums[i]! / counts[(i / 3) | 0]!);
    return { width, height, rgb };
  } catch {
    return undefined;
  }
}

/** The cells of the first JPEG in a result. */
export function cellsIn(result: ToolResult | undefined): Cells | undefined {
  const image = (result?.content ?? []).find(
    (c) => c.type === 'image' && c.mimeType === 'image/jpeg'
  );
  return image?.type === 'image' ? cellsOf(Buffer.from(image.data, 'base64')) : undefined;
}

const linear = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const root = (t: number): number =>
  t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 / 116) * t + 4 / 29;

export function labOf(r: number, g: number, b: number): Lab {
  const [R, G, B] = [linear(r), linear(g), linear(b)];
  const x = root((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047);
  const y = root(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const z = root((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const cell = (c: Cells, i: number): Lab =>
  labOf(c.rgb[i * 3]!, c.rgb[i * 3 + 1]!, c.rgb[i * 3 + 2]!);

/** Which cells a part of the photo covers, given in shares of its sides; all of them without one. */
function cellsAt(c: Cells, part?: Box): number[] {
  const side = (from: number, length: number, most: number): [number, number] => {
    const start = Math.min(most - 1, Math.max(0, Math.floor(from * most)));
    return [start, Math.min(most, Math.max(start + 1, Math.ceil((from + length) * most)))];
  };
  const [x0, x1] = part ? side(part.x, part.width, c.width) : [0, c.width];
  const [y0, y1] = part ? side(part.y, part.height, c.height) : [0, c.height];
  const out: number[] = [];
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) out.push(y * c.width + x);
  return out;
}

export const colorsIn = (c: Cells, part?: Box): Lab[] => cellsAt(c, part).map((i) => cell(c, i));

export const median = (values: readonly number[]): number => {
  const v = [...values].sort((a, b) => a - b);
  const at = v.length >> 1;
  return v.length % 2 ? v[at]! : (v[at - 1]! + v[at]!) / 2;
};

export const meanLab = (colors: readonly Lab[]): Lab => {
  const sum = [0, 0, 0];
  for (const c of colors) for (let i = 0; i < 3; i++) sum[i]! += c[i]!;
  return [sum[0]! / colors.length, sum[1]! / colors.length, sum[2]! / colors.length];
};

/** A part of a grid (in shares of its sides) as a grid of `width` by `height`, by the area each cell covers. */
function resampled(c: Cells, part: Box, width: number, height: number): Cells {
  const spans = (from: number, length: number, most: number, count: number) =>
    Array.from({ length: count }, (_, i) => {
      const lo = Math.min(most - 1e-6, Math.max(0, (from + (length * i) / count) * most));
      const hi = Math.min(most, Math.max(lo + 1e-6, (from + (length * (i + 1)) / count) * most));
      const out: [number, number][] = [];
      for (let k = Math.floor(lo); k < hi; k++)
        out.push([k, Math.min(hi, k + 1) - Math.max(lo, k)]);
      return out;
    });
  const columns = spans(part.x, part.width, c.width, width);
  const rows = spans(part.y, part.height, c.height, height);
  const rgb = new Uint8Array(width * height * 3);
  rows.forEach((row, y) =>
    columns.forEach((column, x) => {
      const sum = [0, 0, 0];
      let area = 0;
      for (const [j, h] of row) {
        for (const [i, w] of column) {
          area += w * h;
          for (let k = 0; k < 3; k++) sum[k]! += c.rgb[(j * c.width + i) * 3 + k]! * w * h;
        }
      }
      for (let k = 0; k < 3; k++) rgb[(y * width + x) * 3 + k] = Math.round(sum[k]! / area);
    })
  );
  return { width, height, rgb };
}

const cellsOver = (share: number, most: number): number =>
  Math.max(1, Math.min(most, Math.round(share * most)));

/** The part of the photo in `part` (in shares of its sides), as a grid of its own. */
export const croppedTo = (c: Cells, part: Box): Cells =>
  resampled(c, part, cellsOver(part.width, c.width), cellsOver(part.height, c.height));

/** So far may two pictures of one frame differ in shape: both sides were rounded, at two sizes. */
const SAME_SHAPE = 0.05;

export const sameShape = (a: Cells, b: Cells): boolean =>
  Math.abs(a.width / a.height / (b.width / b.height) - 1) <= SAME_SHAPE;

const ALL: Box = { x: 0, y: 0, width: 1, height: 1 };

/** Both on the coarser of their two grids, or undefined when the two have not the same shape. */
function onOneGrid(a: Cells, b: Cells): [Cells, Cells] | undefined {
  if (a.width === b.width && a.height === b.height) return [a, b];
  if (!sameShape(a, b)) return undefined;
  const { width, height } = a.width * a.height <= b.width * b.height ? a : b;
  const fit = (c: Cells): Cells =>
    c.width === width && c.height === height ? c : resampled(c, ALL, width, height);
  return [fit(a), fit(b)];
}

/** Averages of larger cells: fine detail is as blurred in one grid as in the other. */
const wider = (c: Cells): Cells =>
  resampled(c, ALL, Math.ceil(c.width / 3), Math.ceil(c.height / 3));

/**
 * Two pictures of one frame as grids whose averages can be held against each other. `moved`: the
 * frame was cropped, which blurs the one that was cropped along with it. Undefined when the shapes
 * differ.
 */
export function alike(a: Cells, b: Cells, moved: boolean): [Cells, Cells] | undefined {
  const grids = onOneGrid(a, b);
  return grids && moved ? [wider(grids[0]), wider(grids[1])] : grids;
}

/** Each cell of a grid as the range of colors in it and the cells around it. */
function rangesOf(c: Cells): { low: Lab; high: Lab }[] {
  const colors = colorsIn(c);
  return colors.map((_, i) => {
    const [x, y] = [i % c.width, Math.floor(i / c.width)];
    const low: [number, number, number] = [Infinity, Infinity, Infinity];
    const high: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let j = Math.max(0, y - 1); j <= Math.min(c.height - 1, y + 1); j++) {
      for (let k = Math.max(0, x - 1); k <= Math.min(c.width - 1, x + 1); k++) {
        colors[j * c.width + k]!.forEach((v, n) => {
          low[n] = Math.min(low[n]!, v);
          high[n] = Math.max(high[n]!, v);
        });
      }
    }
    return { low, high };
  });
}

/**
 * How far a part is from how it was: each cell on its own, on average. `moved`: the frame was
 * cropped, so the cells lie up to one off where they were. Then a color found beside a cell counts
 * as its own, and the part's averages say whether the whole of it changed. Undefined when
 * the shapes differ.
 */
export function changeIn(before: Cells, now: Cells, part?: Box, moved = false): number | undefined {
  const grids = onOneGrid(before, now);
  if (!grids) return undefined;
  const [was, is] = grids;
  const [a, b] = [colorsIn(was, part), colorsIn(is, part)];
  const mean = (d: readonly number[]): number => d.reduce((s, v) => s + v, 0) / d.length;
  if (!moved) return mean(a.map((c, i) => Math.hypot(...c.map((v, k) => v - b[i]![k]!))));
  const ranges = rangesOf(was);
  const at = cellsAt(was, part);
  const beside = mean(
    b.map((c, i) => {
      const { low, high } = ranges[at[i]!]!;
      return Math.hypot(...c.map((v, k) => Math.max(0, low[k]! - v, v - high[k]!)));
    })
  );
  const [before3, now3] = [colorsIn(wider(was), part), colorsIn(wider(is), part)];
  const [from, to] = [meanLab(before3), meanLab(now3)];
  // Opposite colors cancel out in an average, so how colorful it is counts by itself.
  const strength = (c: readonly Lab[]): number => mean(c.map((l) => Math.hypot(l[1], l[2])));
  return Math.max(
    beside,
    Math.hypot(...from.map((v, k) => v - to[k]!)),
    Math.abs(strength(now3) - strength(before3))
  );
}

/** Under this much color a cell counts as gray or white. */
const GRAY = 7;
/** Under this share of the photo, its grays say too little of the whole. */
const ENOUGH = 0.02;

/**
 * How the parts that were gray or white moved in color: a cast the photo did not have. Undefined
 * when it had too few of them, or the two pictures show different parts of it.
 */
export function castBetween(before: Cells, now: Cells): { a: number; b: number } | undefined {
  const grids = onOneGrid(before, now);
  if (!grids) return undefined;
  const [was, is] = grids;
  const count = was.width * was.height;
  const a: number[] = [];
  const b: number[] = [];
  for (let i = 0; i < count; i++) {
    const from = cell(was, i);
    if (Math.hypot(from[1], from[2]) >= GRAY || from[0] <= 20 || from[0] >= 97) continue;
    const to = cell(is, i);
    // Near black and near white hold no color to read.
    if (to[0] <= 8 || to[0] >= 99) continue;
    a.push(to[1] - from[1]);
    b.push(to[2] - from[2]);
  }
  if (a.length < count * ENOUGH) return undefined;
  return { a: median(a), b: median(b) };
}

/** Where each color word ends, in degrees around the two color axes: for a slight tint, and for a strong color. */
const HUES: readonly (readonly [slight: number, strong: number, word: string])[] = [
  [20, 47, 'red'],
  [60, 75, 'orange'],
  [114, 114, 'yellow'],
  [195, 195, 'green'],
  [235, 235, 'cyan'],
  [288, 308, 'blue'],
  [335, 335, 'purple'],
  [360, 360, 'pink'],
];
/** From here on a color is a strong one, such as a red cup and not a white one in warm light. */
const STRONG = 41;

/** The everyday word for a color, from its place on the two color axes. */
export function hueWord(a: number, b: number): string {
  const degrees = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  const strong = Math.hypot(a, b) >= STRONG;
  return HUES.find(([slight, full]) => degrees < (strong ? full : slight))![2];
}

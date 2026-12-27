/**
 * A small picture of a photo file, made here with no editor open. JPEG and PNG are read themselves. Raw files, layered
 * files, TIFF and some HEIC carry a small JPEG inside, and that is shown. The other types have none.
 */
import { readFile, stat } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import { decode } from 'jpeg-js';
import { parseTiff } from '../utils/exif-reader.js';
import { extOf, isRaw } from './kinds.js';
import { jpegSize, readHead } from './photo-facts.js';
import { decodeSmallJpeg, type SmallPicture } from './small-jpeg.js';

const MAX_FILE = 80 * 1024 * 1024;
/** How far into a file its small picture is looked for. */
const EMBEDDED_WITHIN = 6 * 1024 * 1024;
/** Decoded whole when an eighth of it would be too small to look at. */
const MAX_WHOLE_PIXELS = 4_000_000;
const MAX_PNG_BYTES = 200 * 1024 * 1024;
/** A PNG of one bit a pixel holds far more pixels than bytes, and each is drawn, so they have limits of their own. */
const MAX_PNG_PIXELS = 100_000_000;
const MAX_PNG_SIDE = 65_535;
const CARRIES_ONE = new Set(['psd', 'psb', 'tif', 'tiff', 'heic', 'heif', 'hif']);

/** Adds a picture up into a smaller one, row by row, so that a large one never has to be held whole. */
class Shrinker {
  readonly width: number;
  readonly height: number;
  private readonly sums: Float64Array;
  private readonly counts: Uint32Array;

  constructor(
    private readonly fromWidth: number,
    private readonly fromHeight: number,
    side: number
  ) {
    const by = Math.min(1, side / Math.max(fromWidth, fromHeight));
    this.width = Math.max(1, Math.round(fromWidth * by));
    this.height = Math.max(1, Math.round(fromHeight * by));
    this.sums = new Float64Array(this.width * this.height * 3);
    this.counts = new Uint32Array(this.width * this.height);
  }

  /** `row` is RGBA. See-through parts show a light checkered ground. */
  add(y: number, row: Uint8Array): void {
    const ty = Math.floor((y * this.height) / this.fromHeight);
    for (let x = 0, s = 0; x < this.fromWidth; x++, s += 4) {
      const tx = Math.floor((x * this.width) / this.fromWidth);
      const to = ty * this.width + tx;
      const a = row[s + 3] / 255;
      const ground = a === 1 ? 0 : (1 - a) * (((tx >> 3) + (ty >> 3)) & 1 ? 205 : 170);
      this.sums[to * 3] += row[s] * a + ground;
      this.sums[to * 3 + 1] += row[s + 1] * a + ground;
      this.sums[to * 3 + 2] += row[s + 2] * a + ground;
      this.counts[to]++;
    }
  }

  done(): SmallPicture {
    const data = new Uint8Array(this.sums.length);
    for (let i = 0; i < data.length; i++)
      data[i] = Math.round(this.sums[i] / (this.counts[Math.floor(i / 3)] || 1));
    return { width: this.width, height: this.height, data };
  }
}

/** `data` is 3 or 4 bytes a pixel. */
function shrink(
  from: { width: number; height: number; data: Uint8Array },
  side: number
): SmallPicture {
  const { width, height, data } = from;
  const each = data.length / (width * height);
  const out = new Shrinker(width, height, side);
  const row = new Uint8Array(width * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++)
      for (let c = 0; c < each; c++) row[x * 4 + c] = data[(y * width + x) * each + c];
    out.add(y, row);
  }
  return out.done();
}

/** Turned the way the camera was held (EXIF 1 to 8). */
export function upright(p: SmallPicture, held: number): SmallPicture {
  if (held < 2 || held > 8) return p;
  const { width: w, height: h } = p;
  const sideways = held >= 5;
  const [width, height] = sideways ? [h, w] : [w, h];
  const data = new Uint8Array(p.data.length);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [a, b] = sideways ? [y, x] : [x, y];
      // Which side of the stored picture is at the left, and which at the top.
      const sx = [2, 3, 7, 8].includes(held) ? w - 1 - a : a;
      const sy = [3, 4, 6, 7].includes(held) ? h - 1 - b : b;
      const from = (sy * w + sx) * 3;
      data.set(p.data.subarray(from, from + 3), (y * width + x) * 3);
    }
  return { width, height, data };
}

function fromJpeg(b: Buffer, side: number): SmallPicture | undefined {
  const size = jpegSize(b);
  if (!size?.width || !size.height) return undefined;
  const pixels = size.width * size.height;
  const small = () => {
    const p = decodeSmallJpeg(b);
    return p && shrink(p, side);
  };
  const whole = () => {
    if (pixels > MAX_WHOLE_PIXELS) return undefined;
    try {
      const p = decode(b, { useTArray: true, tolerantDecoding: true, maxMemoryUsageInMB: 256 });
      return shrink(p, side);
    } catch {
      return undefined;
    }
  };
  return Math.max(size.width, size.height) >= side * 8
    ? (small() ?? whole())
    : (whole() ?? small());
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function fromPng(b: Buffer, side: number): SmallPicture | undefined {
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47) return undefined;
  const [width, height] = [b.readUInt32BE(16), b.readUInt32BE(20)];
  const [depth, color, interlaced] = [b[24], b[25], b[28]];
  const channels = CHANNELS[color];
  if (!width || !height || !channels || interlaced || ![1, 2, 4, 8, 16].includes(depth))
    return undefined;
  if (Math.max(width, height) > MAX_PNG_SIDE || width * height > MAX_PNG_PIXELS) return undefined;
  const stride = Math.ceil((width * channels * depth) / 8);
  const size = (stride + 1) * height;
  if (size > MAX_PNG_BYTES) return undefined;
  const packed: Buffer[] = [];
  let palette: Buffer | undefined;
  let clear: Buffer | undefined;
  for (let at = 8; at + 12 <= b.length;) {
    const length = b.readUInt32BE(at);
    const type = b.toString('latin1', at + 4, at + 8);
    const data = b.subarray(at + 8, at + 8 + length);
    if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') clear = data;
    else if (type === 'IDAT') packed.push(data);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (color === 3 && !palette) return undefined;
  const raw = inflateSync(Buffer.concat(packed), { maxOutputLength: size + 1024 });
  if (raw.length < size) return undefined;

  const bpp = Math.max(1, (channels * depth) >> 3);
  const out = new Shrinker(width, height, side);
  const row = new Uint8Array(width * 4);
  const most = (1 << Math.min(depth, 8)) - 1;
  let before: Uint8Array = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const from = y * (stride + 1);
    const line = raw.subarray(from + 1, from + 1 + stride);
    unfilter(raw[from], line, before, bpp);
    before = line;
    const at = (i: number) =>
      depth === 8
        ? line[i]
        : depth === 16
          ? line[i * 2]
          : (line[(i * depth) >> 3] >> (8 - depth - ((i * depth) & 7))) & most;
    for (let x = 0, to = 0; x < width; x++, to += 4) {
      const i = x * channels;
      if (color === 3) {
        const n = at(x);
        row[to] = palette![n * 3];
        row[to + 1] = palette![n * 3 + 1];
        row[to + 2] = palette![n * 3 + 2];
        row[to + 3] = clear?.[n] ?? 255;
      } else if (channels < 3) {
        row[to] = row[to + 1] = row[to + 2] = depth < 8 ? (at(i) * 255) / most : at(i);
        row[to + 3] = channels === 2 ? at(i + 1) : 255;
      } else {
        row[to] = at(i);
        row[to + 1] = at(i + 1);
        row[to + 2] = at(i + 2);
        row[to + 3] = channels === 4 ? at(i + 3) : 255;
      }
    }
    out.add(y, row);
  }
  return out.done();
}

/** Undoes a PNG row's filter in place. */
function unfilter(kind: number, line: Uint8Array, before: Uint8Array, bpp: number): void {
  if (kind === 0) return;
  for (let i = 0; i < line.length; i++) {
    const a = i >= bpp ? line[i - bpp] : 0;
    const b = before[i];
    if (kind === 1) line[i] += a;
    else if (kind === 2) line[i] += b;
    else if (kind === 3) line[i] += (a + b) >> 1;
    else {
      const c = i >= bpp ? before[i - bpp] : 0;
      const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
      line[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
  }
}

/** The JPEG inside a file that suits best: the smallest one that is large enough, or else the largest. */
function fromInside(b: Buffer, side: number): SmallPicture | undefined {
  const found: { at: number; side: number }[] = [];
  for (let at = b.indexOf('\xff\xd8\xff', 0, 'latin1'); at >= 0 && found.length < 16;) {
    const size = jpegSize(b.subarray(at));
    if (size?.width && size.height) found.push({ at, side: Math.max(size.width, size.height) });
    at = b.indexOf('\xff\xd8\xff', at + 3, 'latin1');
  }
  const good = found.filter((f) => f.side >= side).sort((x, y) => x.side - y.side);
  const poor = found.filter((f) => f.side < side).sort((x, y) => y.side - x.side);
  for (const f of [...good, ...poor]) {
    const p = fromJpeg(b.subarray(f.at), side);
    if (p) return p;
  }
  return undefined;
}

/** `side`: its longer side in pixels, or less for a file that is smaller. Never throws. */
export async function smallPicture(path: string, side: number): Promise<SmallPicture | undefined> {
  const ext = extOf(path);
  try {
    if (['jpg', 'jpeg', 'png'].includes(ext)) {
      if ((await stat(path)).size > MAX_FILE) return undefined;
      const b = await readFile(path);
      if (b[0] !== 0xff) return fromPng(b, side);
      const p = fromJpeg(b, side);
      return p && upright(p, heldAs(b));
    }
    if (!isRaw(path) && !CARRIES_ONE.has(ext)) return undefined;
    const b = await readHead(path, EMBEDDED_WITHIN);
    const p = fromInside(b, side);
    return p && (isRaw(path) ? upright(p, heldAs(b)) : p);
  } catch {
    return undefined;
  }
}

/** The orientation the first camera data in it gives, 1 for none. */
function heldAs(b: Buffer): number {
  const exif = b.indexOf('Exif\0\0', 0, 'latin1');
  const starts = [0, exif < 0 ? -1 : exif + 6, b.indexOf('II*\0', 0, 'latin1')];
  for (const at of starts) {
    const value = at >= 0 ? parseTiff(b.subarray(at))?.ifd0.get(0x112)?.value : undefined;
    if (typeof value === 'number') return value;
  }
  return 1;
}

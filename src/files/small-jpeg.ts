/**
 * A JPEG at an eighth of its size, in a fraction of the time a whole one takes. Each block of 8 by 8 pixels keeps its
 * average as its first number, so the small picture is there without working out the others. A progressive file has all
 * those numbers first, and the rest of it is not read.
 */

export interface SmallPicture {
  width: number;
  height: number;
  /** RGB, 3 bytes a pixel. */
  data: Uint8Array;
}

/** More pixels than any camera makes; a file that claims them is not believed. */
const MAX_PIXELS = 600_000_000;
const FAST_BITS = 10;

interface Huffman {
  /** By the next 10 bits: length << 8 | symbol, 0 for a longer code. */
  fast: Uint16Array;
  /** By the next 16 bits. */
  full: Uint16Array;
}

interface Component {
  id: number;
  h: number;
  v: number;
  quant: number;
  /** Blocks across and down that belong to the picture. */
  across: number;
  down: number;
  /** Blocks in a row of `averages`, with those that only fill the last unit. */
  stride: number;
  averages: Int32Array;
  done: boolean;
}

function huffman(b: Uint8Array, at: number): Huffman {
  const full = new Uint16Array(65536);
  let code = 0;
  let symbol = at + 16;
  for (let length = 1; length <= 16; length++) {
    for (let n = b[at + length - 1]; n > 0; n--) {
      const from = code << (16 - length);
      full.fill((length << 8) | b[symbol++], from, from + (1 << (16 - length)));
      code++;
    }
    code <<= 1;
  }
  const fast = new Uint16Array(1 << FAST_BITS);
  for (let i = 0; i < fast.length; i++) {
    const entry = full[i << (16 - FAST_BITS)];
    if (entry >> 8 <= FAST_BITS) fast[i] = entry;
  }
  return { fast, full };
}

/** Undefined for a kind of JPEG it does not read (lossless, arithmetic, 12 bit), or one that ends before half of it. */
export function decodeSmallJpeg(b: Uint8Array): SmallPicture | undefined {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
  const u16 = (at: number) => (b[at] << 8) | b[at + 1];
  const quants: number[] = [];
  const dcTables: Huffman[] = [];
  const acTables: Huffman[] = [];
  let parts: Component[] = [];
  let [width, height, maxH, maxV, every] = [0, 0, 1, 1, 0];
  let progressive = false;
  let adobe: number | undefined;
  let whole = 1;

  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) {
      at++;
      continue;
    }
    const marker = b[at + 1];
    // Fill bytes, stuffed bytes and restarts have no length.
    if (marker === 0xff || marker === 0 || (marker >= 0xd0 && marker <= 0xd8)) {
      at += marker === 0xff ? 1 : 2;
      continue;
    }
    if (marker === 0xd9) break;
    const end = at + 2 + u16(at + 2);
    let p = at + 4;
    if (end > b.length) break;
    if (marker === 0xdb) {
      while (p < end) {
        const wide = b[p] >> 4;
        quants[b[p] & 15] = wide ? u16(p + 1) : b[p + 1];
        p += 1 + (wide ? 128 : 64);
      }
    } else if (marker === 0xc4) {
      while (p + 17 <= end) {
        let count = 0;
        for (let i = 1; i <= 16; i++) count += b[p + i];
        if (count > 256 || p + 17 + count > end) return undefined;
        (b[p] >> 4 ? acTables : dcTables)[b[p] & 15] = huffman(b, p + 1);
        p += 17 + count;
      }
    } else if (marker === 0xdd) every = u16(p);
    else if (marker === 0xee && String.fromCharCode(...b.subarray(p, p + 5)) === 'Adobe')
      adobe = b[p + 11];
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc8 && marker !== 0xcc) {
      if (marker > 0xc2 || b[p] !== 8 || parts.length) return undefined;
      progressive = marker === 0xc2;
      height = u16(p + 1);
      width = u16(p + 3);
      const count = b[p + 5];
      if (!width || !height || width * height > MAX_PIXELS || ![1, 3, 4].includes(count))
        return undefined;
      const read = Array.from({ length: count }, (_, i) => {
        const c = p + 6 + i * 3;
        return { id: b[c], h: b[c + 1] >> 4, v: b[c + 1] & 15, quant: b[c + 2] };
      });
      if (read.some((c) => c.h < 1 || c.h > 4 || c.v < 1 || c.v > 4)) return undefined;
      maxH = Math.max(...read.map((c) => c.h));
      maxV = Math.max(...read.map((c) => c.v));
      const [unitsX, unitsY] = [Math.ceil(width / (8 * maxH)), Math.ceil(height / (8 * maxV))];
      parts = read.map((c) => ({
        ...c,
        across: Math.ceil(Math.ceil((width * c.h) / maxH) / 8),
        down: Math.ceil(Math.ceil((height * c.v) / maxV) / 8),
        stride: unitsX * c.h,
        averages: new Int32Array(unitsX * c.h * unitsY * c.v),
        done: false,
      }));
    } else if (marker === 0xda) {
      if (!parts.length) return undefined;
      const count = b[p];
      const [first, low] = [b[p + 1 + count * 2], b[p + 3 + count * 2]];
      const scan = Array.from({ length: count }, (_, i) => {
        const tables = b[p + 2 + i * 2];
        const part = parts.find((c) => c.id === b[p + 1 + i * 2]);
        return { part, dc: dcTables[tables >> 4], ac: acTables[tables & 15] };
      });
      if (first === 0 && low >> 4 === 0) {
        const read: Scanned[] = [];
        for (const { part, dc, ac } of scan) {
          if (!part || !dc || (!progressive && !ac)) return undefined;
          read.push({ part, dc, ac, last: 0 });
        }
        const got = averagesOf(b, end, read, progressive ? low & 15 : undefined, every);
        whole = Math.min(whole, got);
        for (const { part } of read) part.done = true;
        if (got < 0.5) return undefined;
        if (parts.every((c) => c.done)) break;
      }
      at = end;
      // The next marker that is no restart ends the scan's own data.
      while (
        at + 1 < b.length &&
        (b[at] !== 0xff || b[at + 1] === 0 || (b[at + 1] & 0xf8) === 0xd0)
      )
        at++;
      continue;
    }
    at = end;
  }
  if (!parts.length || !parts.every((c) => c.done)) return undefined;
  return painted(parts, quants, { width, height, maxH, maxV, adobe });
}

interface Scanned {
  part: Component;
  dc: Huffman;
  ac: Huffman | undefined;
  last: number;
}

/** Reads one scan into each part's `averages`; how much of it was there, 0 to 1. `low`: a progressive file's shift. */
function averagesOf(
  b: Uint8Array,
  from: number,
  scan: Scanned[],
  low: number | undefined,
  every: number
): number {
  let at = from;
  let bits = 0;
  let count = 0;
  let missing = 0;
  const fill = () => {
    while (count <= 24) {
      let byte = 0;
      if (at >= b.length) missing++;
      else if (b[at] !== 0xff) byte = b[at++];
      else if (b[at + 1] === 0) {
        byte = 0xff;
        at += 2;
      } else missing++;
      bits = (bits << 8) | byte;
      count += 8;
    }
  };
  /** The next symbol, or -1 where the data makes no sense. */
  const symbol = (t: Huffman): number => {
    if (count < 16) fill();
    const next = (bits >>> (count - 16)) & 0xffff;
    const entry = t.fast[next >> (16 - FAST_BITS)] || t.full[next];
    if (!entry) return -1;
    count -= entry >> 8;
    return entry & 0xff;
  };
  const block = (s: Scanned, to: number): boolean => {
    const size = symbol(s.dc);
    if (size < 0 || size > 15) return false;
    if (size) {
      if (count < size) fill();
      const raw = (bits >>> (count - size)) & ((1 << size) - 1);
      count -= size;
      s.last += raw < 1 << (size - 1) ? raw - (1 << size) + 1 : raw;
    }
    s.part.averages[to] = low === undefined ? s.last : s.last * (1 << low);
    if (low !== undefined) return true;
    const ac = s.ac!;
    for (let k = 1; k < 64; k++) {
      const rs = symbol(ac);
      if (rs < 0) return false;
      const skip = rs & 15;
      if (!skip) {
        if (rs >> 4 !== 15) break;
        k += 15;
        continue;
      }
      k += rs >> 4;
      if (count < skip) fill();
      count -= skip;
    }
    return true;
  };

  const alone = scan.length === 1 ? scan[0].part : undefined;
  const tall = (c: Component) => c.averages.length / c.stride;
  const across = alone ? alone.across : scan[0].part.stride / scan[0].part.h;
  const down = alone ? alone.down : tall(scan[0].part) / scan[0].part.v;
  const units = across * down;
  for (let unit = 0; unit < units; unit++) {
    if (every && unit && unit % every === 0) {
      [bits, count, missing] = [0, 0, 0];
      for (const s of scan) s.last = 0;
      while (at + 1 < b.length && (b[at] !== 0xff || b[at + 1] === 0 || b[at + 1] === 0xff)) at++;
      if (at + 1 >= b.length || (b[at + 1] & 0xf8) !== 0xd0) return unit / units;
      at += 2;
    }
    const x = unit % across;
    const y = (unit - x) / across;
    if (alone) {
      if (!block(scan[0], y * alone.stride + x)) return unit / units;
    } else {
      for (const s of scan) {
        const { h, v, stride } = s.part;
        for (let j = 0; j < v; j++)
          for (let i = 0; i < h; i++)
            if (!block(s, (y * v + j) * stride + x * h + i)) return unit / units;
      }
    }
    // A few made-up bytes are only what was read ahead. More of them: the data has ended.
    if (missing > 8) return unit / units;
  }
  return 1;
}

function painted(
  parts: Component[],
  quants: number[],
  o: { width: number; height: number; maxH: number; maxV: number; adobe: number | undefined }
): SmallPicture {
  const width = Math.ceil(o.width / 8);
  const height = Math.ceil(o.height / 8);
  const data = new Uint8Array(width * height * 3);
  const planes = parts.map((c) => {
    const q = (quants[c.quant] ?? 1) / 8;
    const plane = new Uint8ClampedArray(c.averages.length);
    for (let i = 0; i < plane.length; i++) plane[i] = c.averages[i] * q + 128;
    return plane;
  });
  const v = [0, 0, 0, 0];
  // Three parts are brightness and color unless the file says they are red, green and blue.
  const split = parts.length === 3 ? o.adobe !== 0 : o.adobe === 2;
  const clamp = (n: number) => (n < 0 ? 0 : n > 255 ? 255 : n);
  for (let y = 0, to = 0; y < height; y++)
    for (let x = 0; x < width; x++, to += 3) {
      for (let i = 0; i < parts.length; i++) {
        const c = parts[i];
        const row = Math.floor((y * c.v) / o.maxV) * c.stride;
        v[i] = planes[i][row + Math.floor((x * c.h) / o.maxH)];
      }
      if (parts.length === 1) {
        data[to] = data[to + 1] = data[to + 2] = v[0];
        continue;
      }
      let [r, g, bl] = v;
      if (split) {
        const [cb, cr] = [v[1] - 128, v[2] - 128];
        r = clamp(v[0] + 1.402 * cr);
        g = clamp(v[0] - 0.344136 * cb - 0.714136 * cr);
        bl = clamp(v[0] + 1.772 * cb);
      }
      if (parts.length === 4) {
        // Print colors, which Adobe's programs write as what is left of the paper. YCCK gives the ink itself.
        const paper = (n: number) => (split || o.adobe === undefined ? 255 - n : n);
        const k = o.adobe === undefined ? 255 - v[3] : v[3];
        [r, g, bl] = [r, g, bl].map((n) => (paper(n) * k) / 255);
      }
      data[to] = r;
      data[to + 1] = g;
      data[to + 2] = bl;
    }
  return { width, height, data };
}

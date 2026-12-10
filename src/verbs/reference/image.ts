/**
 * The reference renderer's image: 8-bit RGBA, gamma-encoded sRGB, the way Photoshop works on an
 * 8-bit document. PNG in and out (exact, no compression artefacts), JPEG in for photos.
 */
import { deflateSync, inflateSync } from 'node:zlib';
import { decode as jpegDecode, encode as jpegEncode } from 'jpeg-js';

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA, row-major, 4 bytes a pixel. */
  data: Uint8ClampedArray;
}

export function blank(width: number, height: number): RgbaImage {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}

export function clone(img: RgbaImage): RgbaImage {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

// ── PNG ─────────────────────────────────────────────────────────────────────

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/**
 * Encode as an 8-bit PNG: RGBA, or RGB with `alpha: false` (which an editor opens as a plain
 * background, the way it opens a photo).
 */
export function encodePng(img: RgbaImage, opts: { alpha?: boolean } = {}): Buffer {
  const alpha = opts.alpha !== false;
  const bpp = alpha ? 4 : 3;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8;
  ihdr[9] = alpha ? 6 : 2;
  const stride = img.width * bpp;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++) {
    const row = y * (stride + 1);
    for (let x = 0; x < img.width; x++) {
      const s = (y * img.width + x) * 4;
      for (let c = 0; c < bpp; c++) raw[row + 1 + x * bpp + c] = img.data[s + c];
    }
  }
  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decode a non-interlaced 8- or 16-bit gray, RGB or RGBA PNG (what editors export). */
export function decodePng(buf: Buffer): RgbaImage {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error('not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let depth = 8;
  let color = 6;
  let interlace = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      depth = data[8];
      color = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (interlace !== 0) throw new Error('interlaced PNG is not supported');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[color];
  if (!channels || (depth !== 8 && depth !== 16)) {
    throw new Error(`PNG color type ${color} at ${depth} bits is not supported`);
  }
  const bpp = (channels * depth) / 8;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[(y - 1) * stride + x - bpp] : 0;
      const v = raw[src + x];
      px[y * stride + x] =
        f === 0
          ? v
          : f === 1
            ? v + a
            : f === 2
              ? v + b
              : f === 3
                ? v + ((a + b) >> 1)
                : v + paeth(a, b, c);
    }
  }
  const out = blank(width, height);
  const step = depth / 8;
  for (let i = 0; i < width * height; i++) {
    const s = (k: number) => px[i * bpp + k * step];
    const o = i * 4;
    if (channels === 1 || channels === 2) {
      out.data[o] = out.data[o + 1] = out.data[o + 2] = s(0);
      out.data[o + 3] = channels === 2 ? s(1) : 255;
    } else {
      out.data[o] = s(0);
      out.data[o + 1] = s(1);
      out.data[o + 2] = s(2);
      out.data[o + 3] = channels === 4 ? s(3) : 255;
    }
  }
  return out;
}

export function decodeJpeg(buf: Buffer): RgbaImage {
  const d = jpegDecode(buf, { useTArray: true, formatAsRGBA: true });
  return { width: d.width, height: d.height, data: new Uint8ClampedArray(d.data) };
}

export function encodeJpeg(img: RgbaImage, quality = 92): Buffer {
  return jpegEncode({ width: img.width, height: img.height, data: Buffer.from(img.data) }, quality)
    .data;
}

/** Decode by content: PNG or JPEG. */
export function decodeImage(buf: Buffer): RgbaImage {
  return buf.subarray(0, 8).equals(PNG_SIG) ? decodePng(buf) : decodeJpeg(buf);
}

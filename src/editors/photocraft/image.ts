/** Pixels in and out of PhotoCraft: its composite as an image, and masks as files it opens. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { encode as encodeJpeg } from 'jpeg-js';
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { decodeJpegBuffer, type DecodedImage } from '../../detection/runtime.js';

/** Box-average downscale of an RGBA image so its long side is at most `maxSide`. */
export function downscale(img: DecodedImage, maxSide: number): DecodedImage {
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  if (scale >= 1) return img;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * img.height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * img.width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / w));
      let r = 0,
        g = 0,
        b = 0,
        n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * img.width + xx) * 4;
          r += img.data[i];
          g += img.data[i + 1];
          b += img.data[i + 2];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

export function jpegBase64(img: DecodedImage, quality = 85): string {
  return Buffer.from(
    encodeJpeg({ width: img.width, height: img.height, data: img.data }, quality).data
  ).toString('base64');
}

/** Lossless 8-bit grayscale PNG (a mask, as a file PhotoCraft opens). */
export function encodeGrayPng(gray: Uint8Array, width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0;
    raw.set(gray.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** The active document's flattened composite, through a temporary JPEG in the write root. */
export async function compositeOf(pc: PhotoCraftBackend): Promise<DecodedImage> {
  await pc.connect();
  const tmp = pc.writePath('.editmamei', `composite-${randomUUID()}.jpg`);
  mkdirSync(dirname(tmp), { recursive: true });
  try {
    // The window exports with the app's own JPEG settings and refuses a `quality`.
    await pc.exportCall('doc_export', { path: tmp }, 95);
    return decodeJpegBuffer(readFileSync(tmp));
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Decode a PNG to RGBA: 8- or 16-bit (16 keeps the high byte), gray, gray-alpha, RGB or RGBA,
 * not interlaced. What PhotoCraft writes for a composite or a channel.
 */
export function decodePng(buf: Buffer): DecodedImage {
  let p = 8;
  let w = 0,
    h = 0,
    depth = 8,
    type = 0,
    interlace = 0;
  const idat: Buffer[] = [];
  while (p + 8 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const kind = buf.toString('ascii', p + 4, p + 8);
    const d = buf.subarray(p + 8, p + 8 + len);
    // One header, first: a later one would change the size after a caller checked it.
    if ((p === 8) !== (kind === 'IHDR')) throw new Error('Damaged PNG (header).');
    if (kind === 'IHDR') {
      w = d.readUInt32BE(0);
      h = d.readUInt32BE(4);
      depth = d[8];
      type = d[9];
      interlace = d[12];
    } else if (kind === 'IDAT') idat.push(d);
    else if (kind === 'IEND') break;
    p += 12 + len;
  }
  const channels = ({ 0: 1, 2: 3, 4: 2, 6: 4 } as Record<number, number>)[type];
  if (!w || !h || !channels || (depth !== 8 && depth !== 16) || interlace) {
    throw new Error(`Unsupported PNG (type ${type}, ${depth}-bit, interlace ${interlace}).`);
  }
  const bpp = channels * (depth / 8);
  const stride = w * bpp;
  // Inflate no more than the header's size: a small file must not expand without bound.
  const size = h * (stride + 1);
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat), { maxOutputLength: size });
  } catch {
    throw new Error('Damaged PNG (more or other data than its size).');
  }
  if (raw.length < size) throw new Error('Damaged PNG (data cut short).');
  const rows = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const at = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? rows[at + x - bpp] : 0;
      const b = y ? rows[at - stride + x] : 0;
      const c = x >= bpp && y ? rows[at - stride + x - bpp] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pp = a + b - c;
        const pa = Math.abs(pp - a),
          pb = Math.abs(pp - b),
          pc = Math.abs(pp - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      rows[at + x] = v & 255;
    }
  }
  const step = depth / 8;
  const out = new Uint8Array(w * h * 4);
  for (let i = 0, o = 0; i < w * h; i++, o += 4) {
    const s = i * bpp;
    const v = (k: number) => rows[s + k * step];
    if (channels >= 3) {
      out[o] = v(0);
      out[o + 1] = v(1);
      out[o + 2] = v(2);
    } else {
      out[o] = out[o + 1] = out[o + 2] = v(0);
    }
    out[o + 3] = channels === 4 ? v(3) : channels === 2 ? v(1) : 255;
  }
  return { width: w, height: h, data: out };
}

/**
 * The active document's composite pixel for pixel, through a temporary PNG in the write root:
 * lossless, for measuring.
 */
export async function exactComposite(pc: PhotoCraftBackend): Promise<DecodedImage> {
  await pc.connect();
  const tmp = pc.writePath('.editmamei', `exact-${randomUUID()}.png`);
  mkdirSync(dirname(tmp), { recursive: true });
  try {
    await pc.call('doc_export', { path: tmp });
    return decodePng(readFileSync(tmp));
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** A small JPEG of the composite with the mask tinted red: what was selected, at a glance. */
export function maskOverlay(img: DecodedImage, mask: Uint8Array, maxSide = 640): string {
  const tinted = new Uint8Array(img.data);
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    if (mask[i]) {
      tinted[p] = Math.min(255, tinted[p] * 0.45 + 255 * 0.55);
      tinted[p + 1] = tinted[p + 1] * 0.45;
      tinted[p + 2] = tinted[p + 2] * 0.45;
    }
  }
  return jpegBase64(downscale({ width: img.width, height: img.height, data: tinted }, maxSide), 80);
}

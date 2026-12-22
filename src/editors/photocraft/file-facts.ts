/** What an exported file says about itself, read from its header: how export_photo checks its work. */
import { closeSync, openSync, readSync } from 'node:fs';

export interface FileFacts {
  /** Whether the file has, or can hold, transparent areas. */
  alpha?: boolean;
  /** Bits per channel. */
  depth?: number;
  /** WebP: written without loss. */
  lossless?: boolean;
}

/** Up to `n` bytes of the file from `at`; fewer at its end. */
export type ReadAt = (at: number, n: number) => Buffer;

/** The most chunks or tags read before giving up on a file. */
const MAX_PARTS = 4096;

function pngFacts(read: ReadAt): FileFacts {
  const head = read(8, 25);
  if (head.length < 25 || head.toString('latin1', 4, 8) !== 'IHDR') return {};
  const [depth, color] = [head[16], head[17]];
  // A palette's depth is its index size; its colors are 8 bits per channel.
  const facts = { depth: color === 3 ? 8 : depth };
  if (color === 4 || color === 6) return { ...facts, alpha: true };
  // Otherwise clear areas come from a tRNS chunk, which stands before the picture.
  for (let at = 33, i = 0; i < MAX_PARTS; i++) {
    const c = read(at, 8);
    if (c.length < 8) return facts;
    const id = c.toString('latin1', 4, 8);
    if (id === 'tRNS') return { ...facts, alpha: true };
    if (id === 'IDAT') return { ...facts, alpha: false };
    at += 12 + c.readUInt32BE(0);
  }
  return facts;
}

function webpFacts(read: ReadAt): FileFacts {
  let extended: boolean | undefined;
  for (let at = 12, i = 0; i < MAX_PARTS; i++) {
    const c = read(at, 13);
    if (c.length < 13) break;
    const id = c.toString('latin1', 0, 4);
    if (id === 'VP8X') extended = (c[8] & 0x10) !== 0;
    // Lossless: a signature byte, then width - 1 and height - 1 in 14 bits each, then the alpha bit.
    if (id === 'VP8L') {
      return { lossless: true, alpha: extended ?? ((c.readUInt32LE(9) >>> 28) & 1) === 1 };
    }
    if (id === 'VP8 ') return { lossless: false, alpha: extended ?? false };
    const size = c.readUInt32LE(4);
    at += 8 + size + (size % 2);
  }
  return extended === undefined ? {} : { alpha: extended };
}

/** The first picture's BitsPerSample (258) and ExtraSamples (338; 1 and 2 are alpha). */
function tiffFacts(read: ReadAt): FileFacts {
  const head = read(0, 8);
  if (head.length < 8) return {};
  const le = head[0] === 0x49;
  const u16 = (b: Buffer, at: number) => (le ? b.readUInt16LE(at) : b.readUInt16BE(at));
  const u32 = (b: Buffer, at: number) => (le ? b.readUInt32LE(at) : b.readUInt32BE(at));
  if (u16(head, 2) !== 42) return {};
  const dir = u32(head, 4);
  const count = read(dir, 2);
  if (count.length < 2) return {};
  const n = Math.min(u16(count, 0), MAX_PARTS);
  const tags = read(dir + 2, n * 12);
  if (tags.length < n * 12) return {};
  const facts: FileFacts = { alpha: false };
  for (let i = 0; i < n; i++) {
    const tag = u16(tags, i * 12);
    if (tag !== 258 && tag !== 338) continue;
    const values = u32(tags, i * 12 + 4);
    // Up to two 16-bit values stand in the tag itself; more are elsewhere in the file.
    const first = values <= 2 ? tags.subarray(i * 12 + 8) : read(u32(tags, i * 12 + 8), 2);
    if (first.length < 2) return {};
    if (tag === 258) facts.depth = u16(first, 0);
    else facts.alpha = u16(first, 0) === 1 || u16(first, 0) === 2;
  }
  return facts;
}

/** Facts for a .png, .webp, .tif or .psd by content; empty for anything else, or a file cut short. */
export function factsFrom(read: ReadAt): FileFacts {
  const b = read(0, 26);
  if (b.length < 12) return {};
  if (b.readUInt32BE(0) === 0x89504e47) return pngFacts(read);
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    return webpFacts(read);
  }
  if (b.toString('latin1', 0, 4) === '8BPS' && b.length >= 26) return { depth: b.readUInt16BE(22) };
  const order = b.toString('latin1', 0, 2);
  return order === 'II' || order === 'MM' ? tiffFacts(read) : {};
}

/** The facts of the file at `path`; empty when it can't be read. */
export function fileFacts(path: string): FileFacts {
  try {
    const fd = openSync(path, 'r');
    try {
      return factsFrom((at, n) => {
        const b = Buffer.alloc(n);
        return b.subarray(0, readSync(fd, b, 0, n, at));
      });
    } finally {
      closeSync(fd);
    }
  } catch {
    return {};
  }
}

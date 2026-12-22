/** What an exported file says about itself, read from its header: how export_photo checks its work. */
import { closeSync, openSync, readSync } from 'node:fs';

export interface FileFacts {
  /** Whether the file can hold transparent areas. */
  alpha?: boolean;
  /** Bits per channel. */
  depth?: number;
  /** WebP: written without loss. */
  lossless?: boolean;
}

/** The start of a file: enough for a PNG or PSD header, and a WebP's chunks up to its picture. */
const HEAD_BYTES = 1 << 20;

/** Facts for a .png, .webp or .psd by content; empty for anything else, or a header cut short. */
export function factsOf(b: Buffer): FileFacts {
  if (
    b.length >= 26 &&
    b.readUInt32BE(0) === 0x89504e47 &&
    b.toString('latin1', 12, 16) === 'IHDR'
  ) {
    return { depth: b[24], alpha: b[25] === 4 || b[25] === 6 };
  }
  if (b.length >= 26 && b.toString('latin1', 0, 4) === '8BPS') return { depth: b.readUInt16BE(22) };
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return {};
  let extendedAlpha: boolean | undefined;
  for (let at = 12; at + 13 <= b.length;) {
    const id = b.toString('latin1', at, at + 4);
    if (id === 'VP8X') extendedAlpha = (b[at + 8] & 0x10) !== 0;
    // Lossless: a signature byte, then width - 1 and height - 1 in 14 bits each, then the alpha bit.
    if (id === 'VP8L') {
      return {
        lossless: true,
        alpha: extendedAlpha ?? ((b.readUInt32LE(at + 9) >>> 28) & 1) === 1,
      };
    }
    if (id === 'VP8 ') return { lossless: false, alpha: extendedAlpha ?? false };
    const size = b.readUInt32LE(at + 4);
    at += 8 + size + (size % 2);
  }
  return extendedAlpha === undefined ? {} : { alpha: extendedAlpha };
}

/** The facts of the file at `path`; empty when it can't be read. */
export function fileFacts(path: string): FileFacts {
  try {
    const fd = openSync(path, 'r');
    try {
      const head = Buffer.alloc(HEAD_BYTES);
      return factsOf(head.subarray(0, readSync(fd, head, 0, HEAD_BYTES, 0)));
    } finally {
      closeSync(fd);
    }
  } catch {
    return {};
  }
}

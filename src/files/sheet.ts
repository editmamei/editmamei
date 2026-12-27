/** Many photos in one picture, small and numbered, so that an AI can see which is which for the price of one look. */
import { encode } from 'jpeg-js';
import type { SmallPicture } from './small-jpeg.js';

/** At most this many photos on one sheet. */
export const SHEET_PHOTOS = 20;
/** The longer side of each photo on it. */
export const TILE = 196;

const ACROSS = 5;
const GAP = 8;
const CELL = TILE + GAP;
const DOT = 3;
const QUALITY = 72;

/** 0 to 9, five dots wide and seven high, a row to a number. */
const DIGITS = [
  [14, 17, 19, 21, 25, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [31, 2, 4, 2, 1, 17, 14],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 30, 1, 1, 17, 14],
  [6, 8, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 2, 12],
];

/** A JPEG of the photos in order, numbered from 1. One that could not be drawn keeps an empty place with its number. */
export function drawSheet(photos: readonly (SmallPicture | undefined)[]): {
  data: Buffer;
  width: number;
  height: number;
} {
  const across = Math.min(ACROSS, Math.max(1, photos.length));
  const width = across * CELL + GAP;
  const height = Math.max(1, Math.ceil(photos.length / across)) * CELL + GAP;
  const px = Buffer.alloc(width * height * 4, 255);
  const box = (x: number, y: number, w: number, h: number, shade: number) => {
    for (let j = y; j < y + h; j++) px.fill(shade, (j * width + x) * 4, (j * width + x + w) * 4);
  };
  photos.forEach((p, i) => {
    const x = GAP + (i % across) * CELL;
    const y = GAP + Math.floor(i / across) * CELL;
    box(x, y, TILE, TILE, p ? 238 : 214);
    if (p) {
      const left = x + ((TILE - p.width) >> 1);
      const top = y + ((TILE - p.height) >> 1);
      for (let j = 0; j < p.height; j++)
        for (let k = 0; k < p.width; k++) {
          const from = (j * p.width + k) * 3;
          const to = ((top + j) * width + left + k) * 4;
          px[to] = p.data[from];
          px[to + 1] = p.data[from + 1];
          px[to + 2] = p.data[from + 2];
        }
    }
    const digits = [...String(i + 1)].map(Number);
    box(x, y, (digits.length * 6 + 1) * DOT, 9 * DOT, 0);
    digits.forEach((d, n) =>
      DIGITS[d].forEach((row, j) => {
        for (let k = 0; k < 5; k++)
          if (row & (16 >> k)) box(x + (1 + n * 6 + k) * DOT, y + (1 + j) * DOT, DOT, DOT, 255);
      })
    );
  });
  return { data: encode({ data: px, width, height }, QUALITY).data, width, height };
}

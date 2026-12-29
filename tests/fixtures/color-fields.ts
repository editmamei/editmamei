/** Made photos of flat color fields, as the small JPEG an answer carries. */
import { encode } from 'jpeg-js';
import { cellsOf, type Cells } from '@editmamei/verbs/plan/cells.ts';

export type Rgb = [number, number, number];
export const GRAY: Rgb = [150, 150, 150];
export const YELLOW: Rgb = [230, 215, 150];
export const WHITE: Rgb = [225, 225, 225];
export const PURPLE: Rgb = [160, 140, 180];

/** `width` by `height`: `ground`, with a field of `cup` in its right half's middle. */
export function jpeg(ground: Rgb, cup: Rgb = ground, width = 200, height = 100): Buffer {
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inCup = x >= width / 2 && y >= height / 4 && y < (height * 3) / 4;
      (inCup ? cup : ground).forEach((v, i) => (data[(y * width + x) * 4 + i] = v));
    }
  }
  return Buffer.from(encode({ data, width, height }, 95).data);
}
export const cells = (...a: Parameters<typeof jpeg>): Cells => cellsOf(jpeg(...a))!;

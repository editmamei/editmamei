/**
 * place_image in PhotoCraft, checked by the pixels: a picture with see-through edges is sized and
 * placed as a whole, not by the part that shows.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePng, type RgbaImage } from '@editmamei/verbs/reference/image.ts';
import {
  CALL_TIMEOUT_MS,
  liveSettings,
  openInPhotoCraft,
  readImage,
  requireMode,
  startEngine,
  START_TIMEOUT_MS,
  type LiveEngine,
} from './support.ts';

/** A picture that is `value` gray inside `box` ([x0, y0, x1, y1]) and see-through around it. */
function picture(width: number, height: number, value: number, box: number[]): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = box[1]!; y < box[3]!; y++) {
    for (let x = box[0]!; x < box[2]!; x++) {
      data.set([value, value, value, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

let engine: LiveEngine;
let black: string;
let cutOut: string;

beforeAll(async () => {
  engine = await startEngine('place', liveSettings());
  await requireMode(engine);
  black = join(engine.home, 'place-black.png');
  cutOut = join(engine.home, 'cut-out.png');
  writeFileSync(black, encodePng(picture(200, 160, 0, [0, 0, 200, 160]), { alpha: false }));
  // 80 x 40, with a white part from (20, 10) to (40, 30).
  writeFileSync(cutOut, encodePng(picture(80, 40, 255, [20, 10, 40, 30]), { alpha: true }));
  // The first open starts PhotoCraft: give it the long wait once, here.
  const warm = await openInPhotoCraft(engine, black);
  await engine.ok('close_photo', { document: warm });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

describe('PhotoCraft place_image', () => {
  it.each([
    ['its own size', {}, [40, 40, 60, 60]],
    ['twice the size by width', { width_px: 160 }, [60, 50, 100, 90]],
    ['half the size by percent', { scale_percent: 50 }, [30, 35, 40, 45]],
    ['a stretched box', { width_px: 80, height_px: 80 }, [40, 50, 60, 90]],
  ])(
    'puts a cut-out where the whole picture says, at %s',
    async (name, size, [x0, y0, x1, y1]) => {
      const document = await openInPhotoCraft(engine, black);
      try {
        await engine.ok('place_image', { document, file_path: cutOut, at: [20, 30], ...size });
        const out = join(engine.writeRoot, `${name.replace(/\W+/g, '-')}.png`);
        await engine.ok('export_photo', { document, file_path: out, overwrite: true });
        const img = readImage(out);
        const shown: number[] = [img.width, img.height, 0, 0];
        for (let y = 0; y < img.height; y++) {
          for (let x = 0; x < img.width; x++) {
            if (img.data[(y * img.width + x) * 4]! < 128) continue;
            shown[0] = Math.min(shown[0]!, x);
            shown[1] = Math.min(shown[1]!, y);
            shown[2] = Math.max(shown[2]!, x + 1);
            shown[3] = Math.max(shown[3]!, y + 1);
          }
        }
        console.log(`${name}: ${shown.join(' ')}`);
        [x0, y0, x1, y1].forEach((want, i) =>
          expect(Math.abs(shown[i]! - want!)).toBeLessThanOrEqual(1)
        );
      } finally {
        await engine.ok('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );
});

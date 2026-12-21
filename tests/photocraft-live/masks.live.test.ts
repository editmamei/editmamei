/**
 * Masks in PhotoCraft, checked by the pixels: a round gradient on a layer mask, and a grayscale
 * mask file imported as a saved selection and made into a mask. Each opens a black photo, places a
 * white layer over it, masks that layer, exports a PNG, and reads back where the white shows.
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

const W = 200;
const H = 160;

function flat(width: number, height: number, value: (x: number, y: number) => number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = value(x, y);
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

let engine: LiveEngine;
let black: string;
let white: string;

beforeAll(async () => {
  engine = await startEngine('masks', liveSettings());
  await requireMode(engine);
  black = join(engine.home, 'black.png');
  white = join(engine.home, 'white.png');
  writeFileSync(
    black,
    encodePng(
      flat(W, H, () => 0),
      { alpha: false }
    )
  );
  writeFileSync(
    white,
    encodePng(
      flat(W, H, () => 255),
      { alpha: false }
    )
  );
  // The first open starts PhotoCraft: give it the long wait once, here.
  const warm = await openInPhotoCraft(engine, black);
  await engine.ok('close_photo', { document: warm });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

/** Open the black photo with a white layer named Top over it; return the document. */
async function whiteOverBlack(): Promise<string> {
  const document = await openInPhotoCraft(engine, black);
  await engine.ok('place_image', { document, file_path: white, name: 'Top' });
  return document;
}

/** The export's gray at (x, y). */
async function exported(document: string, name: string): Promise<(x: number, y: number) => number> {
  const out = join(engine.writeRoot, `${name}.png`);
  await engine.ok('export_photo', { document, file_path: out, overwrite: true });
  const img = readImage(out);
  expect([img.width, img.height]).toEqual([W, H]);
  return (x, y) => img.data[(y * img.width + x) * 4];
}

describe('PhotoCraft masks', () => {
  it(
    'a round gradient shows the layer at the center and hides it from the radius out',
    async () => {
      const document = await whiteOverBlack();
      try {
        const r = await engine.ok('layer_mask', {
          document,
          op: 'gradient',
          layer: 'Top',
          center: [100, 80],
          radius_px: 60,
        });
        expect(r.structuredContent).toMatchObject({ center: [100, 80], radius_px: 60 });
        const at = await exported(document, 'round');
        const ramp = [0, 15, 30, 45, 59].map((d) => at(100 + d, 80));
        console.log(`round fade from the center: ${ramp.join(' ')}, outside ${at(170, 80)}`);
        expect(ramp[0]).toBeGreaterThanOrEqual(250);
        // Round, not stretched: the same distance up reads the same, within pixel-center rounding.
        expect(Math.abs(at(100, 80 - 30) - ramp[2])).toBeLessThanOrEqual(8);
        for (let i = 1; i < ramp.length; i++) expect(ramp[i]).toBeLessThan(ramp[i - 1]);
        expect(ramp[2]).toBeGreaterThan(60);
        expect(ramp[2]).toBeLessThan(200);
        expect(at(170, 80)).toBeLessThanOrEqual(3);
        expect(at(5, 5)).toBeLessThanOrEqual(3);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    'an imported mask file, scaled to the document, becomes the layer’s mask',
    async () => {
      const document = await whiteOverBlack();
      // A small mask: the left half white, the right half black. The document is 4x its size.
      const mask = join(engine.home, 'left-half.png');
      writeFileSync(
        mask,
        encodePng(
          flat(50, 40, (x) => (x < 25 ? 255 : 0)),
          { alpha: false }
        )
      );
      try {
        const r = await engine.ok('saved_selection', {
          document,
          op: 'import',
          file_path: mask,
          name: 'Left',
        });
        expect(r.structuredContent).toMatchObject({
          saved_selection: 'Left',
          placed_at: [0, 0, W, H],
        });
        expect(Number(r.structuredContent?.fraction)).toBeCloseTo(0.5, 1);
        // Nothing was selected before, and nothing is after.
        const sel = await engine.ok('inspect', { document, what: 'selection' });
        expect(sel.structuredContent).toMatchObject({ has_selection: false });
        const list = await engine.ok('saved_selection', { document, op: 'list' });
        expect(list.structuredContent?.saved_selections).toEqual([{ name: 'Left' }]);
        await engine.ok('saved_selection', { document, op: 'load', name: 'Left' });
        await engine.ok('layer_mask', {
          document,
          op: 'create',
          layer: 'Top',
          source: 'selection',
        });
        const at = await exported(document, 'imported');
        console.log(
          `imported mask: left ${at(20, 80)} edge ${at(99, 80)} ${at(100, 80)} right ${at(180, 80)}`
        );
        expect(at(20, 80)).toBeGreaterThanOrEqual(250);
        expect(at(90, 20)).toBeGreaterThanOrEqual(250);
        // Loaded soft, not thresholded: the edge pixels are the bilinear values Node wrote.
        expect(Math.abs(at(99, 80) - 159)).toBeLessThanOrEqual(3);
        expect(Math.abs(at(100, 80) - 96)).toBeLessThanOrEqual(3);
        expect(at(110, 80)).toBeLessThanOrEqual(5);
        expect(at(180, 140)).toBeLessThanOrEqual(3);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    'with a layer, the mask covers only that layer’s box',
    async () => {
      // A small gray Patch under a full white Top: Top masked by Patch's box shows white only there.
      const document = await openInPhotoCraft(engine, black);
      const small = join(engine.home, 'small-gray.png');
      writeFileSync(
        small,
        encodePng(
          flat(40, 40, () => 128),
          { alpha: false }
        )
      );
      const mask = join(engine.home, 'all-white.png');
      writeFileSync(
        mask,
        encodePng(
          flat(10, 10, () => 255),
          { alpha: false }
        )
      );
      try {
        await engine.ok('place_image', {
          document,
          file_path: small,
          name: 'Patch',
          at: [120, 60],
        });
        await engine.ok('place_image', { document, file_path: white, name: 'Top' });
        const r = await engine.ok('saved_selection', {
          document,
          op: 'import',
          file_path: mask,
          name: 'Patch area',
          layer: 'Patch',
        });
        expect(r.structuredContent).toMatchObject({ placed_at: [120, 60, 40, 40] });
        await engine.ok('saved_selection', { document, op: 'load', name: 'Patch area' });
        await engine.ok('layer_mask', {
          document,
          op: 'create',
          layer: 'Top',
          source: 'selection',
        });
        const at = await exported(document, 'layer-box');
        console.log(`layer box: inside ${at(140, 80)} outside ${at(110, 80)} ${at(20, 20)}`);
        expect(at(140, 80)).toBeGreaterThanOrEqual(250);
        expect(at(121, 61)).toBeGreaterThanOrEqual(250);
        expect(at(110, 80)).toBeLessThanOrEqual(3);
        expect(at(170, 110)).toBeLessThanOrEqual(3);
        expect(at(20, 20)).toBeLessThanOrEqual(3);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    'a selection made before the import is the selection after it, and edits still land on layers',
    async () => {
      const document = await whiteOverBlack();
      const mask = join(engine.home, 'right-half.png');
      writeFileSync(
        mask,
        encodePng(
          flat(20, 16, (x) => (x >= 10 ? 255 : 0)),
          { alpha: false }
        )
      );
      try {
        await engine.ok('select', {
          document,
          mode: 'rectangle',
          region: { x: 10, y: 10, width: 50, height: 40 },
        });
        await engine.ok('saved_selection', {
          document,
          op: 'import',
          file_path: mask,
          name: 'Right',
        });
        const list = await engine.ok('saved_selection', { document, op: 'list' });
        expect(list.structuredContent?.saved_selections).toEqual([{ name: 'Right' }]);
        // The rectangle is still the selection: a mask made from it shows Top only there.
        await engine.ok('layer_mask', {
          document,
          op: 'create',
          layer: 'Top',
          source: 'selection',
        });
        const at = await exported(document, 'kept-selection');
        console.log(`kept selection: inside ${at(30, 30)} outside ${at(100, 30)} ${at(150, 100)}`);
        expect(at(30, 30)).toBeGreaterThanOrEqual(250);
        expect(at(100, 30)).toBeLessThanOrEqual(3);
        expect(at(150, 100)).toBeLessThanOrEqual(3);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );
});

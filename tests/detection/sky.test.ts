/** Where the sky is, whether a mask is of one, and its edge taken from the photo's own colors. */
import { describe, expect, it } from 'vitest';
import { cutObject, CutObjectError } from '@editmamei/detection/cut-object.ts';
import type { DecodedImage } from '@editmamei/detection/runtime.ts';
import { looksLikeSky, refineSky, skyPoints } from '@editmamei/detection/sky.ts';

type Rgb = [number, number, number];
const BLUE: Rgb = [90, 150, 210];
const LEAF: Rgb = [40, 70, 30];
const HAZE: Rgb = [79, 100, 95];
const WHITE: Rgb = [235, 238, 245];

function picture(w: number, h: number, at: (x: number, y: number) => Rgb): DecodedImage {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) data.set([...at(x, y), 255], (y * w + x) * 4);
  return { width: w, height: h, data };
}
const maskOf = (w: number, h: number, on: (x: number, y: number) => boolean) =>
  Uint8Array.from({ length: w * h }, (_, i) => (on(i % w, Math.floor(i / w)) ? 1 : 0));

describe('skyPoints', () => {
  it('finds the sky at the top, in the picture’s own pixels', () => {
    const img = picture(400, 300, (_x, y) => (y < 120 ? BLUE : LEAF));
    const points = skyPoints(img);
    expect(points.length).toBeGreaterThanOrEqual(2);
    for (const [, y] of points) expect(y).toBeLessThan(115);
  });

  it('takes a pale sky and one low in the evening', () => {
    for (const sky of [WHITE, [250, 190, 130]] as Rgb[]) {
      expect(skyPoints(picture(400, 300, (_x, y) => (y < 120 ? sky : LEAF)))).not.toEqual([]);
    }
  });

  it('finds none in a hazy hill, in water at the foot, or in dust that starts lower down', () => {
    expect(skyPoints(picture(400, 300, (_x, y) => (y < 120 ? HAZE : LEAF)))).toEqual([]);
    expect(skyPoints(picture(400, 300, (_x, y) => (y > 200 ? BLUE : LEAF)))).toEqual([]);
    const dust = (x: number, y: number) => (y > 40 && y < 140 && x > 100 && x < 250 ? WHITE : LEAF);
    expect(skyPoints(picture(400, 300, dust))).toEqual([]);
  });

  it('works in a picture smaller than it looks at', () => {
    expect(skyPoints(picture(40, 30, (_x, y) => (y < 15 ? BLUE : LEAF)))).not.toEqual([]);
  });
});

describe('looksLikeSky', () => {
  it('goes by most of what the mask covers', () => {
    const img = picture(100, 100, (_x, y) => (y < 40 ? BLUE : HAZE));
    expect(
      looksLikeSky(
        maskOf(100, 100, (_x, y) => y < 50),
        img
      )
    ).toBe(true);
    expect(
      looksLikeSky(
        maskOf(100, 100, () => true),
        img
      )
    ).toBe(false);
    expect(looksLikeSky(new Uint8Array(100 * 100), img)).toBe(false);
  });
});

describe('refineSky', () => {
  const [w, h] = [600, 400];

  it('grows into the sky the segmenter left around a leaf, and not into the leaf', () => {
    // The segmenter's edge stops 6 px short of a leaf at x 300.
    const img = picture(w, h, (x) => (x < 300 ? BLUE : LEAF));
    const out = refineSky(
      maskOf(w, h, (x) => x < 294),
      img
    );
    const row = 200 * w;
    expect([out[row + 100], out[row + 297], out[row + 303], out[row + 500]]).toEqual([
      255, 255, 0, 0,
    ]);
  });

  it('gives back a leaf the segmenter ran over', () => {
    const img = picture(w, h, (x) => (x < 300 ? BLUE : LEAF));
    const out = refineSky(
      maskOf(w, h, (x) => x < 305),
      img
    );
    expect(out[200 * w + 303]).toBe(0);
  });

  it('leaves a white roof edge that a dark line parts from a pale sky', () => {
    const img = picture(w, h, (_x, y) => (y < 200 || (y >= 203 && y < 215) ? WHITE : LEAF));
    const out = refineSky(
      maskOf(w, h, (_x, y) => y < 200),
      img
    );
    expect(out[190 * w + 300]).toBe(255);
    expect(out[206 * w + 300]).toBe(0);
  });
});

describe('cutObject for the sky', () => {
  const doc = { width: 800, height: 600 };
  const sam = (mask: (w: number, h: number) => Uint8Array) => ({
    encodeImage: async () => ({}) as never,
    segmentBox: async () => {
      throw new Error('a sky has no box');
    },
    segmentPointsAt: async (_e: unknown, _fg: unknown, _bg: unknown, w: number, h: number) => ({
      mask: mask(w, h),
      width: w,
      height: h,
      iou: 0.97,
    }),
  });

  it('gives the mask at the document’s size, whatever the size of the picture', async () => {
    const img = picture(400, 300, (_x, y) => (y < 120 ? BLUE : LEAF));
    const r = await cutObject(
      sam((w, h) => maskOf(w, h, (_x, y) => y < h * 0.39)) as never,
      img,
      doc,
      { sky: true }
    );
    expect([r.width, r.height, r.gray.length]).toEqual([800, 600, 480_000]);
    expect([r.gray[100 * 800 + 400], r.gray[400 * 800 + 400]]).toEqual([255, 0]);
    expect(r.coverage).toBeCloseTo(0.4, 1);
    expect(r.found).toEqual({ prompt: 'sky' });
  });

  it('says there is none, before the segmenter runs or after it took a hill', async () => {
    const hill = picture(400, 300, (_x, y) => (y < 120 ? HAZE : LEAF));
    const strip = picture(400, 300, (_x, y) => (y < 20 ? BLUE : HAZE));
    for (const img of [hill, strip]) {
      const cut = cutObject(sam((w, h) => maskOf(w, h, () => true)) as never, img, doc, {
        sky: true,
      });
      await expect(cut).rejects.toThrow(/No sky was found.*magic_wand/);
      await expect(cut).rejects.toBeInstanceOf(CutObjectError);
    }
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cutObject,
  CutObjectError,
  dropSpecks,
  hairReach,
  NO_MAIN,
  pickMain,
  reachEdges,
} from '@editmamei/detection/cut-object.ts';
import { Logger } from '@editmamei/utils/logger.ts';
import { hostDetectionRuntime, ModelMissingError } from '@editmamei/detection/runtime.ts';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveModelPath } from '@editmamei/detection/runtime.ts';

const seen = vi.hoisted(() => ({ objects: [] as unknown[], breaks: false }));
vi.mock('@editmamei/detection/object-detector.ts', () => ({
  detectObjects: async () => {
    if (seen.breaks) throw new Error('no finder');
    return { objects: seen.objects };
  },
}));
afterEach(() => {
  seen.objects = [];
  seen.breaks = false;
});

const img = { width: 100, height: 50, data: new Uint8Array(100 * 50 * 4) };
const PHOTO = { width: 400, height: 200 };

/** A segmenter that fills the box it is given, or nothing. */
function sam(fills = true) {
  const boxes: number[][] = [];
  const fake = {
    encodeImage: async () => ({}),
    segmentBox: async (_e: unknown, box: number[], w: number, h: number) => {
      boxes.push(box);
      const mask = new Uint8Array(w * h);
      if (fills)
        for (let y = box[1]!; y < box[3]!; y++)
          for (let x = box[0]!; x < box[2]!; x++) mask[y * w + x] = 1;
      return { mask, width: w, height: h, iou: 0.91234 };
    },
    segmentPointsAt: async () => {
      throw new Error('not asked for a point');
    },
  };
  return { boxes, fake: fake as unknown as Parameters<typeof cutObject>[0] };
}

const DOG = { label: 'dog', bbox: [10, 10, 20, 20], confidence: 0.6 };
const OTHER = { label: 'dog', bbox: [50, 10, 90, 40], confidence: 0.9 };

describe('cutObject', () => {
  it('gives a mask the size of the photo, with its share and quality', async () => {
    const { fake } = sam();
    const o = await cutObject(fake, img, PHOTO, { box: [0, 0, 200, 100] });
    expect([o.width, o.height, o.gray.length]).toEqual([400, 200, 80_000]);
    expect([o.gray[0], o.gray[399]]).toEqual([255, 0]);
    expect(o).toMatchObject({ coverage: 0.25, quality: 0.912 });
  });

  it('cuts a named object in the box the finder saw, scaled up to the photo', async () => {
    seen.objects = [DOG, OTHER, { label: 'cat', bbox: [0, 0, 5, 5], confidence: 1 }];
    const { fake, boxes } = sam();
    const best = await cutObject(fake, img, PHOTO, { label: 'dog' });
    expect(best.found).toMatchObject({ label: 'dog', of: 2, box: [200, 40, 360, 160] });
    await cutObject(fake, img, PHOTO, { label: 'dog', which: 'leftmost' });
    expect(boxes).toEqual([
      [200, 40, 360, 160],
      [40, 40, 80, 80],
    ]);
  });

  it('says what it saw instead, and how many there are', async () => {
    seen.objects = [DOG];
    const { fake } = sam();
    await expect(cutObject(fake, img, PHOTO, { label: 'cat' })).rejects.toThrow(
      /No cat found.*found: dog/
    );
    await expect(cutObject(fake, img, PHOTO, { label: 'dog', which: '3' })).rejects.toThrow(
      /Only 1 dog/
    );
    await expect(cutObject(fake, img, PHOTO, { label: 'dog', which: 'middle' })).rejects.toThrow(
      CutObjectError
    );
  });

  it('drops specks beside the object, and keeps its parts, its holes and what touches at a corner', () => {
    const [w, h] = [60, 50];
    const mask = new Uint8Array(w * h);
    const box = (x: number, y: number, bw: number, bh: number, v = 1) => {
      for (let r = y; r < y + bh; r++) mask.fill(v, r * w + x, r * w + x + bw);
    };
    box(0, 10, 40, 30);
    box(10, 20, 5, 5, 0); // a hole
    box(40, 40, 2, 2); // touches the big one at its corner
    box(45, 10, 3, 3); // a part of its own, big enough
    const want = mask.slice();
    box(50, 0, 5, 1);
    box(2, 5, 1, 4);
    dropSpecks(mask, w, h);
    expect(mask).toEqual(want);
  });

  it('joins a piece whose rows meet only further down', () => {
    // A comb: three teeth that the last row joins, and a dot between two of them.
    const rows = ['1000100001', '1010100001', '1000100001', '1111111111'];
    const wide = rows.map((r) => r.replace(/./g, (c) => c.repeat(30)));
    const mask = Uint8Array.from(wide.join('').split('').map(Number));
    const before = mask.slice();
    dropSpecks(mask, 300, 4);
    // 30 px of 480: a part, not a speck.
    expect(mask).toEqual(before);
    mask.fill(0, 300 + 60, 300 + 90);
    mask[300 + 75] = 1;
    dropSpecks(mask, 300, 4);
    expect(mask[300 + 75]).toBe(0);
    expect(mask.reduce((n, v) => n + v, 0)).toBe(before.reduce((n, v) => n + v, 0) - 30);
  });

  it('takes what the photo cuts off out to the photo edge, over a gap of one model cell', () => {
    // 1024 wide: a cell is 4 px.
    const [w, h] = [1024, 40];
    const filled = (x0: number, y0: number, x1: number, y1: number) => {
      const m = new Uint8Array(w * h);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 1;
      return m;
    };
    const near = filled(4, 4, w - 4, h - 4);
    reachEdges(near, w, h);
    expect(near.every((v) => v === 1)).toBe(true);
    const off = filled(5, 5, w - 5, h - 5);
    const before = off.slice();
    reachEdges(off, w, h);
    expect(off).toEqual(before);
    // A thin thing across the photo grows at its two ends only.
    const wire = filled(3, 20, w - 3, 21);
    reachEdges(wire, w, h);
    expect(wire).toEqual(filled(0, 20, w, 21));
    // Under half a cell there is nothing to close.
    const small = new Uint8Array(100 * 100);
    small[1 * 100 + 50] = 1;
    reachEdges(small, 100, 100);
    expect(small.reduce((a, b) => a + b, 0)).toBe(1);
    const tiny = filled(0, 0, 1, 1);
    reachEdges(tiny, w, 1);
    expect(tiny.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('reaches the photo edge in what it returns', async () => {
    const { fake } = sam();
    const o = await cutObject(fake, img, { width: 1024, height: 512 }, { box: [8, 8, 100, 510] });
    expect([o.gray[511 * 1024 + 50], o.gray[8 * 1024 + 7]]).toEqual([255, 0]);
  });

  it('never calls an empty mask a cut', async () => {
    const err = await cutObject(sam(false).fake, img, PHOTO, { box: [0, 0, 9, 9] }).catch((e) => e);
    expect(err).toMatchObject({ code: 'nothing_found' });
  });
});

describe('what the photo is mainly of', () => {
  const at = (label: string, bbox: number[], confidence = 0.9) => ({ label, bbox, confidence });

  it('is the big thing in the middle, not the surest one at the edge', () => {
    const car = at('car', [100, 40, 300, 180], 0.7);
    const cup = at('cup', [0, 0, 30, 30], 0.98);
    expect(pickMain([cup, car], PHOTO)).toEqual([car]);
    expect(pickMain([], PHOTO)).toEqual([]);
  });

  it('is a small thing only when the finder is sure of it', () => {
    // 60 x 60 of 400 x 200 is under a twentieth.
    const box = [170, 70, 230, 130];
    expect(pickMain([at('zebra', box, 0.79)], PHOTO)).toEqual([]);
    expect(pickMain([at('person', box, 0.8)], PHOTO)).toHaveLength(1);
    expect(pickMain([at('zebra', [170, 60, 230, 130], 0.5)], PHOTO)).toHaveLength(1);
    expect(pickMain([at('bench', [0, 60, 400, 200], 0.49)], PHOTO)).toEqual([]);
  });

  it('is the person rather than a somewhat bigger thing beside them, but not than a big one', () => {
    const who = at('person', [160, 60, 200, 160]);
    expect(pickMain([at('car', [200, 80, 260, 160]), who], PHOTO)).toEqual([who]);
    const car = at('car', [200, 40, 380, 180]);
    expect(pickMain([who, car], PHOTO)).toEqual([car]);
  });

  it('is a whole group, without the people behind it or those it is not sure of', () => {
    const [a, b] = [at('person', [100, 20, 180, 200]), at('person', [200, 20, 280, 200])];
    const far = at('person', [350, 20, 370, 60]);
    const unsure = at('person', [20, 20, 100, 200], 0.4);
    const picked = pickMain([far, b, a, unsure, at('dog', [180, 20, 260, 200], 0.6)], PHOTO);
    expect(picked).toHaveLength(2);
    expect(picked).toEqual(expect.arrayContaining([a, b]));
  });

  it('takes every one of the group into the mask, and says which kind and how many', async () => {
    seen.objects = [at('person', [20, 10, 40, 40]), at('person', [50, 10, 70, 40])];
    const { fake, boxes } = sam();
    const o = await cutObject(fake, img, PHOTO, { main: true });
    expect(boxes).toHaveLength(2);
    expect(o.found).toMatchObject({ prompt: 'main', label: 'person', of: 2 });
    // Two of 80 x 120 px in 400 x 200.
    expect(o.coverage).toBe(0.24);
    expect([o.gray[100 * 400 + 100], o.gray[100 * 400 + 180], o.gray[100 * 400 + 220]]).toEqual([
      255, 0, 255,
    ]);
  });

  it('is said when nothing is known in the photo', async () => {
    const e = await cutObject(sam().fake, img, PHOTO, { main: true }).catch((x) => x);
    expect(e).toMatchObject({ code: 'nothing_found', message: NO_MAIN });
  });
});

describe('hair and fur', () => {
  it('are looked for on people and furry animals only, near the outline', () => {
    expect(hairReach('person', [0, 0, 1000, 2000])).toBe(30);
    expect(hairReach('cat', [0, 0, 20_000, 20_000])).toBe(250);
    expect(hairReach('person', [0, 0, 10, 900])).toBeUndefined();
    for (const hard of ['car', 'bottle', 'elephant']) {
      expect(hairReach(hard, [0, 0, 1000, 2000]), hard).toBeUndefined();
    }
  });

  it('come with a name, and with a box only when what is in it was asked for', async () => {
    seen.objects = [{ label: 'dog', bbox: [10, 0, 60, 50], confidence: 0.9 }];
    const { fake } = sam();
    expect((await cutObject(fake, img, PHOTO, { label: 'dog' })).hair).toBe(6);
    const around = { box: [30, 0, 250, 200] as [number, number, number, number] };
    expect((await cutObject(fake, img, PHOTO, around)).hair).toBeUndefined();
    expect((await cutObject(fake, img, PHOTO, around, { hair: true })).hair).toBe(6);
    // The dog's collar, not the dog.
    const part = { box: [100, 80, 160, 100] as [number, number, number, number] };
    expect((await cutObject(fake, img, PHOTO, part, { hair: true })).hair).toBeUndefined();
  });

  it('are left out, and the box still cut, when what is in it cannot be looked up', async () => {
    seen.breaks = true;
    const { fake, boxes } = sam();
    const box: [number, number, number, number] = [30, 0, 250, 200];
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const cut = await cutObject(fake, img, PHOTO, { box }, { hair: true });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/hair/), expect.any(Error));
    warn.mockRestore();
    expect(cut.hair).toBeUndefined();
    expect(cut.coverage).toBeGreaterThan(0);
    expect(boxes).toHaveLength(1);
  });
});

describe('models a module brings', () => {
  it('are found by the host once offered; a model nobody has is said in words, with no path', () => {
    const file = 'pro/only-in-a-module.onnx';
    const dir = mkdtempSync(join(tmpdir(), 'em-offered-'));
    mkdirSync(join(dir, 'pro'));
    writeFileSync(join(dir, file), 'x');
    expect(existsSync(resolveModelPath(file))).toBe(false);
    hostDetectionRuntime().offerModels!(dir);
    expect(resolveModelPath(file)).toBe(join(dir, file));
    const said = new ModelMissingError(file).message;
    expect(said).toContain('mode=polygon');
    expect(said).not.toContain('onnx');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cutObject, CutObjectError } from '@editmamei/detection/cut-object.ts';
import { hostDetectionRuntime, ModelMissingError } from '@editmamei/detection/runtime.ts';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveModelPath } from '@editmamei/detection/runtime.ts';

const seen = vi.hoisted(() => ({ objects: [] as unknown[] }));
vi.mock('@editmamei/detection/object-detector.ts', () => ({
  detectObjects: async () => ({ objects: seen.objects }),
}));
afterEach(() => {
  seen.objects = [];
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

  it('never calls an empty mask a cut', async () => {
    const err = await cutObject(sam(false).fake, img, PHOTO, { box: [0, 0, 9, 9] }).catch((e) => e);
    expect(err).toMatchObject({ code: 'nothing_found' });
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

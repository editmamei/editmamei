/**
 * The local object selection keeps one segmenter per PhotoCraft connection: the segmenter
 * remembers the last photo's embedding, so two conversations must never share one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const made: Array<{ calls: number }> = [];

vi.mock('@editmamei/detection/sam-segmenter.ts', () => ({
  OnnxSamSegmenter: class {
    calls = 0;
    constructor() {
      made.push(this);
    }
    async segment(img: { width: number; height: number }) {
      this.calls++;
      const mask = new Uint8Array(img.width * img.height);
      // A block in the middle, so the selection is neither empty nor everything.
      for (let y = Math.floor(img.height / 4); y < Math.floor((3 * img.height) / 4); y++) {
        for (let x = Math.floor(img.width / 4); x < Math.floor((3 * img.width) / 4); x++) {
          mask[y * img.width + x] = 1;
        }
      }
      return { mask, width: img.width, height: img.height, iou: 0.9 };
    }
  },
}));

const { selectObject } = await import('@editmamei/editors/photocraft/select.ts');
const { fakePhotoCraft } = await import('../fixtures/photocraft-fake.ts');

afterEach(() => {
  made.length = 0;
});

describe('selectObject segmenter', () => {
  it('uses a separate segmenter for each PhotoCraft, and the same one again for the same', async () => {
    const a = fakePhotoCraft().backend;
    const b = fakePhotoCraft().backend;
    const box = { box: [10, 10, 60, 50] as [number, number, number, number] };
    await selectObject(a, 0, box);
    await selectObject(b, 0, box);
    await selectObject(a, 0, box);
    expect(made).toHaveLength(2);
    expect(made.map((s) => s.calls)).toEqual([2, 1]);
  });
});

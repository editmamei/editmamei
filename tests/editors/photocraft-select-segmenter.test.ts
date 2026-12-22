/**
 * The local object selection keeps one segmenter per PhotoCraft connection: the segmenter
 * remembers the last photo's embedding, so two conversations must never share one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const made: Array<{ calls: number }> = [];
const asked: Array<{ seen: number[]; box: number[]; width: number; height: number }> = [];

vi.mock('@editmamei/detection/sam-segmenter.ts', () => ({
  OnnxSamSegmenter: class {
    calls = 0;
    seen: number[] = [];
    constructor() {
      made.push(this);
    }
    async encodeImage(img: { width: number; height: number }) {
      this.calls++;
      this.seen = [img.width, img.height];
      return 'embedding';
    }
    async segmentBox(_embedding: unknown, box: number[], width: number, height: number) {
      asked.push({ seen: this.seen, box, width, height });
      const mask = new Uint8Array(width * height);
      // A block in the middle, so the selection is neither empty nor everything.
      for (let y = Math.floor(height / 4); y < Math.floor((3 * height) / 4); y++) {
        for (let x = Math.floor(width / 4); x < Math.floor((3 * width) / 4); x++) {
          mask[y * width + x] = 1;
        }
      }
      return { mask, width, height, iou: 0.9 };
    }
  },
}));

const { selectObject } = await import('@editmamei/editors/photocraft/select.ts');
const { fakePhotoCraft } = await import('../fixtures/photocraft-fake.ts');

afterEach(() => {
  made.length = 0;
  asked.length = 0;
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

  it('shows the AI a picture, and asks for the mask in document pixels', async () => {
    const pc = fakePhotoCraft({ mode: 'headless' }).backend;
    const link = await pc.connect();
    const answer = link.callTool.bind(link);
    // A document four times the size of the picture PhotoCraft gives of it.
    link.callTool = async (name, args, ms) => {
      const r = await answer(name, args, ms);
      if (name === 'doc_inspect') Object.assign(r.data as object, { width: 400, height: 320 });
      return r;
    };
    await selectObject(pc, 0, { box: [40, 40, 240, 200] });
    expect(asked).toEqual([{ seen: [100, 80], box: [40, 40, 240, 200], width: 400, height: 320 }]);
  });
});

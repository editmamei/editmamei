/**
 * The local object selection keeps one segmenter per PhotoCraft connection: the segmenter
 * remembers the last photo's embedding, so two conversations must never share one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const points: Array<{ on: object[]; off: object[] }> = [];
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
    async segmentPointsAt(e: unknown, on: object[], off: object[], width: number, height: number) {
      points.push({ on, off });
      return this.segmentBox(e, [], width, height);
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

vi.mock('@editmamei/detection/object-detector.ts', () => ({
  detectObjects: async (_p: string, _o: unknown, img: { width: number; height: number }) => ({
    width: img.width,
    height: img.height,
    objects: [{ label: 'dog', bbox: [10, 20, 60, 70], confidence: 0.9 }],
  }),
}));

const { findObjectsIn } = await import('@editmamei/editors/photocraft/objects.ts');
const { selectObject } = await import('@editmamei/editors/photocraft/select.ts');
const { fakePhotoCraft } = await import('../fixtures/photocraft-fake.ts');

afterEach(() => {
  made.length = 0;
  asked.length = 0;
  points.length = 0;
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

  /** A PhotoCraft whose document is 500 x 240, shown in a 100 x 80 picture: 5 and 3 to one. */
  async function large() {
    const pc = fakePhotoCraft({ mode: 'headless' }).backend;
    const link = await pc.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      const r = await answer(name, args, ms);
      if (name === 'doc_inspect') Object.assign(r.data as object, { width: 500, height: 240 });
      return r;
    };
    return pc;
  }

  it('shows the AI a picture, and asks for the mask in document pixels', async () => {
    await selectObject(await large(), 0, { box: [40, 40, 240, 200] });
    expect(asked).toEqual([{ seen: [100, 80], box: [40, 40, 240, 200], width: 500, height: 240 }]);
  });

  it('gives points in document pixels, the one to leave out too', async () => {
    await selectObject(await large(), 0, { point: [250, 120], exclude: [20, 30] });
    expect(points).toEqual([{ on: [{ x: 250, y: 120 }], off: [{ x: 20, y: 30 }] }]);
    expect(asked[0]).toMatchObject({ width: 500, height: 240 });
  });

  it('turns the box of a thing found in the picture into document pixels', async () => {
    const pc = await large();
    const found = await findObjectsIn(pc, 0);
    expect(found).toEqual({
      width: 500,
      height: 240,
      objects: [{ label: 'dog', bbox: [50, 60, 300, 210], confidence: 0.9 }],
    });
    await selectObject(pc, 0, { label: 'dog' });
    expect(asked[0]!.box).toEqual([50, 60, 300, 210]);
  });
});

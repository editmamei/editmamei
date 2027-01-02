/**
 * The local object selection keeps one segmenter per PhotoCraft connection: the segmenter
 * remembers the last photo's embedding, so two conversations must never share one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const points: Array<{ on: object[]; off: object[] }> = [];
const made: Array<{ calls: number }> = [];
const state = vi.hoisted(() => ({ model: true, fills: true, objects: [] as object[] }));
const DOG = { label: 'dog', bbox: [10, 20, 60, 70], confidence: 0.9 };
const asked: Array<{ seen: number[]; box: number[]; width: number; height: number }> = [];

vi.mock('@editmamei/detection/sam-segmenter.ts', () => ({
  hasSegmenter: () => state.model,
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
      if (!state.fills) return { mask, width, height, iou: 0.1 };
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
    objects: state.objects,
  }),
}));

const { findObjectsIn } = await import('@editmamei/editors/photocraft/objects.ts');
const { selectObject, selectSubject } = await import('@editmamei/editors/photocraft/select.ts');
const { fakePhotoCraft } = await import('../fixtures/photocraft-fake.ts');
const { setPhotoCraft } = await import('@editmamei/editors/photocraft/connection.ts');
const { photocraftAdapter } = await import('@editmamei/verbs/adapters/photocraft.ts');

beforeEach(() => {
  state.model = true;
  state.fills = true;
  state.objects = [DOG];
});

afterEach(() => {
  setPhotoCraft(undefined);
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

/** The refinements sent to PhotoCraft. */
const refined = (sent: Array<{ id: string; params: Record<string, unknown> }>) =>
  sent.filter((s) => s.id === 'select.refineEdge').map((s) => s.params);

describe('hair and fur', () => {
  it('are followed when asked for, before the edge is softened', async () => {
    const pc = fakePhotoCraft();
    const r = await selectObject(pc.backend, 0, { label: 'dog' }, { hair: true, featherPx: 1 });
    // The dog is 50 x 50 px.
    expect(refined(pc.sent)).toEqual([{ radius: 2 }]);
    expect(r.hairPx).toBe(2);
    const ids = pc.sent.map((s) => s.id);
    expect(ids.indexOf('select.refineEdge')).toBeLessThan(ids.indexOf('select.modify.feather'));
  });

  it('are in what the select verb answers, for a thing that has any', async () => {
    setPhotoCraft(fakePhotoCraft().backend);
    const ctx = {
      doc: { editor: 'photocraft' as const, id: '0' },
      invoke: async (): Promise<never> => {
        throw new Error('no tools');
      },
      has: () => false,
    };
    const select = async (label: string) =>
      (await photocraftAdapter.bindings.select!.named_object!.run({ label }, ctx))
        .structuredContent;
    expect(await select('dog')).toMatchObject({ hair_edge_px: 2 });
    state.objects = [{ ...DOG, label: 'car' }];
    expect(await select('car')).not.toHaveProperty('hair_edge_px');
  });

  it('are left alone on a hard thing, unasked, and where a selection is added to', async () => {
    const pc = fakePhotoCraft();
    await selectObject(pc.backend, 0, { label: 'dog' });
    await selectObject(pc.backend, 0, { label: 'dog' }, { hair: true, combine: 'add' });
    state.objects = [{ ...DOG, label: 'car' }];
    await selectObject(pc.backend, 0, { label: 'car' }, { hair: true });
    expect(refined(pc.sent)).toEqual([]);
  });
});

describe('selectSubject', () => {
  it('takes what the AI knows, without PhotoCraft’s own finder', async () => {
    const pc = fakePhotoCraft();
    const r = await selectSubject(pc.backend, 0);
    expect(r.found).toMatchObject({ prompt: 'main', label: 'dog' });
    expect(pc.commands()).not.toContain('select.subject');
  });

  it('outlines a thing the AI has no name for in the box PhotoCraft finds', async () => {
    state.objects = [];
    const pc = fakePhotoCraft();
    const r = await selectSubject(pc.backend, 0);
    expect(pc.commands()).toContain('select.subject');
    expect(r.found).toMatchObject({ prompt: 'box' });
    expect(asked).toHaveLength(1);
  });

  it('keeps what PhotoCraft found, finished as asked, when the AI outlines nothing there', async () => {
    state.objects = [];
    state.fills = false;
    const pc = fakePhotoCraft();
    const r = await selectSubject(pc.backend, 0, { featherPx: 2, invert: true });
    expect(r).toMatchObject({ hasSelection: true, coverage: 0.25 });
    const ids = pc.commands();
    expect(ids.indexOf('select.modify.feather')).toBeGreaterThan(ids.indexOf('select.subject'));
    expect(ids).toContain('select.inverse');
    expect(ids).not.toContain('select.loadSelection');
  });

  it.each([
    ['select.refineEdge', { hair: true }],
    ['select.modify.feather', { featherPx: 2 }],
    ['select.inverse', { invert: true }],
  ])('is refused when %s leaves nothing of it', async (empties, m) => {
    const of = async (go: typeof selectSubject) => {
      const pc = fakePhotoCraft({ empties, selected: [0, 0, 100, 80] });
      await expect(go(pc.backend, 0, m)).rejects.toThrow('nothing stays selected');
      return pc.commands();
    };
    await of((pc, i, how) => selectObject(pc, i, { label: 'dog' }, how));
    await of(selectSubject);
    // Too unsure for the main thing, but seen in the box PhotoCraft finds.
    state.objects = [{ ...DOG, bbox: [0, 0, 100, 80], confidence: 0.4 }];
    expect(await of(selectSubject)).toContain('select.subject');
  });

  it('is refused when finishing leaves nothing of what PhotoCraft found itself', async () => {
    state.objects = [];
    state.fills = false;
    for (const model of [true, false]) {
      state.model = model;
      const pc = fakePhotoCraft({ empties: 'select.inverse' });
      await expect(selectSubject(pc.backend, 0, { invert: true })).rejects.toThrow(
        'nothing stays selected'
      );
    }
  });

  it('leaves it to PhotoCraft without the model, and where a selection is added to', async () => {
    state.objects = [];
    const pc = fakePhotoCraft();
    expect((await selectSubject(pc.backend, 0, { combine: 'add' })).found).toBeUndefined();
    state.model = false;
    expect((await selectSubject(pc.backend, 0)).found).toBeUndefined();
    expect(pc.commands().filter((c) => c === 'select.subject')).toHaveLength(2);
    expect(asked).toEqual([]);
  });
});

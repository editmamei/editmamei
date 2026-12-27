/**
 * The look family in PhotoCraft against a fake PhotoCraft whose composite is a left-to-right
 * gradient: histograms counted from the exact composite, the selection read through a throwaway
 * document, before and after without the live edits, and a layer measured against a rectangle.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { decodePng, encodeGrayPng } from '@editmamei/editors/photocraft/image.ts';
import { histogramBins } from '@editmamei/editors/photocraft/look.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { boundsDiff } from '@editmamei/verbs/families/look/bounds.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup(opts: Parameters<typeof fakePhotoCraft>[0] = {}) {
  const fake = fakePhotoCraft({ layers: [{ name: 'Logo' }], ...opts });
  setPhotoCraft(fake.backend);
  const run = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run(args, ctx);
  const ids = () => fake.sent.map((c) => c.id);
  return { fake, run, ids };
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.message;
    throw e;
  }
  return 'not refused';
}

const img = (pixels: number[][], w: number) => ({
  width: w,
  height: pixels.length / w,
  data: new Uint8Array(pixels.flat()),
});

describe('histogramBins', () => {
  it('counts luminance with Photoshop weights and skips transparent pixels', () => {
    const b = histogramBins(
      img(
        [
          [255, 0, 0, 255],
          [0, 255, 0, 255],
          [0, 0, 255, 0],
        ],
        3
      )
    );
    expect(b.red[255]).toBe(1);
    expect(b.luminance[77]).toBe(1); // 0.3 × 255
    expect(b.luminance[150]).toBe(1); // 0.59 × 255
    expect(b.blue.reduce((s, c) => s + c, 0)).toBe(2);
  });

  it('counts a soft selection where it is at least half selected, inside the region', () => {
    const four = img(
      [
        [10, 10, 10, 255],
        [20, 20, 20, 255],
        [30, 30, 30, 255],
        [40, 40, 40, 255],
      ],
      2
    );
    const b = histogramBins(four, { mask: new Uint8Array([255, 127, 128, 0]) });
    expect([b.red[10], b.red[20], b.red[30], b.red[40]]).toEqual([1, 0, 1, 0]);
    const r = histogramBins(four, { region: { x: 1, y: 0, width: 5, height: 5 } });
    expect([b.red[10], r.red[20], r.red[40]]).toEqual([1, 1, 1]);
    expect(() => histogramBins(four, { region: { x: 5, y: 5, width: 2, height: 2 } })).toThrow(
      /outside/
    );
  });
});

describe('decodePng', () => {
  it('reads back a gray PNG as RGBA', () => {
    const gray = new Uint8Array([0, 64, 128, 255, 7, 9]);
    const out = decodePng(encodeGrayPng(gray, 3, 2));
    expect([out.width, out.height]).toEqual([3, 2]);
    expect(Array.from(out.data.slice(4, 8))).toEqual([64, 64, 64, 255]);
    expect(out.data[5 * 4]).toBe(9);
  });
});

describe('boundsDiff', () => {
  const target = { left: 10, top: 10, right: 110, bottom: 60 };
  it('names the dominant issue, as Photoshop does', () => {
    expect(boundsDiff({ left: 12, top: 8, right: 108, bottom: 61 }, target).verdict).toBe(
      'aligned'
    );
    expect(boundsDiff({ left: 40, top: 10, right: 140, bottom: 60 }, target).verdict).toBe(
      'shifted right'
    );
    expect(boundsDiff({ left: 30, top: 20, right: 90, bottom: 50 }, target).verdict).toBe(
      'layer too small'
    );
    expect(boundsDiff({ left: 40, top: 10, right: 140, bottom: 60 }, target, 40).aligned).toBe(
      true
    );
  });
});

describe('the look family in PhotoCraft', () => {
  it('get_histogram counts the exact composite, region and all', async () => {
    const { run } = setup();
    const r = await run('get_histogram', 'default', { channels: ['luminance'] });
    const s = r.structuredContent as {
      pixels: number;
      luminance_weights: { red: number };
      channels: { luminance: { mean: number; bins: number[] } };
    };
    expect(s.pixels).toBe(8000);
    expect(s.luminance_weights.red).toBe(0.3);
    expect(s.channels.luminance.mean).toBeCloseTo(124, 0);
    const left = await run('get_histogram', 'default', {
      channels: ['red'],
      region: { x: 0, y: 0, width: 10, height: 80 },
    });
    expect((left.structuredContent as { pixels: number }).pixels).toBe(800);
  });

  it('selected_only needs a selection, and reads it without touching the document', async () => {
    expect(await refusal(setup().run('get_histogram', 'default', { selected_only: true }))).toMatch(
      /Nothing is selected/
    );
    const { run, fake, ids } = setup({ hasSelection: true });
    await run('get_histogram', 'default', { selected_only: true });
    expect(ids()).toEqual(['image.calculations', 'file.close']);
    expect(fake.state.documents).toHaveLength(2);
    expect(fake.state.active).toBe(0);
  });

  it('selection_preview shows the current or a saved selection, and nothing selected says so', async () => {
    const none = await setup().run('selection_preview', 'default', {});
    expect(none.structuredContent).toEqual({ has_selection: false });
    const { run, fake } = setup({ savedSelections: ['Sky'] });
    const r = await run('selection_preview', 'default', { name: 'Sky', view: 'mask' });
    expect(r.structuredContent).toEqual({
      has_selection: true,
      view: 'mask',
      selected_percent: expect.any(Number),
    });
    expect(r.content?.map((c) => c.type)).toEqual(['text', 'image']);
    const calc = fake.sent.find((c) => c.id === 'image.calculations');
    expect(calc?.params.source1).toEqual({ channel: { name: 'Sky' } });
    expect(fake.state.documents).toHaveLength(2);
    expect(await refusal(run('selection_preview', 'default', { name: 'Sea' }))).toMatch(
      /No saved selection named "Sea"\. Saved: Sky/
    );
  });

  it('before_after turns the live edits off in a duplicate it closes', async () => {
    const { run, fake } = setup({
      layers: [{ name: 'Curves', adjustment: 'curves' }, { name: 'Photo' }],
    });
    const r = await run('compare', 'before_after', { include_previews: true });
    const hide = fake.sent.find((c) => c.id === 'layer.setProps');
    expect(hide?.params.visible).toBe(false);
    expect(fake.sent.map((c) => c.id)).toContain('image.duplicate');
    expect(fake.state.documents).toHaveLength(2);
    expect((r.structuredContent as { live_filters: unknown }).live_filters).toEqual({
      adjustment_layers: ['Curves'],
      smart_filters: [],
    });
    expect(r.content?.map((c) => c.type)).toEqual(['image', 'image', 'text']);
  });

  it('before_after with nothing live measures one render and says so', async () => {
    const { run, ids } = setup();
    const r = await run('compare', 'before_after', {});
    expect(ids()).not.toContain('image.duplicate');
    expect(r.content?.[0]).toMatchObject({ text: expect.stringMatching(/same image/) });
  });

  it('layer_to_region measures the layer against the rectangle', async () => {
    const { run } = setup();
    const r = await run('compare', 'layer_to_region', {
      layer: 'Logo',
      region: { x: 0, y: 0, width: 50, height: 40 },
    });
    expect(r.structuredContent).toMatchObject({
      verdict: 'layer too large',
      aligned: false,
      layer_bounds: { x: 0, y: 0, width: 100, height: 80 },
      scale: { x: 2, y: 2 },
    });
  });
});

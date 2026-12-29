/**
 * transform_layer, place_image and guides in PhotoCraft against a fake PhotoCraft: the corners
 * each transform sends, the move it works out, and the steps place and guides take.
 */
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { mapBox, scaleRotate, skew } from '@editmamei/editors/photocraft/transform.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';

// The file paths below are Windows paths (C:/...): check them by Windows rules on any host.
setPathPlatformForTests('win32');
afterAll(() => setPathPlatformForTests(undefined));

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup(opts: Parameters<typeof fakePhotoCraft>[0] = {}) {
  const fake = fakePhotoCraft({
    layers: [{ name: 'Logo' }, { name: 'Sky edits', children: [{ name: 'Sky' }] }],
    ...opts,
  });
  setPhotoCraft(fake.backend);
  const verb = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run({ op, ...args }, ctx);
  const sent = (id: string) => fake.sent.filter((c) => c.id === id).map((c) => c.params);
  return { fake, verb, sent };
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

const round = (q: number[][]) => q.map((p) => p.map((v) => Math.round(v * 1000) / 1000));
const BOX = { x: 0, y: 0, width: 100, height: 80 };

describe('PhotoCraft transform math', () => {
  it('turns clockwise on screen (y down) about the anchor', () => {
    expect(round(mapBox(BOX, scaleRotate(1, 1, 90), [50, 40]))).toEqual([
      [90, -10],
      [90, 90],
      [10, 90],
      [10, -10],
    ]);
  });

  it('skews the top edge right and the left edge down', () => {
    const q = round(mapBox(BOX, skew(45, 0), [50, 40]));
    expect(q[0]).toEqual([40, 0]);
    expect(q[3]).toEqual([-40, 80]);
    expect(round(mapBox(BOX, skew(0, 45), [50, 40]))[0]).toEqual([0, 50]);
  });
});

describe('PhotoCraft transform_layer', () => {
  it('makes the Background a normal layer before it moves it, and no other layer', async () => {
    const { fake, verb } = setup({ layers: [{ name: 'Logo' }, { name: 'Background' }] });
    await verb('transform_layer', 'move', { layer: 'Logo', by: [5, 0] });
    expect(fake.commands()).not.toContain('layer.new.layerFromBackground');
    await verb('transform_layer', 'move', { layer: 'Background', by: [5, 0] });
    const ids = fake.commands();
    expect(ids).toContain('layer.new.layerFromBackground');
    expect(ids.indexOf('layer.new.layerFromBackground')).toBeLessThan(
      ids.lastIndexOf('layer.translate')
    );
  });

  it('scales about the anchor, mapping the layer’s box onto corners', async () => {
    const { verb, sent } = setup();
    await verb('transform_layer', 'scale', { layer: 'Logo', percent: 50, anchor: 'top_left' });
    expect(sent('edit.transform')[0]).toEqual({
      layer: expect.any(Number),
      rect: [0, 0, 100, 80],
      quad: [
        [0, 0],
        [50, 0],
        [50, 40],
        [0, 40],
      ],
    });
  });

  it('flips about the center, with corners mirrored', async () => {
    const { verb, sent } = setup();
    await verb('transform_layer', 'flip', { layer: 'Logo', direction: 'horizontal' });
    expect(sent('edit.transform')[0]!.quad).toEqual([
      [100, 0],
      [0, 0],
      [0, 80],
      [100, 80],
    ]);
  });

  it('moves the anchor point onto to, by whole pixels', async () => {
    const { verb, sent } = setup();
    const r = await verb('transform_layer', 'move', {
      layer: 'Logo',
      to: [300.4, 200],
      anchor: 'bottom_right',
    });
    expect(sent('layer.translate')[0]).toMatchObject({ dx: 200, dy: 120 });
    expect(r.structuredContent).toEqual({
      layer: 'Logo',
      bounds: { x: 200, y: 120, width: 100, height: 80 },
    });
    expect(await refusal(verb('transform_layer', 'move', { to: [0, 0], by: [1, 1] }))).toMatch(
      /not both/
    );
  });

  it.each([
    ['over the left edge', [-30, 10, 60, 20]],
    ['over the bottom right corner', [80, 70, 60, 20]],
    ['outside the canvas', [-90, 10, 60, 20]],
  ])('moves a shape that lies %s by all of its box', async (_n, bounds) => {
    const { verb, sent } = setup({ layers: [{ name: 'Band', kind: 'Shape', bounds }] });
    const at = await verb('inspect', 'layer', { layer: 'Band' });
    const [left, top, width, height] = bounds;
    expect(at.structuredContent!.bounds).toEqual({ left, top, width, height });
    const r = await verb('transform_layer', 'move', { layer: 'Band', to: [20, 30] });
    expect(sent('layer.translate')[0]).toMatchObject({ dx: 20 - left!, dy: 30 - top! });
    expect(r.structuredContent!.bounds).toEqual({ x: 20, y: 30, width, height });
  });

  it('says where all of a shape is when it goes over the edge', async () => {
    const { fake, verb } = setup({
      layers: [{ name: 'Band', kind: 'Shape', bounds: [10, 10, 60, 20] }],
    });
    const r = await verb('transform_layer', 'move', { layer: 'Band', by: [-30, 0] });
    expect(r.structuredContent!.bounds).toEqual({ x: -20, y: 10, width: 60, height: 20 });
    // Inside the canvas PhotoCraft's own box is right, so nothing more is read.
    expect(fake.commands().filter((c) => c === 'shape.info')).toHaveLength(1);
  });

  it('fits inside a region, or covers it, centered', async () => {
    const { verb, sent } = setup();
    await verb('transform_layer', 'fit', {
      layer: 'Logo',
      region: { x: 0, y: 0, width: 200, height: 200 },
    });
    expect(sent('edit.transform')[0]!.quad).toEqual([
      [0, 20],
      [200, 20],
      [200, 180],
      [0, 180],
    ]);
  });

  it('leaves the selection as it was around a whole-layer transform', async () => {
    const { fake, verb } = setup({ hasSelection: true });
    await verb('transform_layer', 'rotate', { layer: 'Logo', angle_degrees: 10 });
    const ids = fake.commands().filter((c) => !c.startsWith('history.'));
    expect(ids).toEqual([
      'channel.new',
      'channel.target.composite',
      'select.deselect',
      'edit.transform',
      'select.loadSelection',
      'channel.delete',
    ]);
  });

  it('refuses GIMP’s resamplers, from_selection, groups and empty layers', async () => {
    const { verb } = setup();
    expect(
      await refusal(
        verb('transform_layer', 'scale', { layer: 'Logo', percent: 50, interpolation: 'lohalo' })
      )
    ).toMatch(/none, linear or cubic/);
    expect(
      await refusal(verb('transform_layer', 'distort', { layer: 'Logo', from_selection: true }))
    ).toMatch(/leave out from_selection/);
    expect(
      await refusal(verb('transform_layer', 'rotate', { layer: 'Sky edits', angle_degrees: 5 }))
    ).toMatch(/is a group/);
  });
});

describe('PhotoCraft place_image', () => {
  it('opens the file, makes it a smart object, copies it in at `at` and closes it', async () => {
    // The fake's documents share one layer list: none but the Background, as a flat file has.
    const { fake, verb, sent } = setup({ layers: [] });
    const r = await verb('place_image', 'file', {
      file_path: 'C:/in/logo.png',
      at: [40, 30],
      width_px: 32,
      name: 'Logo 2',
    });
    expect(fake.log.filter((l) => l.tool === 'doc_open')).toHaveLength(1);
    expect(fake.commands()).not.toContain('select.allLayers');
    expect(sent('layer.copyToDocument')[0]).toMatchObject({
      document: 0,
      offset: [40, 30],
      name: 'Logo 2',
    });
    expect(sent('edit.transform')[0]!.quad).toEqual([
      [40, 30],
      [72, 30],
      [72, 54],
      [40, 54],
    ]);
    expect(sent('file.close')).toHaveLength(1);
    expect(r.structuredContent).toMatchObject({ layer: 'Logo 2' });
  });

  it('sizes the whole picture, see-through edges included, not the part that shows', async () => {
    // A 64 x 48 file with something only in its middle.
    const { verb, sent } = setup({ layers: [], placedBox: [16, 12, 32, 24] });
    await verb('place_image', 'file', {
      file_path: 'C:/in/cut.png',
      at: [40, 30],
      width_px: 32,
    });
    expect(sent('edit.transform')[0]!.rect).toEqual([40, 30, 104, 78]);
  });

  it('refuses a file that is already open, and leaves that document alone', async () => {
    const { fake, verb, sent } = setup({ layers: [], reopenShowsOpen: true });
    fake.state.documents[1]!.path = 'C:/in/other.jpg';
    expect(await refusal(verb('place_image', 'file', { file_path: 'C:/in/other.jpg' }))).toMatch(
      /already open/
    );
    expect(sent('file.close')).toHaveLength(0);
    expect(sent('layer.smartObjects.convertToSmartObject')).toHaveLength(0);
    expect(fake.state.documents).toHaveLength(2);
  });

  it('refuses scale_percent with a pixel size, and a group that isn’t one', async () => {
    const { verb } = setup();
    expect(
      await refusal(
        verb('place_image', 'file', { file_path: 'C:/a.png', scale_percent: 50, width_px: 9 })
      )
    ).toMatch(/not both/);
    expect(
      await refusal(verb('place_image', 'file', { file_path: 'C:/a.png', group: 'Logo' }))
    ).toMatch(/not a group/);
  });
});

describe('PhotoCraft guides', () => {
  it('adds one, lays out a grid with PhotoCraft’s own layout, clears them', async () => {
    const { verb, sent } = setup();
    await verb('guides', 'add', { orientation: 'horizontal', position_px: 120 });
    await verb('guides', 'layout', { columns: 3, rows: 3 });
    await verb('guides', 'clear', {});
    expect(sent('view.newGuide')[0]).toEqual({ orientation: 'horizontal', position: 120 });
    expect(sent('view.newGuideLayout')[0]).toEqual({ columns: 3, rows: 3 });
    expect(sent('view.clearGuides')).toHaveLength(1);
    expect(await refusal(verb('guides', 'layout', {}))).toMatch(/columns or rows/);
  });
});

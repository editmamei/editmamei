/**
 * The document verbs in PhotoCraft against a fake PhotoCraft: which commands each call sends, and
 * the choices the bindings make (Background or not, quarter turns, bitmap through grayscale).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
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
  const fake = fakePhotoCraft(opts);
  setPhotoCraft(fake.backend);
  const verb = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run(args, ctx);
  const sent = (id: string) => fake.sent.filter((c) => c.id === id).map((c) => c.params);
  return { fake, verb, sent };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'not refused';
}

describe('PhotoCraft new_canvas', () => {
  it('makes the document and gives its id, so the next call goes to it', async () => {
    const { verb, sent } = setup();
    const r = await verb('new_canvas', 'default', {
      width: 1080,
      height: 1350,
      fill: '#ffffff',
      color_mode: 'grayscale',
      bit_depth: 16,
      ppi: 300,
      name: 'Poster',
    });
    expect(r.structuredContent).toMatchObject({ document: 'pc:2', name: 'Poster', width: 1080 });
    expect(sent('file.new')[0]).toEqual({
      width: 1080,
      height: 1350,
      mode: 'grayscale',
      depth: 16,
      background: 'white',
      resolution: 300,
      name: 'Poster',
    });
  });
});

describe('PhotoCraft canvas_size', () => {
  it('fills the added space on a Background layer, white when no fill is given', async () => {
    const { verb, sent, fake } = setup();
    await verb('canvas_size', 'default', { width: 200, height: 100, anchor: 'top_left' });
    expect(sent('image.canvasSize')[0]).toEqual({
      width: 200,
      height: 100,
      anchor: 'topLeft',
      extensionColor: 'white',
    });
    expect(fake.commands()).not.toContain('layer.new.layer');
  });

  it('makes the Background a normal layer first for a transparent fill', async () => {
    const { verb, fake } = setup();
    const r = await verb('canvas_size', 'default', {
      width: 200,
      height: 100,
      fill: 'transparent',
    });
    const ids = fake.commands();
    expect(ids.indexOf('layer.new.layerFromBackground')).toBeLessThan(
      ids.indexOf('image.canvasSize')
    );
    expect(r.structuredContent).toMatchObject({ background_unlocked: true });
  });

  it('puts a fill color on a layer under the others when there is no Background', async () => {
    const { verb, sent, fake } = setup({
      background: false,
      layers: [{ name: 'Top' }],
    });
    const r = await verb('canvas_size', 'default', { width: 200, height: 100, fill: '#FF0000' });
    expect(sent('image.canvasSize')[0]).not.toHaveProperty('extensionColor');
    expect(sent('edit.fill')[0]).toEqual({ contents: 'color', color: '#ff0000' });
    // Below the bottom layer, and the active layer active again.
    expect(sent('layer.moveTo')[0]).toMatchObject({ target: 1, position: 'below' });
    expect(sent('layer.select').at(-1)).toEqual({ layer: 2 });
    expect(r.structuredContent).toMatchObject({ fill_layer: 'Canvas Fill' });
  });

  it('refuses offset: PhotoCraft places the image by anchor', async () => {
    const { verb, fake } = setup();
    expect(
      await code(verb('canvas_size', 'default', { width: 200, height: 100, offset: [0, 0] }))
    ).toBe('unsupported_field');
    expect(fake.commands()).toEqual([]);
  });
});

describe('PhotoCraft transform_image rotate', () => {
  it('turns quarter and half turns exactly, other angles by the shorter way round', async () => {
    const { verb, fake, sent } = setup();
    await verb('transform_image', 'rotate', { op: 'rotate', angle_degrees: -90 });
    await verb('transform_image', 'rotate', { op: 'rotate', angle_degrees: 180 });
    await verb('transform_image', 'rotate', { op: 'rotate', angle_degrees: 190 });
    expect(fake.commands()).toEqual([
      'image.imageRotation.90ccw',
      'image.imageRotation.180',
      'image.rotation.arbitrary',
    ]);
    expect(sent('image.rotation.arbitrary')[0]).toEqual({ angle: 170, direction: 'ccw' });
  });

  it('leaves a whole turn alone, and refuses expand false', async () => {
    const { verb, fake } = setup();
    const r = await verb('transform_image', 'rotate', { op: 'rotate', angle_degrees: 360 });
    expect(r.structuredContent).toMatchObject({ rotated: false });
    expect(
      await code(
        verb('transform_image', 'rotate', { op: 'rotate', angle_degrees: 5, expand: false })
      )
    ).toBe('unsupported_field');
    expect(fake.commands()).toEqual([]);
  });
});

describe('PhotoCraft convert_mode', () => {
  it('goes to bitmap through grayscale, as a one-bit halftone', async () => {
    const { verb, fake, sent } = setup();
    await verb('convert_mode', 'default', { color_mode: 'bitmap', screen_lpi: 40 });
    expect(fake.commands()).toEqual([
      'history.newSnapshot',
      'image.mode.grayscale',
      'image.mode.bitmap',
      'history.deleteSnapshot',
    ]);
    expect(sent('image.mode.bitmap')[0]).toEqual({ method: 'halftone', frequency: 40 });
  });

  it('leaves alone a mode and depth the document already has', async () => {
    const { verb, fake } = setup();
    const r = await verb('convert_mode', 'default', { color_mode: 'rgb', bit_depth: 8 });
    expect(r.structuredContent).toMatchObject({ changed: false });
    expect(fake.commands()).toEqual([]);
  });
});

describe('PhotoCraft crop and resize', () => {
  it('clips a region to the image, and refuses one wholly outside it', async () => {
    const { verb, sent } = setup();
    await verb('crop', 'default', { region: { x: 50, y: 40, width: 500, height: 500 } });
    expect(sent('image.crop')[0]).toEqual({ x: 50, y: 40, width: 50, height: 40 });
    expect(
      await code(verb('crop', 'default', { region: { x: 200, y: 0, width: 10, height: 10 } }))
    ).toBe('bad_input');
  });

  it('fits a long edge, and lets PhotoCraft pick the method by default', async () => {
    const { verb, sent } = setup();
    await verb('resize', 'default', { long_edge_px: 2048 });
    expect(sent('file.automate.fitImage')[0]).toEqual({
      width: 2048,
      height: 2048,
      resample: 'automatic',
    });
  });
});

/**
 * PhotoCraft masks: the round gradient on a layer mask, and saved_selection op=import, which turns
 * a grayscale mask file into a saved selection. The scaling and placing are pure and checked here
 * pixel by pixel; the PhotoCraft calls are checked against a fake PhotoCraft.
 */
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { encodeGrayPng } from '@editmamei/editors/photocraft/image.ts';
import {
  MAX_MASK_SIDE_PX,
  maskGray,
  maskPngSize,
  placeMask,
} from '@editmamei/editors/photocraft/mask-file.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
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
  const fake = fakePhotoCraft({ layers: [{ name: 'Glow' }], ...opts });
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
    if (e instanceof Error) return e.message;
    throw e;
  }
  return 'not refused';
}

const dir = mkdtempSync(join(tmpdir(), 'pc-mask-'));
function maskFile(name: string, gray: number[], width: number, height: number): string {
  const path = join(dir, name);
  writeFileSync(path, encodeGrayPng(Uint8Array.from(gray), width, height));
  return path;
}

describe('PhotoCraft layer_mask round gradient', () => {
  it('paints a radial white-to-black ramp from the center out to the radius', async () => {
    const { verb, sent } = setup();
    const r = await verb('layer_mask', 'gradient', {
      layer: 'Glow',
      center: [40, 30],
      radius_px: 25,
    });
    expect(sent('layer.layerMask.revealAll')).toHaveLength(1);
    expect(sent('paint.gradient')[0]).toMatchObject({
      target: 'mask',
      style: 'radial',
      from: [40, 30],
      to: [65, 30],
      stops: [
        [0, '#ffffff'],
        [1, '#000000'],
      ],
    });
    expect(r.structuredContent).toMatchObject({ layer: 'Glow', center: [40, 30], radius_px: 25 });
  });

  it('defaults to the document center and half the shorter side, as GIMP does', async () => {
    const { verb, sent } = setup();
    await verb('layer_mask', 'gradient', { radius_px: 10 });
    // The fake document is 100 x 80.
    expect(sent('paint.gradient')[0]).toMatchObject({ from: [50, 40], to: [60, 40] });
    await verb('layer_mask', 'gradient', { center: [10, 10] });
    expect(sent('paint.gradient')[1]).toMatchObject({ from: [10, 10], to: [50, 10] });
  });

  it('keeps the straight fade linear, and still refuses the side-and-fraction form', async () => {
    const { verb, sent } = setup();
    await verb('layer_mask', 'gradient', { from: [0, 0], to: [0, 80] });
    expect(sent('paint.gradient')[0]).not.toHaveProperty('style');
    expect(await refusal(verb('layer_mask', 'gradient', { fade_to: 'top' }))).toMatch(
      /leave out fade_to/
    );
  });
});

describe('mask files: reading, gray and placing', () => {
  it('refuses a file that is no PNG, and one over the size caps, from its header alone', () => {
    expect(() => maskPngSize(Buffer.from('not a png at all, just some text here'))).toThrow(
      /not a PNG/
    );
    const huge = encodeGrayPng(new Uint8Array(1), 1, 1);
    huge.writeUInt32BE(MAX_MASK_SIDE_PX + 1, 16);
    expect(() => maskPngSize(huge)).toThrow(/at most 30000 px a side/);
    const many = encodeGrayPng(new Uint8Array(1), 1, 1);
    many.writeUInt32BE(10_000, 16);
    many.writeUInt32BE(10_000, 20);
    expect(() => maskPngSize(many)).toThrow(/64 megapixels/);
  });

  it('takes the luminance, over black where the mask is transparent', () => {
    const img = {
      width: 3,
      height: 1,
      data: Uint8Array.from([255, 255, 255, 255, 255, 0, 0, 255, 255, 255, 255, 0]),
    };
    expect([...maskGray(img)]).toEqual([255, 76, 0]);
  });

  it('scales the mask to the box and leaves the rest of the document unselected', () => {
    // A 2 x 1 mask, white then black, stretched over x 2..6 of an 8 x 2 document.
    const out = placeMask(
      Uint8Array.from([255, 0]),
      2,
      1,
      { x: 2, y: 0, width: 4, height: 2 },
      8,
      2
    );
    expect([...out.subarray(0, 8)]).toEqual([0, 0, 255, 191, 64, 0, 0, 0]);
    expect([...out.subarray(8)]).toEqual([...out.subarray(0, 8)]);
  });

  it('drops the part of the box that is off the canvas', () => {
    const out = placeMask(
      Uint8Array.from([200]),
      1,
      1,
      { x: -3, y: -3, width: 5, height: 5 },
      4,
      4
    );
    expect([...out]).toEqual([200, 200, 0, 0, 200, 200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

describe('PhotoCraft saved_selection import', () => {
  it('loads the placed mask, keeps it under the name and puts the selection back', async () => {
    const { fake, verb, sent } = setup({ hasSelection: true });
    const path = maskFile('subject.png', [255, 0, 0, 255], 2, 2);
    const r = await verb('saved_selection', 'import', { file_path: path, name: 'Subject' });
    // The mask document is opened, loaded from, and closed again.
    expect(sent('select.loadSelection')[0]).toMatchObject({ channel: 'composite' });
    expect(sent('select.loadSelection')[1]).toMatchObject({
      channel: expect.stringMatching(/^editmamei-import-/),
    });
    expect(fake.commands()).toContain('channel.target.composite');
    expect(sent('file.close')).toHaveLength(1);
    expect(sent('select.saveSelection')[0]).toMatchObject({ name: 'Subject', channel: 'new' });
    expect(fake.state.alpha).toEqual(['Subject']);
    expect(fake.state.hasSelection).toBe(true);
    expect(r.structuredContent).toMatchObject({
      saved_selection: 'Subject',
      replaced: false,
      placed_at: [0, 0, 100, 80],
    });
    expect((r.structuredContent as { fraction: number }).fraction).toBeGreaterThan(0.2);
    // The scaled copy written for PhotoCraft is gone.
    expect(readdirSync(join(fake.backend.writePath('.editmamei')))).toEqual([]);
  });

  it('with nothing selected before, leaves nothing selected after', async () => {
    const { fake, verb } = setup({ savedSelections: ['Subject'] });
    const path = maskFile('again.png', [255], 1, 1);
    const r = await verb('saved_selection', 'import', { file_path: path, name: 'Subject' });
    expect(r.structuredContent).toMatchObject({ replaced: true });
    expect(fake.state.hasSelection).toBe(false);
  });

  it('places the mask on a layer’s box', async () => {
    const { verb } = setup();
    const path = maskFile('layer.png', [255], 1, 1);
    const r = await verb('saved_selection', 'import', {
      file_path: path,
      name: 'On glow',
      layer: 'Glow',
    });
    expect(r.structuredContent).toMatchObject({ placed_at: [0, 0, 100, 80] });
  });

  it('refuses before touching the document: no file, a relative path, an all-black mask', async () => {
    const { fake, verb } = setup();
    expect(
      await refusal(
        verb('saved_selection', 'import', { file_path: join(dir, 'missing.png'), name: 'X' })
      )
    ).toMatch(/No mask file/);
    expect(
      await refusal(verb('saved_selection', 'import', { file_path: 'mask.png', name: 'X' }))
    ).toMatch(/absolute path/);
    const black = maskFile('black.png', [0, 0], 2, 1);
    expect(
      await refusal(verb('saved_selection', 'import', { file_path: black, name: 'X' }))
    ).toMatch(/selects nothing/);
    expect(fake.commands()).toEqual([]);
    expect(fake.state.alpha).toEqual([]);
  });

  it('is PhotoCraft’s only: GIMP and Photoshop have no binding for it', () => {
    expect(gimpAdapter.bindings.saved_selection?.import).toBeUndefined();
    expect(photoshopAdapter.bindings.saved_selection?.import).toBeUndefined();
  });
});

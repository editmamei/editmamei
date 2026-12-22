/**
 * export_photo on PhotoCraft: transparency, bit depth and lossless WebP. What the open document
 * isn't is made on a duplicate, and the written file's own header is what the result reports.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { factsOf, fileFacts } from '@editmamei/editors/photocraft/file-facts.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { fakePhotoCraft, type FakeOptions } from '../fixtures/photocraft-fake.ts';

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'em-pc-export-'));
});
afterEach(() => {
  setPhotoCraft(undefined);
  rmSync(dir, { recursive: true, force: true });
});

function setup(opts: FakeOptions = {}) {
  const fake = fakePhotoCraft({ mode: 'headless', ...opts });
  (fake.backend.config as { writeRoot: string }).writeRoot = dir;
  setPhotoCraft(fake.backend);
  const save = (name: string, args: Record<string, unknown> = {}) =>
    photocraftAdapter.bindings.export_photo!.default!.run(
      { file_path: join(dir, name), ...args },
      ctx
    ) as Promise<{ structuredContent: Record<string, unknown> & { warnings: string[] } }>;
  const ids = () => fake.sent.map((c) => c.id);
  const writes = () => fake.log.filter((c) => /^doc_(export|save)$/.test(c.tool));
  return { fake, save, ids, writes };
}

/** What export does to a duplicate, in order. */
const COPY = /^(image\.duplicate|image\.mode\.|layer\.flattenImage|file\.close)/;

describe('export_photo transparency on PhotoCraft', () => {
  it('writes a document on a Background as it is', async () => {
    const { save, ids, writes } = setup();
    await save('a.png');
    expect(ids().filter((id) => COPY.test(id))).toEqual([]);
    expect(writes()).toHaveLength(1);
  });

  it('puts clear areas onto white from a flattened duplicate, and closes it', async () => {
    const { fake, save, ids } = setup({ background: false });
    await save('a.png');
    expect(ids().filter((id) => COPY.test(id))).toEqual([
      'image.duplicate',
      'layer.flattenImage',
      'file.close',
    ]);
    // The flatten and the write land on the duplicate, and the document is active again after.
    expect(fake.ranOn.find((c) => c.id === 'layer.flattenImage')!.document).not.toBe(0);
    expect(fake.state.active).toBe(0);
    expect(fake.state.documents.map((d) => d.index)).toContain(0);
  });

  it('counts a hidden Background as clear', async () => {
    const { fake, save, ids, writes } = setup();
    fake.state.layers.at(-1)!.visible = false;
    await save('a.png');
    expect(ids()).toContain('layer.flattenImage');
    // Known from the layers, so nothing is written first to find out.
    expect(writes()[0].args.path).toBe(join(dir, 'a.png'));
    expect(fake.ranOn.findIndex((c) => c.id === 'image.duplicate')).toBeGreaterThanOrEqual(0);
    expect(fake.log.findIndex((c) => c.args.id === 'image.duplicate')).toBeLessThan(
      fake.log.findIndex((c) => c.tool === 'doc_export')
    );
  });

  it('goes by the file: a Background with clear areas is written again on white', async () => {
    const { fake, save, ids, writes } = setup();
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    let flat = false;
    link.callTool = async (name, args, ms) => {
      if (args.id === 'layer.flattenImage') flat = true;
      // The fake writes a clear left half while the bottom layer is hidden.
      fake.state.layers.at(-1)!.visible = !(name === 'doc_export' && !flat);
      return answer(name, args, ms);
    };
    const r = await save('a.png');
    expect(writes()).toHaveLength(2);
    expect(ids()).toContain('layer.flattenImage');
    expect(r.structuredContent.transparent).toBe(false);
    expect(r.structuredContent.warnings).toEqual([]);
  });

  it('keeps clear areas when asked, for .png and .webp only', async () => {
    const { save, ids } = setup({ background: false });
    await save('a.png', { transparent: true });
    expect(ids().filter((id) => COPY.test(id))).toEqual([]);
    await expect(save('a.jpg', { transparent: true })).rejects.toMatchObject({ code: 'bad_input' });
    await expect(save('a.tif', { transparent: true })).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('writes a TIFF onto white itself', async () => {
    const { save, ids, writes } = setup({ background: false });
    await save('a.tif');
    expect(ids().filter((id) => COPY.test(id))).toEqual([]);
    expect(writes()[0].args.tiffTransparency).toBe(false);
  });
});

describe('export_photo bit_depth and lossless on PhotoCraft', () => {
  it('converts a duplicate, never the open document', async () => {
    const { fake, save, ids } = setup();
    await save('a.png', { bit_depth: 16 });
    expect(ids().filter((id) => COPY.test(id))).toEqual([
      'image.duplicate',
      'image.mode.bits16',
      'file.close',
    ]);
    expect(fake.ranOn.find((c) => c.id === 'image.mode.bits16')!.document).not.toBe(0);
  });

  it('needs no duplicate when the document has that depth already', async () => {
    const { save, ids } = setup();
    await save('a.png', { bit_depth: 8 });
    expect(ids().filter((id) => COPY.test(id))).toEqual([]);
  });

  it('keeps the layers of a .psd: the duplicate is not merged, and is what gets written', async () => {
    const { fake, save, writes } = setup({ layers: [{ name: 'Logo' }] });
    await save('a.psd', { bit_depth: 16 });
    expect(fake.sent.find((c) => c.id === 'image.duplicate')!.params.mergedOnly).toBe(false);
    expect(writes().map((c) => c.tool)).toEqual(['doc_export']);
    // Without a depth to change, the document itself is saved.
    await save('b.psd');
    expect(writes().map((c) => c.tool)).toEqual(['doc_export', 'doc_save']);
  });

  it('says so when the file has another depth than asked', async () => {
    const { save } = setup();
    // The fake always writes 8 bits.
    const r = await save('a.png', { bit_depth: 16 });
    expect(r.structuredContent.bit_depth).toBe(8);
    expect(r.structuredContent.warnings.join()).toMatch(/wrote 8 bits per channel, not 16/);
  });

  it('sends no quality for a lossless .webp, and says a given one was not used', async () => {
    const { save, writes } = setup();
    const r = await save('a.webp', { lossless: true, quality: 80 });
    expect(writes()[0].args).not.toHaveProperty('quality');
    expect(r.structuredContent.warnings.join()).toMatch(/quality was not used/);
    await save('b.webp', { lossless: false, quality: 80 });
    expect(writes()[1].args.quality).toBe(80);
  });

  it('refuses each on a format that has no such thing, before writing', async () => {
    const { save, writes } = setup();
    for (const [name, args] of [
      ['a.png', { lossless: true }],
      ['a.jpg', { bit_depth: 16 }],
      ['a.webp', { bit_depth: 8 }],
    ] as const) {
      await expect(save(name, args)).rejects.toMatchObject({ code: 'bad_input' });
    }
    expect(writes()).toEqual([]);
  });
});

describe('what a file says of itself', () => {
  const chunk = (id: string, body: number[]) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(body.length);
    return Buffer.concat([
      Buffer.from(id, 'latin1'),
      size,
      Buffer.from([...body, ...(body.length % 2 ? [0] : [])]),
    ]);
  };
  const webp = (...chunks: Buffer[]) =>
    Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'), ...chunks]);
  const vp8l = (alpha: boolean) => chunk('VP8L', [0x2f, 0, 0, 0, alpha ? 0x10 : 0, 0, 0, 0]);
  const vp8 = chunk('VP8 ', new Array(12).fill(0));
  const ext = (alpha: boolean) => chunk('VP8X', [alpha ? 0x10 : 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

  it('reads a WebP, simple or extended, past an odd-sized chunk', () => {
    expect(factsOf(webp(vp8l(true)))).toEqual({ lossless: true, alpha: true });
    expect(factsOf(webp(vp8l(false)))).toEqual({ lossless: true, alpha: false });
    expect(factsOf(webp(vp8))).toEqual({ lossless: false, alpha: false });
    expect(factsOf(webp(ext(true), chunk('ICCP', [1, 2, 3]), vp8))).toEqual({
      lossless: false,
      alpha: true,
    });
    expect(factsOf(webp(ext(false), vp8l(false)))).toEqual({ lossless: true, alpha: false });
  });

  it('claims nothing for other files, a header cut short, or no file', () => {
    expect(factsOf(Buffer.from('not a picture at all, just text'))).toEqual({});
    expect(factsOf(Buffer.alloc(0))).toEqual({});
    expect(factsOf(webp())).toEqual({});
    expect(factsOf(webp(vp8l(true)).subarray(0, 18))).toEqual({});
    expect(fileFacts(join(dir, 'missing.png'))).toEqual({});
  });
});

describe('canvas_size offset on PhotoCraft', () => {
  const size = (args: Record<string, unknown>) =>
    photocraftAdapter.bindings.canvas_size!.default!.run(args, ctx);

  it('adds the space above and left first, then the rest', async () => {
    const { fake } = setup();
    // The fake document is 100 x 80.
    await size({ width: 300, height: 200, offset: [40, 30], fill: '#ff0000' });
    const sent = fake.sent.filter((c) => c.id === 'image.canvasSize').map((c) => c.params);
    expect(sent).toEqual([
      { width: 140, height: 110, anchor: 'bottomRight', extensionColor: '#ff0000' },
      { width: 300, height: 200, anchor: 'topLeft', extensionColor: '#ff0000' },
    ]);
  });

  it('takes an offset touching each edge, and refuses one a pixel past it or with an anchor', async () => {
    const { fake } = setup();
    const refused = [
      { width: 200, height: 100, offset: [-1, 0] },
      { width: 200, height: 100, offset: [0, -1] },
      { width: 200, height: 100, offset: [101, 0] },
      { width: 200, height: 100, offset: [0, 21] },
      { width: 200, height: 100, offset: [0, 0], anchor: 'center' },
    ];
    for (const a of refused) await expect(size(a)).rejects.toMatchObject({ code: 'bad_input' });
    expect(fake.sent.some((c) => c.id === 'image.canvasSize')).toBe(false);
    await size({ width: 200, height: 100, offset: [100, 20] });
    await size({ width: 200, height: 100, offset: [0, 0] });
  });
});

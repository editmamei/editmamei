/**
 * export_photo on PhotoCraft: transparency, bit depth and lossless WebP. What the open document
 * isn't is made on a duplicate, and the written file's own header is what the result reports.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { factsFrom, fileFacts } from '@editmamei/editors/photocraft/file-facts.ts';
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
  /** Step in on PhotoCraft's answers: `on` may throw, or change the file just written. */
  const intercept = async (
    on: (name: string, args: Record<string, unknown>, answered: boolean) => void
  ) => {
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      on(name, args, false);
      const r = await answer(name, args, ms);
      on(name, args, true);
      return r;
    };
  };
  const writes = () => fake.log.filter((c) => /^doc_(export|save)$/.test(c.tool));
  return { fake, save, ids, intercept, writes };
}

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
const factsOf = (b: Buffer) => factsFrom((at, n) => b.subarray(at, at + n));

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
    expect(writes()).toHaveLength(1);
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

  it('puts a TIFF onto white the same way, and sends PhotoCraft only its path', async () => {
    const { save, ids, writes } = setup({ background: false });
    await save('a.tif');
    expect(ids().filter((id) => COPY.test(id))).toEqual([
      'image.duplicate',
      'layer.flattenImage',
      'file.close',
    ]);
    expect(Object.keys(writes()[0].args)).toEqual(['path']);
  });

  it('leaves a JPEG to PhotoCraft, which puts it onto white itself', async () => {
    const { save, ids } = setup({ background: false });
    await save('a.jpg');
    expect(ids().filter((id) => COPY.test(id))).toEqual([]);
  });

  it('says when the file is still clear, or could not be checked', async () => {
    const a = setup({ background: false });
    // A gray PNG with a tRNS chunk before its picture.
    await a.intercept((name, args, answered) => {
      if (name === 'doc_export' && answered) writeFileSync(String(args.path), png(0, 8, true));
    });
    const r = await a.save('a.png');
    expect(r.structuredContent.transparent).toBe(true);
    expect(r.structuredContent.warnings.join()).toMatch(/still has transparent areas/);

    const b = setup();
    await b.intercept((name, args, answered) => {
      if (name === 'doc_export' && answered) writeFileSync(String(args.path), 'not a picture');
    });
    const u = await b.save('b.png');
    expect(u.structuredContent).not.toHaveProperty('transparent');
    expect(u.structuredContent.warnings.join()).toMatch(/could not be checked/);
  });
});

/** The start of a PNG: header, an optional tRNS, then the picture's chunk. */
function png(color: number, depth: number, trns = false): Buffer {
  const part = (id: string, n: number) => {
    const b = Buffer.alloc(12 + n);
    b.writeUInt32BE(n);
    b.write(id, 4, 'latin1');
    return b;
  };
  const head = part('IHDR', 13);
  head[16] = depth;
  head[17] = color;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    head,
    part('iCCP', 7),
    ...(trns ? [part('tRNS', 2)] : []),
    part('IDAT', 4),
  ]);
}

describe('an export that fails part way on PhotoCraft', () => {
  const old = 'the file that was there';
  const timeout = () => Object.assign(new Error('Request timed out'), { code: 'REQUEST_TIMEOUT' });

  for (const [what, fails] of [
    ['the duplicate', (_n: string, a: Record<string, unknown>) => a.id === 'image.duplicate'],
    ['the flatten', (_n: string, a: Record<string, unknown>) => a.id === 'layer.flattenImage'],
    ['the bit depth', (_n: string, a: Record<string, unknown>) => a.id === 'image.mode.bits16'],
    ['the write', (n: string) => n === 'doc_export'],
  ] as const) {
    for (const late of [false, true]) {
      it(`${what} ${late ? 'goes unanswered' : 'fails'}: the old file and the document stay`, async () => {
        const { fake, save, intercept } = setup({ background: false });
        writeFileSync(join(dir, 'a.png'), old);
        // Late: PhotoCraft did it, but the answer never came.
        await intercept((name, args, answered) => {
          if (answered === late && fails(name, args)) throw late ? timeout() : new Error('boom');
        });
        await expect(save('a.png', { overwrite: true, bit_depth: 16 })).rejects.toThrow(
          late ? /did not answer/ : /boom/
        );
        expect(readFileSync(join(dir, 'a.png'), 'utf8')).toBe(old);
        expect(
          existsSync(join(dir, '.editmamei')) ? readdirSync(join(dir, '.editmamei')) : []
        ).toEqual([]);
        for (const c of fake.ranOn) {
          if (/^(layer\.flattenImage|image\.mode\.)/.test(c.id)) expect(c.document).not.toBe(0);
        }
        // An unanswered duplicate can't be named, so it can't be closed; any other one is.
        if (!(late && what === 'the duplicate')) {
          expect(fake.state.active).toBe(0);
          expect(fake.state.documents.some((d) => d.name === 'Untitled')).toBe(false);
        }
      });
    }
  }

  it('replaces the old file once the new one is done, and leaves nothing else', async () => {
    const { save } = setup({ background: false });
    writeFileSync(join(dir, 'a.png'), old);
    await expect(save('a.png')).rejects.toMatchObject({ code: 'bad_input' });
    expect(readFileSync(join(dir, 'a.png'), 'utf8')).toBe(old);
    await save('a.png', { overwrite: true });
    expect(factsOf(readFileSync(join(dir, 'a.png')))).toMatchObject({ depth: 8 });
    expect(readdirSync(join(dir, '.editmamei'))).toEqual([]);
  });

  it('refuses a file that appeared, or a folder that became a link out, while it worked', async () => {
    const a = setup();
    await a.intercept((name, _args, answered) => {
      if (name === 'doc_export' && answered) writeFileSync(join(dir, 'a.png'), old);
    });
    await expect(a.save('a.png')).rejects.toThrow(/exists/);
    expect(readFileSync(join(dir, 'a.png'), 'utf8')).toBe(old);

    const b = setup();
    const outside = mkdtempSync(join(tmpdir(), 'em-pc-outside-'));
    try {
      await b.intercept((name, _args, answered) => {
        if (name !== 'doc_export' || !answered) return;
        rmSync(join(dir, 'sub'), { recursive: true });
        symlinkSync(outside, join(dir, 'sub'), 'junction');
      });
      await expect(b.save('sub/b.png')).rejects.toThrow(/inside the PhotoCraft output folder/);
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
    expect(readdirSync(join(dir, '.editmamei'))).toEqual([]);
  });

  it('says why when the file cannot be put in place, by the name it was asked for', async () => {
    const a = setup();
    mkdirSync(join(dir, 'a.png'));
    writeFileSync(join(dir, 'a.png', 'kept'), old);
    await expect(a.save('a.png', { overwrite: true })).rejects.toThrow(/Could not write .*a\.png/);
    expect(existsSync(join(dir, 'a.png', 'kept'))).toBe(true);
    expect(readdirSync(join(dir, '.editmamei'))).toEqual([]);

    const b = setup();
    await b.intercept((name, args, answered) => {
      if (name === 'doc_export' && answered) rmSync(String(args.path));
    });
    await expect(b.save('b.png')).rejects.toThrow(/wrote no file for .*b\.png/);

    const c = setup();
    await c.intercept((name, args) => {
      if (name === 'doc_export') throw new Error(`refused ${String(args.path)}`);
    });
    const e = (await c.save('c.png').catch((x: unknown) => x)) as Error;
    expect(e.message).toMatch(/c\.png/);
    expect(e.message).not.toMatch(/export-[0-9a-f]{8}-/);
  });

  it('refuses before anything runs when this PhotoCraft lacks a step', async () => {
    const { save, ids } = setup({ background: false, missing: ['layer.flattenImage'] });
    await expect(save('a.png')).rejects.toThrow(/has no layer\.flattenImage/);
    expect(ids()).not.toContain('image.duplicate');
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

  it('makes an indexed document RGB first: a palette takes neither white nor 16 bits', async () => {
    const { fake, save, ids } = setup({ background: false });
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      const r = await answer(name, args, ms);
      if (name === 'doc_inspect') (r.data as { mode: string }).mode = 'Indexed';
      return r;
    };
    await save('a.png', { bit_depth: 16 });
    expect(ids().filter((id) => COPY.test(id))).toEqual([
      'image.duplicate',
      'image.mode.rgb',
      'image.mode.bits16',
      'layer.flattenImage',
      'file.close',
    ]);
  });

  it('says so when PhotoCraft merges the layers of a .psd to change its depth', async () => {
    const { fake, save, intercept } = setup({ layers: [{ name: 'Logo' }] });
    await intercept((_name, args, answered) => {
      if (args.id === 'image.mode.bits16' && answered) fake.state.layers.shift();
    });
    const r = await save('a.psd', { bit_depth: 16 });
    expect(r.structuredContent.warnings.join()).toMatch(/merged layers to write the file/);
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
    const { save, intercept, writes } = setup();
    await intercept((name, args, answered) => {
      if (name === 'doc_export' && answered) writeFileSync(String(args.path), webp(vp8l(false)));
    });
    const r = await save('a.webp', { lossless: true, quality: 80 });
    expect(writes()[0].args).not.toHaveProperty('quality');
    expect(r.structuredContent).toMatchObject({
      lossless: true,
      warnings: ['quality was not used: the file is lossless.'],
    });
    await save('b.webp', { lossless: false, quality: 80 });
    expect(writes()[1].args.quality).toBe(80);
  });

  it('says only that the file has loss when the window writes it that way', async () => {
    const { save, intercept } = setup({ mode: 'bridge' });
    await intercept((name, args, answered) => {
      if (name === 'doc_export' && answered) writeFileSync(String(args.path), webp(vp8));
    });
    const r = await save('a.webp', { lossless: true, quality: 80 });
    expect(r.structuredContent.lossless).toBe(false);
    expect(r.structuredContent.warnings).toHaveLength(1);
    expect(r.structuredContent.warnings[0]).toMatch(/did not write this \.webp without loss/);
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

  it('reads a PNG, a tRNS chunk and a palette included', () => {
    expect(factsOf(png(2, 8))).toEqual({ depth: 8, alpha: false });
    expect(factsOf(png(6, 16))).toEqual({ depth: 16, alpha: true });
    expect(factsOf(png(4, 8))).toEqual({ depth: 8, alpha: true });
    expect(factsOf(png(3, 2, true))).toEqual({ depth: 8, alpha: true });
    expect(factsOf(png(2, 8).subarray(0, 40))).toEqual({ depth: 8 });
  });

  it('reads a PSD and a TIFF of either byte order', () => {
    const psd = Buffer.alloc(26);
    psd.write('8BPS', 'latin1');
    psd.writeUInt16BE(16, 22);
    expect(factsOf(psd)).toEqual({ depth: 16 });
    /** Tags as [id, values], each a list of 16-bit numbers. */
    const tiff = (le: boolean, tags: Array<[number, number[]]>) => {
      const b = Buffer.alloc(200);
      const u16 = (v: number, at: number) => (le ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at));
      const u32 = (v: number, at: number) => (le ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at));
      b.write(le ? 'II' : 'MM', 'latin1');
      u16(42, 2);
      u32(30, 4);
      u16(tags.length, 30);
      let far = 120;
      tags.forEach(([id, values], i) => {
        const at = 32 + i * 12;
        u16(id, at);
        u16(3, at + 2);
        u32(values.length, at + 4);
        const to = values.length <= 2 ? at + 8 : far;
        if (values.length > 2) {
          u32(far, at + 8);
          far += values.length * 2;
        }
        values.forEach((v, k) => u16(v, to + k * 2));
      });
      return b;
    };
    const rgb = (n: number, bits = 8): Array<[number, number[]]> => [
      [258, new Array(n).fill(bits)],
      [262, [2]],
      [277, [n]],
    ];
    for (const le of [true, false]) {
      const of = (tags: Array<[number, number[]]>) => factsOf(tiff(le, tags));
      expect(of(rgb(3, 16))).toEqual({ depth: 16, alpha: false });
      expect(of([...rgb(4), [338, [2]]])).toEqual({ depth: 8, alpha: true });
      // A saved selection is an extra channel, not alpha; alpha can come after one.
      expect(of([...rgb(4), [338, [0]]])).toEqual({ depth: 8, alpha: false });
      expect(of([...rgb(5), [338, [0, 1]]])).toEqual({ depth: 8, alpha: true });
      // A fourth channel that nothing explains.
      expect(of(rgb(4))).toEqual({ depth: 8 });
      expect(factsOf(tiff(le, rgb(3)).subarray(0, 50))).toEqual({});
    }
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

  it('fills or clears the space with the steps around it', async () => {
    const layered = setup({ background: false });
    const r = (await size({ width: 300, height: 200, offset: [40, 30], fill: '#ff0000' })) as {
      structuredContent: Record<string, unknown>;
    };
    expect(r.structuredContent.fill_layer).toBeDefined();
    const ids = layered.fake.sent.map((c) => c.id);
    expect(ids.lastIndexOf('image.canvasSize')).toBeLessThan(ids.indexOf('layer.new.layer'));
    expect(ids.filter((id) => id === 'image.canvasSize')).toHaveLength(2);

    const plain = setup();
    const clear = (await size({
      width: 300,
      height: 200,
      offset: [40, 30],
      fill: 'transparent',
    })) as { structuredContent: Record<string, unknown> };
    expect(clear.structuredContent.background_unlocked).toBe(true);
    const sent = plain.fake.sent.filter((c) => c.id === 'image.canvasSize').map((c) => c.params);
    expect(sent).toEqual([
      { width: 140, height: 110, anchor: 'bottomRight' },
      { width: 300, height: 200, anchor: 'topLeft' },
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

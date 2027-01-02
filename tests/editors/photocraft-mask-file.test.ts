/**
 * PhotoCraft masks: the round gradient on a layer mask, and saved_selection op=import, which turns
 * a grayscale mask file into a saved selection. The scaling and placing are pure and checked here
 * pixel by pixel; the PhotoCraft calls are checked against a fake PhotoCraft.
 */
import { mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { decodePng, encodeGrayPng } from '@editmamei/editors/photocraft/image.ts';
import {
  MAX_MASK_SIDE_PX,
  maskGray,
  maskPngSize,
  placeMask,
  readMaskFile,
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

  it('refuses the kinds of PNG it does not read, saying how to save one it does', () => {
    // Bit depth, color type and interlacing sit at bytes 24, 25 and 28 of the file.
    for (const [at, value] of [
      [24, 3],
      [25, 1],
      [28, 1],
    ]) {
      const png = encodeGrayPng(new Uint8Array(1), 1, 1);
      png[at] = value;
      expect(() => maskPngSize(png), `byte ${at} = ${value}`).toThrow(/8-bit grayscale PNG/);
    }
  });

  it('refuses a crafted PNG before it can take memory: a second header, a bomb, cut-short data', () => {
    const chunk = (type: string, data: Buffer): Buffer => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
    };
    const ihdr = (w: number, h: number) => {
      const d = Buffer.alloc(13);
      d.writeUInt32BE(w, 0);
      d.writeUInt32BE(h, 4);
      d[8] = 8;
      return chunk('IHDR', d);
    };
    const sig = encodeGrayPng(new Uint8Array(1), 1, 1).subarray(0, 8);
    const png = (...chunks: Buffer[]) => {
      const path = join(dir, `crafted-${Math.random().toString(36).slice(2)}.png`);
      writeFileSync(path, Buffer.concat([sig, ...chunks, chunk('IEND', Buffer.alloc(0))]));
      return path;
    };
    const one = deflateSync(Buffer.from([0, 255]));
    // A 1x1 header, then one claiming 30000x30000.
    expect(() => readMaskFile(png(ihdr(1, 1), ihdr(30_000, 30_000), chunk('IDAT', one)))).toThrow(
      /header/
    );
    // A small file of zeros that inflates far past its 1000x1000 size.
    const bomb = deflateSync(Buffer.alloc(20_000_000));
    expect(() => readMaskFile(png(ihdr(1000, 1000), chunk('IDAT', bomb)))).toThrow(/size/);
    // Data for fewer rows than the header says.
    expect(() => readMaskFile(png(ihdr(100, 100), chunk('IDAT', one)))).toThrow(/cut short/);
    // Pixel data in a great many one-byte pieces, each of which takes memory of its own.
    const pieces = Buffer.alloc(13 * 500_001, chunk('IDAT', Buffer.from([0])));
    expect(() => readMaskFile(png(ihdr(1000, 1000), pieces))).toThrow(/too many pieces/);
    // 16-bit RGBA within the pixel cap is still too much pixel data.
    const deep = Buffer.alloc(13);
    deep.writeUInt32BE(7000, 0);
    deep.writeUInt32BE(7000, 4);
    deep[8] = 16;
    deep[9] = 6;
    expect(() => readMaskFile(png(chunk('IHDR', deep), chunk('IDAT', one)))).toThrow(
      /MB of pixel data/
    );
  });

  /** A PNG of this color type and bit depth; each row is its filter byte and its packed pixels. */
  function smallPng(
    type: number,
    depth: number,
    width: number,
    rows: number[][],
    extra: [string, number[]][] = []
  ): Buffer {
    const chunk = (kind: string, data: Buffer): Buffer => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      // Neither the engine's reader nor its size check reads chunk checksums.
      return Buffer.concat([len, Buffer.from(kind, 'latin1'), data, Buffer.alloc(4)]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(rows.length, 4);
    ihdr[8] = depth;
    ihdr[9] = type;
    return Buffer.concat([
      encodeGrayPng(new Uint8Array(1), 1, 1).subarray(0, 8),
      chunk('IHDR', ihdr),
      ...extra.map(([kind, data]) => chunk(kind, Buffer.from(data))),
      chunk('IDAT', deflateSync(Buffer.from(rows.flat()))),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }
  const grays = (buf: Buffer) => {
    const { data } = decodePng(buf);
    return [...data].filter((_, i) => i % 4 === 0);
  };

  it('reads gray at 1, 2 and 4 bits, in rows that end part way through a byte', () => {
    // 10 pixels take 2 bytes a row at 1 bit; the last 6 bits of the row are padding.
    expect(
      grays(
        smallPng(0, 1, 10, [
          [0, 0b10100000, 0b01111111],
          [0, 0b00000001, 0b10000000],
        ])
      )
    ).toEqual([255, 0, 255, 0, 0, 0, 0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 255, 255, 0]);
    expect(grays(smallPng(0, 2, 5, [[0, 0b00011011, 0b10000000]]))).toEqual([0, 85, 170, 255, 170]);
    expect(grays(smallPng(0, 4, 3, [[0, 0x0f, 0x80]]))).toEqual([0, 255, 136]);
  });

  it('undoes the row filters on the packed bytes, not on the pixels', () => {
    // Sub (1) adds the byte before, up (2) the byte above: every row here is 0xa5 0x5a.
    const rows = [
      [0, 0xa5, 0x5a],
      [1, 0xa5, (0x5a - 0xa5) & 255],
      [2, 0, 0],
      [4, 0, 0],
    ];
    const bits = [...'1010010101011010'].map((b) => Number(b) * 255);
    expect(grays(smallPng(0, 1, 16, rows))).toEqual([...bits, ...bits, ...bits, ...bits]);
  });

  it('reads a color palette at 1, 2, 4 and 8 bits, with its transparency', () => {
    const colors = [255, 0, 0, 0, 255, 0, 0, 0, 255];
    const plte: [string, number[]] = ['PLTE', colors];
    for (const [depth, row] of [
      [2, [0b00011000]],
      [4, [0x01, 0x20]],
      [8, [0, 1, 2]],
    ] as [number, number[]][]) {
      const img = decodePng(smallPng(3, depth, 3, [[0, ...row]], [plte, ['tRNS', [255, 128]]]));
      expect([...img.data], `${depth}-bit`).toEqual([
        ...[255, 0, 0, 255],
        ...[0, 255, 0, 128],
        ...[0, 0, 255, 255],
      ]);
    }
    const two = decodePng(smallPng(3, 1, 2, [[0, 0b01000000]], [['PLTE', colors.slice(0, 6)]]));
    expect([...two.data]).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
  });

  it('refuses a palette color that is not there, no palette, and data cut short', () => {
    const red: [string, number[]] = ['PLTE', [255, 0, 0]];
    expect(() => decodePng(smallPng(3, 8, 2, [[0, 0, 1]], [red]))).toThrow(/outside its palette/);
    expect(() => decodePng(smallPng(3, 8, 1, [[0, 0]]))).toThrow(/outside its palette/);
    expect(() => decodePng(smallPng(0, 1, 10, [[0, 255]]))).toThrow(/cut short/);
    expect(() => decodePng(smallPng(0, 1, 8, [[0, 255, 255]]))).toThrow(/its size/);
    // Pairs of color type and depth that no PNG has.
    for (const [type, depth] of [
      [3, 16],
      [2, 4],
      [0, 3],
      [5, 8],
    ]) {
      const png = smallPng(type!, depth!, 1, [[0, 0, 0, 0, 0, 0, 0]], [red]);
      expect(() => decodePng(png), `type ${type}, ${depth}-bit`).toThrow(/Unsupported PNG/);
      expect(() => maskPngSize(png)).toThrow(/not read here/);
    }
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
    expect((r.structuredContent as { fraction: number }).fraction).toBeCloseTo(0.5, 2);
    // The scaled copy written for PhotoCraft is gone.
    expect(readdirSync(join(fake.backend.writePath('.editmamei')))).toEqual([]);
  });

  it('takes a 1-bit black-and-white mask and a palette one', async () => {
    const white = encodeGrayPng(Uint8Array.from([255]), 1, 1);
    const idat = white.indexOf('IDAT', 0, 'latin1') - 4;
    // One row of 8 pixels, the left half set: white in the first file, palette color 1 in the second.
    const row = deflateSync(Buffer.from([0, 0b11110000]));
    const size = Buffer.alloc(4);
    size.writeUInt32BE(row.length);
    const head = Buffer.from(white.subarray(0, idat));
    head.writeUInt32BE(8, 16);
    head[24] = 1;
    const tail = [size, Buffer.from('IDAT'), row, Buffer.alloc(4), white.subarray(-12)];
    const indexed = Buffer.from(head);
    indexed[25] = 3;
    const plte = Buffer.from([
      0,
      0,
      0,
      6,
      ...Buffer.from('PLTE'),
      0,
      0,
      0,
      255,
      255,
      255,
      0,
      0,
      0,
      0,
    ]);
    for (const [name, png] of [
      ['one-bit.png', Buffer.concat([head, ...tail])],
      ['indexed.png', Buffer.concat([indexed, plte, ...tail])],
    ] as const) {
      const { fake, verb } = setup();
      writeFileSync(join(dir, name), png);
      const r = await verb('saved_selection', 'import', {
        file_path: join(dir, name),
        name: 'Half',
      });
      expect(fake.state.alpha, name).toEqual(['Half']);
      expect((r.structuredContent as { fraction: number }).fraction).toBeCloseTo(0.5, 2);
    }
  });

  it('with nothing selected before, leaves nothing selected after', async () => {
    const { fake, verb } = setup({ savedSelections: ['Subject'] });
    const path = maskFile('again.png', [255], 1, 1);
    const r = await verb('saved_selection', 'import', { file_path: path, name: 'Subject' });
    expect(r.structuredContent).toMatchObject({ replaced: true });
    expect(fake.state.hasSelection).toBe(false);
  });

  it('places the mask on a layer’s box, not the whole document', async () => {
    const { verb } = setup({ layers: [{ name: 'Glow', bounds: [20, 10, 40, 30] }] });
    const path = maskFile('layer.png', [255], 1, 1);
    const r = await verb('saved_selection', 'import', {
      file_path: path,
      name: 'On glow',
      layer: 'Glow',
    });
    expect(r.structuredContent).toMatchObject({ placed_at: [20, 10, 40, 30] });
    // 40 x 30 of the 100 x 80 document.
    expect((r.structuredContent as { fraction: number }).fraction).toBeCloseTo(0.15, 3);
  });

  it('on a failed step, removes its kept channel and temp file and puts the selection back', async () => {
    for (const missing of ['channel.new', 'select.saveSelection']) {
      const { fake, verb } = setup({ hasSelection: true, missing: [missing] });
      const path = maskFile(`fail-${missing}.png`, [255], 1, 1);
      expect(
        await refusal(verb('saved_selection', 'import', { file_path: path, name: 'Subject' }))
      ).not.toBe('not refused');
      expect(fake.state.alpha.filter((n) => n.startsWith('editmamei-'))).toEqual([]);
      expect(fake.state.alpha).not.toContain('Subject');
      expect(fake.state.hasSelection).toBe(true);
      expect(readdirSync(fake.backend.writePath('.editmamei'))).toEqual([]);
    }
    // With nothing selected before, a failed save leaves nothing selected.
    const { fake, verb } = setup({ missing: ['select.saveSelection'] });
    const path = maskFile('fail-none.png', [255], 1, 1);
    await refusal(verb('saved_selection', 'import', { file_path: path, name: 'Subject' }));
    expect(fake.state.hasSelection).toBe(false);
    expect(readdirSync(fake.backend.writePath('.editmamei'))).toEqual([]);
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
    expect(await refusal(verb('saved_selection', 'import', { file_path: dir, name: 'X' }))).toMatch(
      /not a file|can be read/
    );
    expect(fake.commands()).toEqual([]);
    expect(fake.state.alpha).toEqual([]);
  });

  describe('the folders PhotoCraft may read', () => {
    const mine = join(dir, 'mine');
    const theirs = join(dir, 'theirs');
    mkdirSync(mine);
    mkdirSync(theirs);
    const white = encodeGrayPng(Uint8Array.from([255]), 1, 1);
    writeFileSync(join(mine, 'mask.png'), white);
    writeFileSync(join(theirs, 'mask.png'), white);
    // A folder link (a junction on Windows, which needs no rights) inside mine that leads out.
    symlinkSync(theirs, join(mine, 'link'), 'junction');
    const run = (path: string) => {
      const s = setup({ readRoots: [mine] });
      return {
        ...s,
        done: s.verb('saved_selection', 'import', { file_path: path, name: 'Subject' }),
      };
    };

    it('takes a mask from a read folder and from the write folder', async () => {
      await expect(run(join(mine, 'mask.png')).done).resolves.toBeDefined();
      const { fake, verb } = setup({ readRoots: [mine] });
      const own = fake.backend.writePath('mask.png');
      writeFileSync(own, white);
      await expect(
        verb('saved_selection', 'import', { file_path: own, name: 'Subject' })
      ).resolves.toBeDefined();
    });

    it('refuses one outside them, by name or through a link, with the document untouched', async () => {
      for (const path of [
        join(theirs, 'mask.png'),
        `${mine}/../theirs/mask.png`,
        join(mine, 'link', 'mask.png'),
      ]) {
        const { fake, done } = run(path);
        expect(await refusal(done), path).toMatch(/outside the folders PhotoCraft may read/);
        expect(fake.commands()).toEqual([]);
        expect(fake.state.alpha).toEqual([]);
      }
    });

    it('opens the file it checked when a link comes before a ".."', async () => {
      // By its text this is mine/beside.png, which isn't there. Through the link it is dir/beside.png.
      writeFileSync(join(dir, 'beside.png'), white);
      expect(await refusal(run(`${mine}/link/../beside.png`).done)).toMatch(/No mask file/);
    });

    it('says the same whether or not there is a file there', async () => {
      writeFileSync(join(theirs, 'text.png'), 'not a png');
      const said = new Set<string>();
      for (const name of ['mask.png', 'text.png', 'missing.png', '']) {
        const text = await refusal(run(join(theirs, name)).done);
        // The write folder it names is new for each fake PhotoCraft.
        said.add(text.replace(/\(.*\)/, '()'));
      }
      expect([...said]).toEqual([
        expect.stringMatching(
          /^file_path is outside the folders PhotoCraft may read \(\)\. Nothing was changed\. Move the file/
        ),
      ]);
    });
  });

  it('is PhotoCraft’s only: GIMP and Photoshop have no binding for it', () => {
    expect(gimpAdapter.bindings.saved_selection?.import).toBeUndefined();
    expect(photoshopAdapter.bindings.saved_selection?.import).toBeUndefined();
  });
});

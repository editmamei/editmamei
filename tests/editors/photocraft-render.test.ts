/**
 * Pictures of a PhotoCraft document: made small by PhotoCraft where it can, from a duplicate when
 * only part of the document should show, with the document left as it was.
 */
import { deflateSync } from 'node:zlib';
import { decode } from 'jpeg-js';
import { afterEach, describe, expect, it } from 'vitest';
import { PhotoCraftError } from '@editmamei/backends/photocraft/backend.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { decodePng, encodeGrayPng } from '@editmamei/editors/photocraft/image.ts';
import { resizeMask } from '@editmamei/editors/photocraft/look.ts';
import { onWhite, renderPicture } from '@editmamei/editors/photocraft/render.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { fakePhotoCraft, type FakeOptions } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup(opts: FakeOptions = {}) {
  const fake = fakePhotoCraft({ mode: 'headless', ...opts });
  setPhotoCraft(fake.backend);
  const calls = (tool: string) => fake.log.filter((c) => c.tool === tool);
  const kept = () =>
    structuredClone({
      layers: fake.state.layers,
      active: fake.state.active,
      documents: fake.state.documents,
    });
  return { fake, pc: fake.backend, calls, kept };
}

// The fake's picture is 100 x 80, gray 2.5 x its column.
const grayAt = (img: { width: number; data: Uint8Array }, x: number, y = 0) =>
  img.data[(y * img.width + x) * 4];

/** A PNG (gray, or RGB and RGBA by its bytes per pixel) whose rows use the filters none, sub, up, average and Paeth in turn. */
function filteredPng(gray: Uint8Array, w: number, h: number, bpp = 1): Buffer {
  const raw = Buffer.alloc(h * (w + 1));
  // w counts bytes: a filter looks back one whole pixel, bpp bytes.
  const at = (x: number, y: number) => (x < 0 || y < 0 ? 0 : gray[y * w + x]!);
  for (let y = 0; y < h; y++) {
    const filter = y % 5;
    raw[y * (w + 1)] = filter;
    for (let x = 0; x < w; x++) {
      const [a, b, c] = [at(x - bpp, y), at(x, y - 1), at(x - bpp, y - 1)];
      const p = a + b - c;
      const [pa, pb, pd] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const paeth = pa <= pb && pa <= pd ? a : pb <= pd ? b : c;
      const guess = [0, a, b, (a + b) >> 1, paeth][filter]!;
      raw[y * (w + 1) + 1 + x] = (at(x, y) - guess) & 255;
    }
  }
  const whole = encodeGrayPng(gray, w, h);
  const idat = whole.indexOf('IDAT', 0, 'latin1');
  const body = deflateSync(raw);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  // decodePng does not read chunk checksums.
  const head = Buffer.from(whole.subarray(0, idat - 4));
  head.writeUInt32BE(w / bpp, 16);
  head[24] = bpp > 4 ? 16 : 8;
  head[25] = { 1: 0, 3: 2, 4: 6, 6: 2, 8: 6 }[bpp]!;
  return Buffer.concat([
    head,
    size,
    Buffer.from('IDAT', 'latin1'),
    body,
    Buffer.alloc(4),
    whole.subarray(whole.length - 12),
  ]);
}

describe('renderPicture', () => {
  it('asks PhotoCraft for a small picture, and never exports the document at full size', async () => {
    const { pc, calls } = setup();
    const p = await renderPicture(pc, 0, { maxSide: 50 });
    expect([p.image.width, p.image.height]).toEqual([50, 40]);
    expect(p).toMatchObject({
      area: { x: 0, y: 0, width: 100, height: 80 },
      document: { width: 100, height: 80 },
    });
    expect(calls('render_preview').map((c) => c.args.max_side)).toEqual([50]);
    expect(calls('doc_export')).toEqual([]);
    expect(calls('command_run')).toEqual([]);
  });

  it('caps what it asks for at the most PhotoCraft gives', async () => {
    const { pc, calls } = setup();
    await renderPicture(pc, 0);
    await renderPicture(pc, 0, { maxSide: 9000 });
    expect(calls('render_preview').map((c) => c.args.max_side)).toEqual([2048, 2048]);
  });

  it('takes the pixels when a picture with much detail passes the limit of the preview', async () => {
    const { pc, calls } = setup();
    const small = await renderPicture(pc, 0, { maxSide: 50 });
    const link = await pc.connect();
    const answer = link.callTool.bind(link);
    let why = 'automation PNG exceeds 5242880 bytes';
    link.callTool = async (name, args, ms) => {
      if (name === 'render_preview')
        throw new PhotoCraftError(`PhotoCraft refused render_preview: ${why}`, 'command_failed');
      return answer(name, args, ms);
    };
    expect(await renderPicture(pc, 0, { maxSide: 50 })).toEqual(small);
    expect(calls('doc_export')).toHaveLength(1);
    why = 'no document';
    await expect(renderPicture(pc, 0, { maxSide: 50 })).rejects.toThrow(/no document/);
  });

  it('takes the pixels of a photo with more of them than the preview takes', async () => {
    const small = await renderPicture(setup().pc, 0, { maxSide: 50 });
    const { pc, calls } = setup({ previewPixels: 7999, hasSelection: true });
    expect(await renderPicture(pc, 0, { maxSide: 50 })).toEqual(small);
    expect(calls('doc_export')).toHaveLength(1);
    for (const verb of ['preview', 'selection_preview']) {
      const r = await photocraftAdapter.bindings[verb]!.default!.run({}, ctx);
      expect(
        r.content?.some((c) => c.type === 'image'),
        verb
      ).toBe(true);
    }
    // A part of it that is small enough still comes from the preview.
    const before = calls('doc_export').length;
    await renderPicture(pc, 0, { region: { x: 0, y: 0, width: 50, height: 50 } });
    expect(calls('doc_export')).toHaveLength(before);
  });

  it('exports in the window, where the preview is a screenshot', async () => {
    const { pc, calls } = setup({ mode: 'bridge' });
    const p = await renderPicture(pc, 0, { maxSide: 50 });
    expect(p.image.width).toBe(50);
    expect(calls('render_preview')).toEqual([]);
    expect(calls('doc_export')).toHaveLength(1);
  });

  it('crops a duplicate to a region, clipped to the canvas, and leaves the document alone', async () => {
    const { pc, kept, fake } = setup();
    const before = kept();
    const p = await renderPicture(pc, 0, { region: { x: 60, y: 70, width: 80, height: 40 } });
    expect(p.area).toEqual({ x: 60, y: 70, width: 40, height: 10 });
    expect([p.image.width, p.image.height]).toEqual([40, 10]);
    expect(grayAt(p.image, 0)).toBe(150);
    expect(kept()).toEqual(before);
    expect(fake.ranOn.find((c) => c.id === 'image.crop')!.document).not.toBe(0);
  });

  it('refuses a region off the canvas, and a layer with nothing to show there', async () => {
    const { pc, fake } = setup({
      layers: [
        { name: 'Off', bounds: [200, 0, 10, 10] },
        { name: 'Empty', bounds: [0, 0, 0, 0] },
        { name: 'Curves', adjustment: 'curves' },
        { name: 'Logo', bounds: [10, 10, 20, 20] },
      ],
    });
    const id = (name: string) => fake.state.layers.find((l) => l.name === name)!.id;
    for (const r of [
      { region: { x: 100, y: 0, width: 5, height: 5 } },
      { layer: id('Off') },
      { layer: id('Empty') },
      { layer: id('Curves') },
      { layer: id('Logo'), region: { x: 50, y: 50, width: 10, height: 10 } },
      { layer: 9999 },
    ]) {
      await expect(renderPicture(pc, 0, r)).rejects.toMatchObject({ code: 'bad_input' });
    }
    expect(fake.sent.some((c) => c.id === 'image.duplicate')).toBe(false);
  });

  it('shows one layer alone and plainly, its groups with it, cut to its place on the canvas', async () => {
    const { pc, fake, kept } = setup({
      layers: [
        { name: 'Top' },
        {
          name: 'Set',
          visible: false,
          children: [{ name: 'Logo', bounds: [80, 10, 60, 30], visible: false }, { name: 'Other' }],
        },
      ],
    });
    const logo = fake.state.layers[1]!.children![0]!;
    const before = kept();
    let shown: string[] = [];
    const link = await pc.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      if (name === 'render_preview') {
        const walk = (ls: typeof fake.state.layers, on = true): string[] =>
          ls.flatMap((l) => [
            ...(on && l.visible ? [`${l.name} ${l.opacity} ${l.blend}`] : []),
            ...walk(l.children ?? [], on && l.visible),
          ]);
        shown = walk(fake.state.layers);
      }
      return answer(name, args, ms);
    };
    const p = await renderPicture(pc, 0, { layer: logo.id });
    expect(p.area).toEqual({ x: 80, y: 10, width: 20, height: 30 });
    expect(shown).toEqual(['Set 1 Normal', 'Logo 1 Normal']);
    expect(kept()).toEqual(before);
    // Neither the layer nor its group stays clipped to what is hidden.
    const set = fake.sent.filter((c) => c.id === 'layer.setProps').map((c) => c.params);
    expect(set.slice(-2).map((x) => x.clipped)).toEqual([false, false]);
    expect(set.at(-1)!.layer).not.toBe(logo.id);
  });

  it('leaves out live edits when asked, on the duplicate', async () => {
    const { pc, fake, kept } = setup({
      layers: [{ name: 'Curves', adjustment: 'curves' }, { name: 'Photo' }],
    });
    const before = kept();
    await renderPicture(pc, 0, { liveEdits: false });
    const hidden = fake.sent.filter((c) => c.id === 'layer.setProps').map((c) => c.params);
    expect(hidden).toEqual([{ layers: [expect.any(Number)], visible: false }]);
    expect(kept()).toEqual(before);
  });

  it('gives exact pixels, clear ones too, when they will be edited', async () => {
    const { pc, fake, calls } = setup();
    fake.state.layers.at(-1)!.visible = false;
    const region = { x: 40, y: 0, width: 20, height: 10 };
    const exact = await renderPicture(pc, 0, { region, exact: true });
    expect(exact.image.data[3]).toBe(0);
    expect(calls('render_preview')).toEqual([]);
    // Otherwise on white: a picture is for looking at.
    const seen = await renderPicture(pc, 0, { region });
    expect([...seen.image.data.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
    expect(grayAt(seen.image, 15)).toBe(138);
  });

  it('runs one at a time: overlapping calls never change the document itself', async () => {
    const { pc, fake, kept } = setup({ layers: [{ name: 'Logo', bounds: [10, 10, 20, 20] }] });
    const before = kept();
    const logo = fake.state.layers[0]!.id;
    const [a, b, c] = await Promise.all([
      renderPicture(pc, 0, { region: { x: 60, y: 0, width: 10, height: 10 } }),
      renderPicture(pc, 0, { layer: logo, liveEdits: false }),
      renderPicture(pc, 0, { region: { x: 20, y: 0, width: 30, height: 10 } }),
    ]);
    expect([a, b, c].map((p) => p.image.width)).toEqual([10, 20, 30]);
    expect([a, c].map((p) => grayAt(p.image, 0))).toEqual([150, 50]);
    const changing = fake.ranOn.filter((x) => /^(image\.crop|layer\.)/.test(x.id));
    expect(changing.length).toBeGreaterThan(2);
    expect(changing.every((x) => x.document > 1)).toBe(true);
    expect(kept()).toEqual(before);
  });

  it('makes no duplicate behind a dialog in the window', async () => {
    const { pc, fake } = setup({ mode: 'bridge', dialogs: [{ id: '9', key: 'discard' }] });
    const region = { x: 0, y: 0, width: 10, height: 10 };
    for (const req of [{ region }, { liveEdits: false }, { layer: 1 }]) {
      await expect(renderPicture(pc, 0, req)).rejects.toMatchObject({ code: 'dialog_open' });
    }
    expect(fake.sent).toEqual([]);
  });

  it('keeps the pixels past the frame, and sets fill layers before it', async () => {
    const plain = setup();
    const region = { x: 0, y: 0, width: 10, height: 10 };
    await renderPicture(plain.pc, 0, { region });
    expect(plain.fake.sent.map((c) => c.id)).toEqual([
      'image.duplicate',
      'image.crop',
      'file.close',
    ]);
    expect(plain.fake.sent[1]!.params).toEqual({ ...region, deleteCroppedPixels: false });

    const filled = setup({ layers: [{ name: 'Fade', kind: 'Fill' }] });
    await renderPicture(filled.pc, 0, { region });
    expect(filled.fake.sent.map((c) => c.id)).toEqual([
      'image.duplicate',
      'layer.mergeVisible',
      'image.crop',
      'file.close',
    ]);

    const hidden = setup({
      layers: [{ name: 'Set', visible: false, children: [{ name: 'Fade', kind: 'Fill' }] }],
    });
    await renderPicture(hidden.pc, 0, { region });
    expect(hidden.fake.sent.map((c) => c.id)).not.toContain('layer.mergeVisible');

    const alone = setup({ layers: [{ name: 'Fade', kind: 'Fill' }] });
    await renderPicture(alone.pc, 0, { region, layer: alone.fake.state.layers[0]!.id });
    expect(alone.fake.sent.map((c) => c.id)).toContain('layer.rasterize.layer');
  });

  it('shows a group with what is in it, where its shown layers are', async () => {
    const { pc, fake } = setup({
      layers: [
        {
          name: 'Set',
          children: [
            { name: 'A', bounds: [10, 20, 30, 10] },
            { name: 'B', bounds: [50, 40, 20, 30] },
            { name: 'Hidden', bounds: [0, 0, 100, 80], visible: false },
            { name: 'Off', bounds: [0, 300, 100, 10] },
          ],
        },
      ],
    });
    const p = await renderPicture(pc, 0, { layer: fake.state.layers[0]!.id });
    expect(p.area).toEqual({ x: 10, y: 20, width: 60, height: 50 });
  });

  it('says so when PhotoCraft does not give the size of the document', async () => {
    const { pc } = setup();
    const link = await pc.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      const r = await answer(name, args, ms);
      if (name === 'doc_inspect') delete (r.data as { width?: number }).width;
      return r;
    };
    await expect(renderPicture(pc, 0)).rejects.toThrow(/did not say how large/);
  });

  it('says so when PhotoCraft gives no picture, or one that is not a PNG', async () => {
    for (const [images, why] of [
      [[], /returned no picture/],
      [
        [{ data: Buffer.from('GIF89a').toString('base64'), mimeType: 'image/gif' }],
        /can't be read/,
      ],
    ] as const) {
      const { pc } = setup();
      const link = await pc.connect();
      const answer = link.callTool.bind(link);
      link.callTool = async (name, args, ms) =>
        name === 'render_preview' ? { data: null, images: [...images] } : answer(name, args, ms);
      await expect(renderPicture(pc, 0)).rejects.toThrow(why);
      await expect(renderPicture(pc, 0)).rejects.toMatchObject({ code: 'command_failed' });
    }
  });

  it('closes the duplicate when a step on it fails', async () => {
    const { pc, kept } = setup();
    const before = kept();
    const link = await pc.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      if (args.id === 'image.crop') throw new Error('boom');
      return answer(name, args, ms);
    };
    const region = { x: 0, y: 0, width: 10, height: 10 };
    await expect(renderPicture(pc, 0, { region })).rejects.toThrow(/boom/);
    expect(kept()).toEqual(before);
  });
});

describe('preview on PhotoCraft', () => {
  it('shows a region, and says where it is in the document', async () => {
    setup();
    const r = (await photocraftAdapter.bindings.preview!.default!.run(
      { region: { x: 60, y: 20, width: 40, height: 40 } },
      ctx
    )) as unknown as {
      content: Array<Record<string, string>>;
      structuredContent: Record<string, unknown>;
    };
    expect(r.structuredContent).toMatchObject({
      width: 40,
      height: 40,
      document_width: 100,
      offset_x: 60,
      offset_y: 20,
      scale: 1,
    });
    const jpeg = decode(Buffer.from(r.content.find((c) => c.data)!.data!, 'base64'));
    expect([jpeg.width, jpeg.height]).toEqual([40, 40]);
    expect(Math.abs(jpeg.data[0]! - 150)).toBeLessThan(8);
  });
});

describe('selection_preview on PhotoCraft', () => {
  it('tints the selection over a picture of the size asked for', async () => {
    setup({ savedSelections: ['Sky'] });
    const r = (await photocraftAdapter.bindings.selection_preview!.default!.run(
      { name: 'Sky', max_px: 50 },
      ctx
    )) as unknown as { content: Array<Record<string, string>> };
    const jpeg = decode(Buffer.from(r.content.find((c) => c.data)!.data!, 'base64'));
    expect([jpeg.width, jpeg.height]).toEqual([50, 40]);
    // The fake's saved selection is its own picture, dark left to light right: tinted on the right.
    const red = (x: number) => jpeg.data[x * 4]! - jpeg.data[x * 4 + 1]!;
    expect(red(2)).toBeLessThan(30);
    expect(red(47)).toBeGreaterThan(90);
  });
});

describe('the pieces', () => {
  it('onWhite mixes by the pixel’s own opacity', () => {
    const data = new Uint8Array([10, 20, 30, 0, 100, 0, 200, 128, 1, 2, 3, 255]);
    expect([...onWhite({ width: 3, height: 1, data }).data]).toEqual([
      255, 255, 255, 255, 177, 127, 227, 255, 1, 2, 3, 255,
    ]);
    expect(data[3]).toBe(0);
  });

  it('resizeMask averages down, repeats up, and keeps a mask of that size', () => {
    const m = { mask: new Uint8Array([0, 255, 255, 255, 0, 0, 0, 0]), width: 4, height: 2 };
    expect([...resizeMask(m, 2, 1)]).toEqual([64, 128]);
    expect([...resizeMask({ mask: new Uint8Array([0, 255]), width: 2, height: 1 }, 4, 1)]).toEqual([
      0, 0, 255, 255,
    ]);
    expect(resizeMask(m, 4, 2)).toBe(m.mask);
  });

  it('decodePng undoes every row filter', () => {
    // Rows that make each filter differ, written by hand through each of the five.
    const [w, h] = [7, 5];
    const gray = Uint8Array.from({ length: w * h }, (_, i) => (i * 37 + (i % w) * 11) & 255);
    const plain = decodePng(encodeGrayPng(gray, w, h));
    expect([...gray].every((v, i) => plain.data[i * 4] === v)).toBe(true);
    const filtered = decodePng(filteredPng(gray, w, h));
    expect([...filtered.data]).toEqual([...plain.data]);
    // RGB, RGBA and their 16-bit forms, whose filters look back a whole pixel.
    for (const bpp of [3, 4, 6, 8]) {
      const bytes = Uint8Array.from(
        { length: 5 * bpp * h },
        (_, i) => (i * 53 + (i % 7) * 19) & 255
      );
      const img = decodePng(filteredPng(bytes, 5 * bpp, h, bpp));
      const [channels, step] = [bpp > 4 ? bpp / 2 : bpp, bpp > 4 ? 2 : 1];
      for (let i = 0; i < 5 * h; i++) {
        const want = [0, 1, 2, 3].map((k) => (k < channels ? bytes[i * bpp + k * step] : 255));
        expect([...img.data.subarray(i * 4, i * 4 + 4)], `${bpp} bytes, pixel ${i}`).toEqual(want);
      }
    }
  });
});

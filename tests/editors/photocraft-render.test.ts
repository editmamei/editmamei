/**
 * Pictures of a PhotoCraft document: made small by PhotoCraft where it can, from a duplicate when
 * only part of the document should show, with the document left as it was.
 */
import { deflateSync } from 'node:zlib';
import { decode } from 'jpeg-js';
import { afterEach, describe, expect, it } from 'vitest';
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

/** A gray PNG whose rows use the filters none, sub, up, average and Paeth in turn. */
function filteredPng(gray: Uint8Array, w: number, h: number): Buffer {
  const raw = Buffer.alloc(h * (w + 1));
  const at = (x: number, y: number) => (x < 0 || y < 0 ? 0 : gray[y * w + x]!);
  for (let y = 0; y < h; y++) {
    const filter = y % 5;
    raw[y * (w + 1)] = filter;
    for (let x = 0; x < w; x++) {
      const [a, b, c] = [at(x - 1, y), at(x, y - 1), at(x - 1, y - 1)];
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
  return Buffer.concat([
    whole.subarray(0, idat - 4),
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
    const set = fake.sent.filter((c) => c.id === 'layer.setProps').at(-1)!.params;
    expect(set).toMatchObject({ clipped: false });
    expect(set.layer).not.toBe(logo.id);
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
  });
});

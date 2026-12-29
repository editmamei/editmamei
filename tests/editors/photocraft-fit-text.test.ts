/**
 * text fit on PhotoCraft: which size fits is read from the lines PhotoCraft laid out, tried on a
 * duplicate, and set on the document once.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { fitOf, largest, type TypeInfo } from '@editmamei/editors/photocraft/fit-text.ts';
import { undo } from '@editmamei/editors/photocraft/history.ts';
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
  const fake = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Logo' }], ...opts });
  setPhotoCraft(fake.backend);
  const text = (op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings.text![op]!.run({ op, ...args }, ctx) as Promise<{
      content: Array<{ text: string }>;
      structuredContent: Record<string, unknown>;
    }>;
  /** Sizes set, and the document each was set on. */
  const sizes = () =>
    fake.ranOn
      .map((c, i) => ({ ...c, params: fake.sent[i]!.params }))
      .filter((c) => c.id === 'type.setStyle')
      .map((c) => ({ document: c.document, size: c.params.size }));
  return { fake, text, sizes };
}

// In the fake's font a character is half its size wide and a line 1.2 times its size apart.
const BOX = { width: 100, height: 60 };

describe('text fit on PhotoCraft', () => {
  it('finds the largest size whose words fit, on a duplicate, and sets it once', async () => {
    const { fake, text, sizes } = setup();
    const r = await text('create', {
      text: 'aaaa bbbb',
      at: [0, 0],
      size_px: 90,
      box: BOX,
      fit: true,
    });
    // 27 px: two lines end at 59.4. 28 px: at 61.6.
    expect(r.structuredContent).toMatchObject({ size_px: 27, fitted: true, word_split: false });
    expect(r.content[0]!.text).toMatch(/Fitted to the box at 27 px/);
    const set = sizes();
    expect(set.at(-1)).toEqual({ document: 0, size: 27 });
    expect(set.slice(0, -1).every((s) => s.document !== 0)).toBe(true);
    expect(fake.state.active).toBe(0);
    expect(fake.sent.filter((c) => c.id === 'file.close')).toHaveLength(1);
  });

  it('leaves text that fits at its size, and never enlarges it', async () => {
    const { text } = setup();
    const r = await text('create', { text: 'ab', at: [0, 0], size_px: 20, box: BOX, fit: true });
    expect(r.structuredContent).toMatchObject({ size_px: 20, fitted: true });
  });

  it('is one step to undo, with the text it made', async () => {
    const { fake, text } = setup();
    await text('create', { text: 'aaaa bbbb', at: [0, 0], size_px: 90, box: BOX, fit: true });
    await undo(fake.backend, 0);
    expect((await fake.backend.readHistory()).names).toEqual(['Open']);
  });

  it('says so when even the smallest size overflows, and leaves the text at it', async () => {
    const { text, sizes } = setup();
    const long = 'word '.repeat(60);
    const r = await text('create', {
      text: long,
      at: [0, 0],
      size_px: 50,
      min_size_px: 12,
      box: BOX,
      fit: true,
    });
    expect(r.structuredContent).toMatchObject({ size_px: 12, fitted: false, word_split: false });
    expect(r.content[0]!.text).toMatch(/does NOT fit/);
    expect(sizes().at(-1)).toEqual({ document: 0, size: 12 });
  });

  it('keeps a long word whole when a smaller size can, and says when none can', async () => {
    const whole = setup();
    // 12 letters across 100 px: 16 px. Split over two lines it could be larger.
    const a = await whole.text('create', {
      text: 'abcdefghijkl',
      at: [0, 0],
      size_px: 40,
      box: BOX,
      fit: true,
    });
    expect(a.structuredContent).toMatchObject({ size_px: 16, word_split: false });
    const split = setup();
    const b = await split.text('create', {
      text: 'abcdefghijkl',
      at: [0, 0],
      size_px: 40,
      min_size_px: 20,
      box: BOX,
      fit: true,
    });
    expect(b.structuredContent).toMatchObject({ size_px: 27, fitted: true, word_split: true });
    expect(b.content[0]!.text).toMatch(/A word is split/);
  });

  it('set starts from the size the text has, and fits the new words in the new box', async () => {
    const { text } = setup();
    await text('create', { text: 'ab', at: [0, 0], size_px: 30, box: BOX });
    const r = await text('set', { text: 'aaaa bbbb', box: { width: 60, height: 60 }, fit: true });
    // Four letters across 60 would allow 30 px, where two lines end at 66; at 27 they end at 59.4.
    expect(r.structuredContent).toMatchObject({ size_px: 27, fitted: true });
  });

  it('never enlarges: not from the size the text has, nor for a smallest size above it', async () => {
    const { text } = setup();
    await text('create', { text: 'ab', at: [0, 0], size_px: 20, box: BOX });
    expect((await text('set', { box: BOX, fit: true })).structuredContent.size_px).toBe(20);
    const r = await text('create', {
      text: 'word '.repeat(60),
      at: [0, 0],
      size_px: 20,
      min_size_px: 50,
      box: BOX,
      fit: true,
    });
    expect(r.structuredContent).toMatchObject({ size_px: 20, fitted: false });
  });

  it('refuses fit without a full box, and a smallest size without fit, before any change', async () => {
    const { fake, text } = setup();
    for (const args of [
      { fit: true },
      { fit: true, box: { width: 100 } },
      { min_size_px: 10 },
      { min_size_px: 10, box: BOX },
    ]) {
      await expect(text('create', { text: 'x', at: [0, 0], ...args })).rejects.toMatchObject({
        code: 'bad_input',
      });
      await expect(text('set', { text: 'x', ...args })).rejects.toMatchObject({
        code: 'bad_input',
      });
    }
    expect(fake.sent).toEqual([]);
  });

  /** Answer type.info with these changes. */
  async function saying(fake: ReturnType<typeof setup>['fake'], change: Partial<TypeInfo>) {
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      const r = await answer(name, args, ms);
      if (args.id === 'type.info') Object.assign(r.data as TypeInfo, change);
      return r;
    };
  }

  it('refuses vertical, scaled or turned text, and text of several sizes, before any change', async () => {
    const cases: Array<[Partial<TypeInfo>, RegExp]> = [
      [{ orientation: 'Vertical' }, /vertical/],
      [{ transform: [2, 0, 0, 2, 0, 0] }, /scaled or rotated/],
      [{ transform: [0, 1, -1, 0, 0, 0] }, /scaled or rotated/],
      [
        { runs: [{ style: { size_pt: 80 } }, { style: { size_pt: 20 } }] },
        /several sizes \(80 px, 20 px\)/,
      ],
    ];
    for (const [change, why] of cases) {
      const { fake, text } = setup();
      await text('create', { text: 'ab', at: [0, 0], box: BOX });
      const before = fake.state.history.length;
      await saying(fake, change);
      await expect(text('set', { text: 'cd', box: BOX, fit: true })).rejects.toThrow(why);
      expect(fake.state.history).toHaveLength(before);
    }
  });

  it('sets text of several sizes to one when a size is given', async () => {
    const { fake, text, sizes } = setup();
    await text('create', { text: 'ab', at: [0, 0], size_px: 30, box: BOX });
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      const r = await answer(name, args, ms);
      // Two sizes until one is set on the document.
      if (args.id === 'type.info' && !sizes().some((x) => x.document === 0)) {
        (r.data as TypeInfo).runs = [{ style: { size_pt: 30 } }, { style: { size_pt: 20 } }];
      }
      return r;
    };
    const r = await text('set', { size_px: 25, box: BOX, fit: true });
    expect(
      sizes()
        .filter((x) => x.document === 0)
        .at(-1)!.size
    ).toBe(25);
    expect(r.structuredContent).toMatchObject({ size_px: 25, fitted: true });
  });

  it('puts the box of scaled or turned text back at its own corner, and keeps a height not given', async () => {
    for (const [transform, corner] of [
      [
        [1.5, 0, 0, 1.5, 300, 200],
        [315, 206],
      ],
      [
        [0, 1, -1, 0, 600, 300],
        [596, 310],
      ],
    ]) {
      const { fake, text } = setup();
      await text('create', { text: 'ab', at: [0, 0], box: BOX });
      await saying(fake, { transform, shape: { Box: { x: 10, y: 4, width: 100, height: 60 } } });
      await text('set', { box: { width: 70 } });
      expect(fake.sent.find((c) => c.id === 'type.edit')!.params.box).toEqual([...corner!, 70, 60]);
    }
  });

  it('makes the box taller for text that outgrew it, and says so', async () => {
    const { text, fake } = setup();
    await text('create', {
      text: 'ab cd',
      at: [5, 5],
      size_px: 10,
      box: { width: 90, height: 12 },
    });
    const r = await text('set', { size_px: 30, box: { width: 60 } });
    // Two lines, 36 px apart and 30 px tall: all of it shows, and the box ends with it.
    expect(fake.state.layers[0]!.type!.box).toEqual([5, 5, 60, 67]);
    expect(r.content[0]!.text).toContain('the box is taller now');
    expect(r.structuredContent.grew).toContain('the box is taller now');
    expect(r.structuredContent).not.toHaveProperty('warning');
    const calls = fake.sent.length;
    await text('set', { color: '#ff0000' });
    expect(fake.sent.slice(calls).filter((c) => c.id === 'type.edit')).toEqual([]);
  });

  it('says so when not even a box as tall as the page shows all of it', async () => {
    const { text, fake } = setup();
    await text('create', {
      text: 'ab cd',
      at: [5, 5],
      size_px: 10,
      box: { width: 90, height: 12 },
    });
    const r = await text('set', { size_px: 60 });
    expect(fake.state.layers[0]!.type!.box).toEqual([5, 5, 90, 80]);
    expect(r.structuredContent.warning).toContain('does NOT fit its box');
  });

  it('makes room for new text whose box runs only to the bottom of the page', async () => {
    const { text, fake } = setup();
    const r = await text('create', { text: 'ab cd', at: [5, 70], size_px: 30, box: { width: 60 } });
    const [x, y, width, height] = fake.state.layers[0]!.type!.box!;
    expect([x, y, width]).toEqual([5, 70, 60]);
    expect(height).toBe(67);
    expect(r.structuredContent.grew).toContain('the box is taller now');
    expect(r.structuredContent.warning).toContain('past the bottom of the canvas');
  });

  it('says so when new text does not show in the height it was given', async () => {
    const { text, fake } = setup();
    const box = { width: 90, height: 20 };
    const r = await text('create', { text: 'ab cd', at: [5, 5], size_px: 40, box });
    expect(fake.state.layers[0]!.type!.box).toEqual([5, 5, 90, 20]);
    expect(r.structuredContent.warning).toContain('does NOT fit its box');
    expect(r.content[0]!.text).toContain('does NOT fit its box');
    expect(r.structuredContent).not.toHaveProperty('grew');
  });

  it('leaves new text alone when it fits, has no box, or is to be shrunk', async () => {
    for (const args of [
      { size_px: 10, box: { width: 90, height: 20 } },
      { size_px: 40 },
      { size_px: 40, box: { width: 90, height: 20 }, fit: true },
    ]) {
      const { text, fake } = setup();
      const r = await text('create', { text: 'ab cd', at: [5, 5], ...args });
      expect(fake.sent.filter((c) => c.id === 'type.edit')).toEqual([]);
      expect(r.structuredContent).not.toHaveProperty('warning');
    }
  });

  it('keeps a height that was given, and says what does not show', async () => {
    const { text, fake } = setup();
    await text('create', {
      text: 'ab cd',
      at: [5, 5],
      size_px: 10,
      box: { width: 90, height: 12 },
    });
    const r = await text('set', { size_px: 40, box: { width: 90, height: 20 } });
    expect(fake.state.layers[0]!.type!.box).toEqual([5, 5, 90, 20]);
    expect(r.structuredContent!.warning).toContain('does NOT fit its box');
    expect(r.content[0]!.text).toContain('does NOT fit its box');
  });

  it('keeps the corner of the box through every set, not the corner of the ink', async () => {
    const { fake, text } = setup();
    await text('create', { text: 'ab', at: [30, 40], align: 'center', box: BOX });
    for (let i = 0; i < 2; i++) await text('set', { box: BOX, fit: true });
    const boxes = fake.sent.filter((c) => c.id === 'type.edit').map((c) => c.params.box);
    expect(boxes).toEqual([
      [30, 40, 100, 60],
      [30, 40, 100, 60],
    ]);
  });

  it('works in document pixels at any print resolution', async () => {
    const { text, sizes } = setup({ ppi: 300 });
    const r = await text('create', {
      text: 'aaaa bbbb',
      at: [0, 0],
      size_px: 90,
      box: BOX,
      fit: true,
    });
    expect(r.structuredContent).toMatchObject({ size_px: 27, fitted: true });
    expect(sizes().at(-1)!.size).toBeCloseTo((27 * 72) / 300, 5);
  });

  it('finds the text on the duplicate by its place, in a group and beside its namesake', async () => {
    const { fake, text, sizes } = setup({
      layers: [
        { name: 'Title', kind: 'Type' },
        { name: 'Set', children: [{ name: 'Inner', kind: 'Type' }, { name: 'Photo' }] },
      ],
    });
    const inner = fake.state.layers[1]!.children![0]!;
    inner.type = { text: 'aaaa bbbb', size: 90, box: [0, 0, 100, 60] };
    const title = structuredClone(fake.state.layers[0]);
    const r = await text('set', { layer: 'Inner', box: BOX, fit: true });
    expect(r.structuredContent).toMatchObject({ size_px: 27, fitted: true });
    expect(inner.type.size).toBe(27);
    expect(fake.state.layers[0]).toEqual(title);
    expect(sizes().filter((s) => s.document === 0)).toHaveLength(1);
  });

  const timeout = () => Object.assign(new Error('Request timed out'), { code: 'REQUEST_TIMEOUT' });
  for (const [what, hits] of [
    ['the duplicate', (id: unknown) => id === 'image.duplicate'],
    ['a try', (id: unknown, onCopy: boolean) => id === 'type.setStyle' && onCopy],
    ['a read', (id: unknown, onCopy: boolean) => id === 'type.info' && onCopy],
    ['the last step', (id: unknown, onCopy: boolean) => id === 'type.setStyle' && !onCopy],
  ] as const) {
    for (const late of [false, true]) {
      it(`${what} ${late ? 'going unanswered' : 'failing'} leaves no wrong claim or stray edit`, async () => {
        const { fake, text, sizes } = setup();
        await text('create', { text: 'first', at: [0, 0] });
        const link = await fake.backend.connect();
        const answer = link.callTool.bind(link);
        link.callTool = async (name, args, ms) => {
          const hit = hits(args.id, fake.state.active !== 0);
          if (hit && !late) throw new Error('boom');
          const r = await answer(name, args, ms);
          if (hit) throw timeout();
          return r;
        };
        await expect(
          text('create', { text: 'aaaa bbbb', at: [0, 0], size_px: 90, box: BOX, fit: true })
        ).rejects.toThrow(late ? /did not answer/ : /boom/);
        link.callTool = answer;
        // An unanswered duplicate can't be named, so it stays open; any other is closed.
        if (late && what === 'the duplicate') {
          expect(sizes()).toEqual([]);
          return;
        }
        expect(fake.state.documents.map((d) => d.index)).toEqual([0, 1]);
        expect(fake.state.active).toBe(0);
        if (late) {
          await expect(undo(fake.backend, 0)).rejects.toThrow(/didn't answer in time/);
        } else {
          // Stepped back to the first text: one undo is then all there is.
          await undo(fake.backend, 0);
          expect((await fake.backend.readHistory()).names).toEqual(['Open']);
        }
      });
    }
  }

  it('does not write when the document cannot be put back in front', async () => {
    const { fake, text } = setup();
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    let closed = false;
    link.callTool = async (name, args, ms) => {
      if (closed && name === 'doc_select') throw new Error('no such tab');
      const r = await answer(name, args, ms);
      if (args.id === 'file.close') {
        closed = true;
        fake.state.active = 1;
      }
      return r;
    };
    await expect(
      text('create', { text: 'aaaa bbbb', at: [0, 0], size_px: 90, box: BOX, fit: true })
    ).rejects.toThrow(/no such tab/);
    expect(
      fake.ranOn.filter((c) => c.id === 'type.setStyle' && [0, 1].includes(c.document))
    ).toEqual([]);
  });

  it('gives new text 48 px when no size is asked for', async () => {
    const { fake, text } = setup();
    await text('create', { text: 'x', at: [0, 0] });
    expect(fake.sent.find((c) => c.id === 'type.create')!.params.size).toBe(48);
  });
});

describe('fitOf', () => {
  const line = (start: number, end: number, bottom = 20, x1 = 50) => ({
    start,
    end,
    baseline: bottom - 5,
    descent: 5,
    x0: 0,
    x1,
  });
  const of = (text: string, lines: ReturnType<typeof line>[], height = 60) =>
    fitOf({ text, lines, shape: { Box: { width: 100, height } } });

  it('counts characters, not UTF-16 units', () => {
    expect(of('hi 😀😀', [line(0, 5)])).toBe('whole');
    expect(of('hi 😀😀', [line(0, 4)])).toBe('no');
  });

  it('ignores blank ends, whose lines may stand past the box', () => {
    expect(of('sale  \n\n', [line(0, 6), line(7, 7, 90)])).toBe('whole');
    expect(of('   ', [])).toBe('whole');
  });

  it('takes the bottom of the box, and not past it', () => {
    expect(of('ab', [line(0, 2, 60)])).toBe('whole');
    expect(of('ab', [line(0, 2, 61)])).toBe('no');
  });

  it('allows a break after a space, a hyphen or any character of an unspaced script', () => {
    expect(of('ab cd', [line(0, 3), line(3, 5)])).toBe('whole');
    expect(of('ab-cd', [line(0, 3), line(3, 5)])).toBe('whole');
    expect(of('日本語日本', [line(0, 3), line(3, 5)])).toBe('whole');
    expect(of('abcde', [line(0, 3), line(3, 5)])).toBe('split');
    expect(of('naïve', [line(0, 3), line(3, 5)])).toBe('split');
  });

  it('refuses a character wider than the box, a line left out, and text with no box', () => {
    expect(of('W', [line(0, 1, 20, 101)])).toBe('no');
    expect(of('W', [line(0, 1, 20, 100)])).toBe('whole');
    // Several code points, or a space after it, is still one character too wide.
    expect(of('❤️', [line(0, 2, 20, 281)])).toBe('no');
    expect(of('W i', [line(0, 2, 20, 101), line(2, 3)])).toBe('no');
    expect(of('ab cd', [line(0, 3)])).toBe('no');
    expect(of('ab', [])).toBe('no');
    expect(fitOf({ text: 'ab', lines: [line(0, 2)], shape: 'Point' })).toBe('no');
  });
});

describe('largest', () => {
  const upTo = (limit: number) => {
    const tried: number[] = [];
    return { tried, fits: async (n: number) => (tried.push(n), n <= limit) };
  };

  it('finds the last whole size that fits, for every limit', async () => {
    for (let limit = 8; limit <= 90; limit++) {
      const { tried, fits } = upTo(limit);
      expect(await largest(90, 8, fits)).toBe(limit);
      expect(tried.length).toBeLessThanOrEqual(10);
    }
  });

  it('tries only the ends as given, and gives nothing when the least does not fit', async () => {
    expect(await largest(20.5, 8, upTo(20.5).fits)).toBe(20.5);
    expect(await largest(20.5, 8.5, upTo(9).fits)).toBe(9);
    expect(await largest(20.5, 8.5, upTo(8.5).fits)).toBe(8.5);
    expect(await largest(20, 8, upTo(7).fits)).toBeUndefined();
    const same = upTo(5);
    expect(await largest(8, 8, same.fits)).toBeUndefined();
    expect(same.tried).toEqual([8]);
  });
});

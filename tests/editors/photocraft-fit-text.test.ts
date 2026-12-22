/**
 * text fit on PhotoCraft: which size fits is read from the lines PhotoCraft laid out, tried on a
 * duplicate, and set on the document once.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { fitOf, largest, type TypeInfo } from '@editmamei/editors/photocraft/fit-text.ts';
import { undo } from '@editmamei/editors/photocraft/history.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup() {
  const fake = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Logo' }] });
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

  it('refuses vertical text', async () => {
    const { fake, text } = setup();
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      const r = await answer(name, args, ms);
      if (args.id === 'type.info') (r.data as TypeInfo).orientation = 'Vertical';
      return r;
    };
    await expect(
      text('create', { text: 'x', at: [0, 0], box: BOX, fit: true })
    ).rejects.toMatchObject({ code: 'bad_input' });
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

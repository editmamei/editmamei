/**
 * text fit on headless PhotoCraft, checked by the pixels: black words in a box on white stay inside
 * it, a size larger does not fit, and one undo takes back the text and its fitting.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePng, type RgbaImage } from '@editmamei/verbs/reference/image.ts';
import {
  CALL_TIMEOUT_MS,
  liveSettings,
  openInPhotoCraft,
  readImage,
  requireMode,
  startEngine,
  textOf,
  START_TIMEOUT_MS,
  type LiveEngine,
} from './support.ts';

const [W, H] = [800, 600];
const BOX = { x: 100, y: 80, width: 500, height: 220 };
const WORDS = 'When you finally fix the bug but find three more hiding behind it';
let engine: LiveEngine;
let blank: string;

beforeAll(async () => {
  engine = await startEngine('text-fit', liveSettings());
  await requireMode(engine);
  blank = join(engine.home, 'blank.png');
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  writeFileSync(blank, encodePng({ width: W, height: H, data }, { alpha: false }));
  const warm = await openInPhotoCraft(engine, blank);
  await engine.ok('close_photo', { document: warm });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

async function withBlank(run: (document: string) => Promise<void>): Promise<void> {
  const document = await openInPhotoCraft(engine, blank);
  try {
    await run(document);
  } finally {
    await engine.call('close_photo', { document });
  }
}

const add = async (document: string, args: Record<string, unknown>) =>
  (
    await engine.ok('text', {
      document,
      op: 'create',
      text: WORDS,
      at: [BOX.x, BOX.y],
      box: { width: BOX.width, height: BOX.height },
      ...args,
    })
  ).structuredContent as Record<string, unknown>;

async function picture(document: string, name: string): Promise<RgbaImage> {
  const path = join(engine.writeRoot, `${name}.png`);
  await engine.ok('export_photo', { document, file_path: path, overwrite: true });
  return readImage(path);
}

/** The box around every pixel that is not near white, in any channel. */
function ink(img: RgbaImage): { left: number; top: number; right: number; bottom: number } {
  const b = { left: img.width, top: img.height, right: -1, bottom: -1 };
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const at = (y * img.width + x) * 4;
      if (Math.min(img.data[at]!, img.data[at + 1]!, img.data[at + 2]!) > 127) continue;
      b.left = Math.min(b.left, x);
      b.right = Math.max(b.right, x);
      b.top = Math.min(b.top, y);
      b.bottom = Math.max(b.bottom, y);
    }
  }
  return b;
}

describe('PhotoCraft text changed with a box that says where it goes', () => {
  it(
    'sits in that box by its alignment, answers where it is, and is found by all of its words',
    async () => {
      const box = { x: 200, y: 300, width: 500, height: 120 };
      const middle = box.x + box.width / 2;
      const across = {
        left: (b: ReturnType<typeof ink>) => b.left - box.x,
        center: (b: ReturnType<typeof ink>) => (b.left + b.right) / 2 - middle,
        right: (b: ReturnType<typeof ink>) => b.right - (box.x + box.width),
      };
      for (const align of ['left', 'center', 'right'] as const) {
        await withBlank(async (document) => {
          await add(document, { size_px: 24 });
          const set = { document, op: 'set', layer: WORDS, size_px: 32, align, box };
          const r = (await engine.ok('text', set)).structuredContent as Record<string, unknown>;
          expect(WORDS.startsWith(String(r.layer))).toBe(true);
          const at = ink(await picture(document, `placed-${align}`));
          expect(Math.abs(across[align](at))).toBeLessThanOrEqual(8);
          expect(Math.abs(at.top - box.y)).toBeLessThanOrEqual(12);
          const told = r.bounds as { x: number; y: number };
          expect(Math.abs(told.x - at.left)).toBeLessThanOrEqual(3);
          expect(Math.abs(told.y - at.top)).toBeLessThanOrEqual(3);
          expect(r.align).toBe(align);
          // Moved on with no word about its alignment, which it keeps.
          const { align: _, ...on } = { ...set, box: { ...box, y: 100 } };
          await engine.ok('text', on);
          const then = ink(await picture(document, `kept-${align}`));
          expect(Math.abs(across[align](then))).toBeLessThanOrEqual(8);
          expect(Math.abs(then.top - 100)).toBeLessThanOrEqual(12);
        });
      }
    },
    CALL_TIMEOUT_MS * 6
  );
});

describe('PhotoCraft text fit', () => {
  it(
    'fills the box with every word at the largest size that fits, whatever the alignment',
    async () => {
      for (const align of ['left', 'center', 'right']) {
        await withBlank(async (document) => {
          const r = await add(document, { size_px: 160, align, fit: true });
          expect(r).toMatchObject({ fitted: true, word_split: false });
          const size = Number(r.size_px);
          expect(size).toBeGreaterThan(20);
          expect(size).toBeLessThan(160);
          const at = ink(await picture(document, `fit-${align}`));
          expect(at.left).toBeGreaterThanOrEqual(BOX.x - 1);
          expect(at.right).toBeLessThanOrEqual(BOX.x + BOX.width + 1);
          expect(at.top).toBeGreaterThanOrEqual(BOX.y - 2);
          expect(at.bottom).toBeLessThanOrEqual(BOX.y + BOX.height + 1);
          // It fills most of the box, so it is not merely small.
          expect(at.bottom - at.top).toBeGreaterThan(BOX.height * 0.6);
        });
        // One pixel more is one too many.
        await withBlank(async (document) => {
          const again = await add(document, { size_px: 160, align, fit: true });
          const size = Number(again.size_px);
          const up = (
            await engine.ok('text', {
              document,
              op: 'set',
              size_px: size + 1,
              min_size_px: size + 1,
              box: { width: BOX.width, height: BOX.height },
              fit: true,
            })
          ).structuredContent as Record<string, unknown>;
          expect(up.fitted === false || up.word_split === true).toBe(true);
        });
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    'shows all of a line given a width and larger letters, and takes it back in one undo',
    () =>
      withBlank(async (document) => {
        await engine.ok('text', {
          document,
          op: 'create',
          text: 'YARD SALE today',
          at: [BOX.x, BOX.y],
          size_px: 40,
        });
        const before = await picture(document, 'small');
        const r = (
          await engine.ok('text', { document, op: 'set', size_px: 110, box: { width: 500 } })
        ).structuredContent as { bounds: { x: number; width: number; height: number } };
        expect(r).not.toHaveProperty('warning');
        const at = ink(await picture(document, 'large'));
        // Two lines, both drawn, where the answer says they are.
        expect(at.bottom - at.top).toBeGreaterThan(150);
        expect(Math.abs(at.left - r.bounds.x)).toBeLessThanOrEqual(3);
        expect(Math.abs(at.bottom - at.top - r.bounds.height)).toBeLessThanOrEqual(4);
        await engine.ok('history', { document, op: 'undo' });
        const after = await picture(document, 'undone');
        expect(Buffer.compare(Buffer.from(after.data), Buffer.from(before.data))).toBe(0);
      }),
    CALL_TIMEOUT_MS
  );

  it(
    'says so when new text does not show, or runs past the bottom of the canvas',
    async () => {
      await withBlank(async (document) => {
        const low = { size_px: 120, box: { width: 500, height: 20 } };
        expect((await add(document, low)).warning).toContain('does NOT fit its box');
      });
      await withBlank(async (document) => {
        const at = { at: [BOX.x, H - 60], size_px: 60, box: { width: 600 } };
        const r = await add(document, at);
        expect(r.grew).toContain('the box is taller now');
        expect(r.cut_off).toHaveProperty('bottom');
        expect(r).not.toHaveProperty('warning');
        // The first line shows as far as the canvas goes.
        expect(ink(await picture(document, 'low')).bottom).toBeGreaterThan(H - 60);
      });
      await withBlank(async (document) => {
        const r = await add(document, { size_px: 60, box: { width: 500 } });
        expect(r).not.toHaveProperty('warning');
      });
    },
    CALL_TIMEOUT_MS
  );

  it(
    'is one undo, and leaves no other document open',
    () =>
      withBlank(async (document) => {
        const before = await picture(document, 'before');
        await add(document, { size_px: 160, fit: true });
        const open = (await engine.ok('inspect', { document, what: 'document' }))
          .structuredContent as { layers: unknown[] };
        expect(open.layers).toHaveLength(2);
        await engine.ok('history', { document, op: 'undo' });
        const after = await picture(document, 'after');
        expect(Buffer.compare(Buffer.from(after.data), Buffer.from(before.data))).toBe(0);
        // Documents are numbered in order: a duplicate left open would hold the next number.
        const next = await openInPhotoCraft(engine, blank);
        await engine.ok('close_photo', { document: next });
        const number = (id: string) => Number(id.replace('pc:', ''));
        expect(number(next)).toBe(number(document) + 1);
      }),
    CALL_TIMEOUT_MS
  );

  it(
    'keeps centered text in its place through every refit',
    () =>
      withBlank(async (document) => {
        const box = { width: BOX.width, height: BOX.height };
        await add(document, { text: 'Sale now', size_px: 60, align: 'center', fit: true });
        const first = ink(await picture(document, 'center-1'));
        for (let i = 0; i < 2; i++)
          await engine.ok('text', { document, op: 'set', box, fit: true });
        expect(ink(await picture(document, 'center-2'))).toEqual(first);
        expect(Math.abs((first.left + first.right) / 2 - (BOX.x + BOX.width / 2))).toBeLessThan(3);
      }),
    CALL_TIMEOUT_MS
  );

  it(
    'fits the same at 300 ppi as at 72',
    async () => {
      const sizes = [];
      for (const ppi of [72, 300]) {
        const document = String(
          (await engine.ok('new_canvas', { width: W, height: H, ppi, fill: '#ffffff' }))
            .structuredContent!.document
        );
        try {
          const r = await add(document, { size_px: 160, fit: true });
          expect(r.fitted).toBe(true);
          sizes.push(Number(r.size_px));
          const at = ink(await picture(document, `ppi-${ppi}`));
          expect(at.bottom).toBeLessThanOrEqual(BOX.y + BOX.height + 1);
          const box = { width: BOX.width, height: BOX.height };
          const again = await engine.ok('text', { document, op: 'set', box, fit: true });
          expect(again.structuredContent!.size_px).toBe(r.size_px);
          expect(ink(await picture(document, `ppi-${ppi}-again`))).toEqual(at);
        } finally {
          await engine.call('close_photo', { document });
        }
      }
      expect(Math.abs(sizes[0]! - sizes[1]!)).toBeLessThanOrEqual(1);
    },
    CALL_TIMEOUT_MS
  );

  it(
    'shrinks an emoji to the width of its box, and refuses scaled text',
    () =>
      withBlank(async (document) => {
        const box = { width: 100, height: 400 };
        const r = await add(document, { text: '❤️ W i', size_px: 300, box, fit: true });
        expect(r.fitted).toBe(true);
        expect(ink(await picture(document, 'emoji')).right).toBeLessThanOrEqual(BOX.x + 101);
        await engine.ok('transform_layer', { document, op: 'scale', percent: 150 });
        const no = await engine.call('text', { document, op: 'set', box, fit: true });
        expect(no.isError).toBe(true);
        expect(textOf(no)).toMatch(/scaled or rotated/);
        // Its box can still be set, and it stays where it is.
        const before = ink(await picture(document, 'scaled-1'));
        await engine.ok('text', { document, op: 'set', box });
        expect(ink(await picture(document, 'scaled-2'))).toEqual(before);
      }),
    CALL_TIMEOUT_MS
  );

  it(
    'says when the words cannot fit, and refits new words from the size the text has',
    () =>
      withBlank(async (document) => {
        const no = await add(document, {
          text: WORDS.repeat(20),
          size_px: 60,
          min_size_px: 30,
          fit: true,
        });
        expect(no).toMatchObject({ fitted: false, size_px: 30 });
        const box = { width: BOX.width, height: BOX.height };
        const set = (
          await engine.ok('text', { document, op: 'set', text: 'Short', box, fit: true })
        ).structuredContent;
        expect(set).toMatchObject({ fitted: true, size_px: 30 });
      }),
    CALL_TIMEOUT_MS
  );
});

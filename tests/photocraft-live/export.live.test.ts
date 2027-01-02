/**
 * export_photo's transparency, bit depth and lossless WebP, and canvas_size's offset, checked by
 * the written pixels: a clear canvas with a red square, exported each way.
 */
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileFacts } from '@editmamei/editors/photocraft/file-facts.ts';
import { encodePng, type RgbaImage } from '@editmamei/verbs/reference/image.ts';
import {
  CALL_TIMEOUT_MS,
  closeAfter,
  liveSettings,
  openInPhotoCraft,
  readImage,
  requireMode,
  startEngine,
  START_TIMEOUT_MS,
  type LiveEngine,
} from './support.ts';

const [W, H] = [120, 90];
let engine: LiveEngine;
let square: string;
let palette: string;

/** Clear, with a solid red square at [20, 10] to [60, 50], and a half-clear one beside it. */
function picture(): RgbaImage {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 10; y < 50; y++) {
    for (let x = 20; x < 60; x++) data.set([255, 0, 0, 255], (y * W + x) * 4);
    for (let x = 70; x < 110; x++) data.set([0, 0, 255, 128], (y * W + x) * 4);
  }
  return { width: W, height: H, data };
}

/** A 16 x 8 palette PNG: the left half a clear entry, the right half red. */
function palettePng(): Buffer {
  const part = (id: string, body: Buffer) => {
    const b = Buffer.alloc(12 + body.length);
    b.writeUInt32BE(body.length);
    b.write(id, 4, 'latin1');
    body.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + body.length)), 8 + body.length);
    return b;
  };
  const row = [0, ...Array.from({ length: 16 }, (_, x) => (x < 8 ? 0 : 1))];
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    part('IHDR', Buffer.from([0, 0, 0, 16, 0, 0, 0, 8, 8, 3, 0, 0, 0])),
    part('PLTE', Buffer.from([0, 0, 255, 255, 0, 0])),
    part('tRNS', Buffer.from([0])),
    part('IDAT', deflateSync(Buffer.from(Array.from({ length: 8 }, () => row).flat()))),
    part('IEND', Buffer.alloc(0)),
  ]);
}

beforeAll(async () => {
  engine = await startEngine('export', liveSettings());
  await requireMode(engine);
  square = join(engine.home, 'square.png');
  writeFileSync(square, encodePng(picture(), { alpha: true }));
  palette = join(engine.home, 'palette.png');
  writeFileSync(palette, palettePng());
  const warm = await openInPhotoCraft(engine, square);
  await engine.ok('close_photo', { document: warm });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

const at = (img: RgbaImage, x: number, y: number) =>
  [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)] as number[];

async function save(document: string, name: string, args: Record<string, unknown> = {}) {
  const path = join(engine.writeRoot, name);
  const r = await engine.ok('export_photo', {
    document,
    file_path: path,
    overwrite: true,
    ...args,
  });
  return { path, facts: fileFacts(path), said: r.structuredContent ?? {} };
}

async function withPhoto(run: (document: string) => Promise<void>, file = square): Promise<void> {
  const document = await openInPhotoCraft(engine, file);
  try {
    await run(document);
  } finally {
    await closeAfter(engine, document);
  }
}

const near = (got: number[], want: number[]) =>
  got.forEach((v, i) => expect(Math.abs(v - want[i]), `${got} vs ${want}`).toBeLessThanOrEqual(1));

describe('PhotoCraft export options', () => {
  it(
    'puts clear areas onto white by default, and keeps them when asked',
    () =>
      withPhoto(async (document) => {
        const flat = await save(document, 'flat.png');
        expect(flat.facts.alpha).toBe(false);
        expect(flat.said).toMatchObject({ transparent: false, warnings: [] });
        const f = readImage(flat.path);
        near(at(f, 5, 5), [255, 255, 255, 255]);
        near(at(f, 40, 30), [255, 0, 0, 255]);
        near(at(f, 90, 30), [127, 127, 255, 255]);

        // A TIFF goes onto white too: PhotoCraft reads it back as the flat PNG.
        for (const bits of [undefined, 16]) {
          const tif = await save(document, 'flat.tif', bits ? { bit_depth: bits } : {});
          expect(tif.facts).toEqual({ alpha: false, depth: bits ?? 8 });
          expect(tif.said.warnings).toEqual([]);
          const back = await openInPhotoCraft(engine, tif.path);
          const t = readImage((await save(back, 'tif-back.png')).path);
          await engine.ok('close_photo', { document: back });
          near(at(t, 5, 5), [255, 255, 255, 255]);
          near(at(t, 40, 30), [255, 0, 0, 255]);
          near(at(t, 90, 30), [127, 127, 255, 255]);
        }

        const clear = await save(document, 'clear.png', { transparent: true });
        expect(clear.said).toMatchObject({ transparent: true });
        const c = readImage(clear.path);
        expect(at(c, 5, 5)[3]).toBe(0);
        near(at(c, 40, 30), [255, 0, 0, 255]);
        near(at(c, 90, 30), [0, 0, 255, 128]);
        // Nothing is left of the files written on the way. The other live suites can share this
        // folder and work in it at the same time: what counts is a file that stays.
        const work = join(engine.writeRoot, '.editmamei');
        const files = () => (existsSync(work) ? readdirSync(work) : []);
        const seen = files();
        await expect
          .poll(() => files().filter((f) => seen.includes(f)), { timeout: 20_000 })
          .toEqual([]);
      }),
    CALL_TIMEOUT_MS
  );

  it(
    'writes 16 bits from an 8-bit document, and leaves the document and its undo as they were',
    () =>
      withPhoto(async (document) => {
        await engine.ok('select', {
          document,
          mode: 'rectangle',
          region: { x: 30, y: 20, width: 40, height: 20 },
        });
        await engine.ok('add_adjustment', { document, type: 'invert' });
        const shown = readImage((await save(document, 'shown.png')).path);
        const look = async () =>
          (await engine.ok('inspect', { document, what: 'document' })).structuredContent!;
        const before = await look();
        expect((await save(document, 'deep.png', { bit_depth: 16 })).facts.depth).toBe(16);
        const psd = await save(document, 'deep.psd', { bit_depth: 16 });
        expect(psd.facts.depth).toBe(16);
        expect(psd.said.warnings).toEqual([]);
        expect(await look()).toEqual(before);

        // Undone before another photo is opened and closed: closing one drops the undo record.
        await engine.ok('history', { document, op: 'undo' });
        expect(((await look()).layers as unknown[]).length).toBe(
          (before.layers as unknown[]).length - 1
        );

        const copy = await openInPhotoCraft(engine, psd.path);
        const reopened = (await engine.ok('inspect', { document: copy, what: 'layers' }))
          .structuredContent!;
        const again = readImage((await save(copy, 'again.png', { bit_depth: 8 })).path);
        await engine.ok('close_photo', { document: copy });
        expect(reopened.depth).toBe(16);
        const kinds = (d: Record<string, unknown>) =>
          (d.layers as Array<Record<string, unknown>>).map((l) => [
            l.name,
            l.kind,
            l.adjustment,
            l.mask,
          ]);
        expect(kinds(reopened)).toEqual(kinds(before));
        for (const [x, y] of [
          [5, 5],
          [40, 30],
          [25, 15],
          [90, 30],
        ]) {
          near(at(again, x, y), at(shown, x, y));
        }
      }),
    CALL_TIMEOUT_MS
  );

  it(
    'puts an indexed document onto white, and writes it at 16 bits',
    () =>
      withPhoto(async (document) => {
        const info = (await engine.ok('inspect', { document, what: 'document' }))
          .structuredContent!;
        expect(String(info.mode)).toMatch(/indexed/i);
        const { path, facts, said } = await save(document, 'indexed.png', { bit_depth: 16 });
        expect(facts).toEqual({ alpha: false, depth: 16 });
        expect(said.warnings).toEqual([]);
        near(at(readImage(path), 1, 1), [255, 255, 255, 255]);
        near(at(readImage(path), 12, 1), [255, 0, 0, 255]);
      }, palette),
    CALL_TIMEOUT_MS
  );

  it(
    'writes a .webp without loss when asked, and with loss otherwise',
    () =>
      withPhoto(async (document) => {
        const lossless = await save(document, 'a.webp', { lossless: true });
        expect(lossless.facts).toEqual({ lossless: true, alpha: false });
        expect(lossless.said).toMatchObject({ lossless: true, transparent: false });
        expect((await save(document, 'b.webp', { quality: 80 })).facts.lossless).toBe(false);
        const both = await save(document, 'c.webp', { lossless: true, transparent: true });
        expect(both.facts).toEqual({ lossless: true, alpha: true });

        // PhotoCraft reads the lossless file back pixel for pixel.
        const again = await openInPhotoCraft(engine, lossless.path);
        const back = await save(again, 'back.png');
        await engine.ok('close_photo', { document: again });
        const direct = await save(document, 'direct.png');
        expect(
          Buffer.compare(
            Buffer.from(readImage(back.path).data),
            Buffer.from(readImage(direct.path).data)
          )
        ).toBe(0);
      }),
    CALL_TIMEOUT_MS
  );

  it(
    'refuses a path that leaves the output folder through a link, with nothing written there',
    () =>
      withPhoto(async (document) => {
        const outside = join(engine.home, 'outside');
        mkdirSync(outside, { recursive: true });
        // A name of its own: the folder can outlive a run.
        const link = join(engine.writeRoot, `link-${process.pid}-${Date.now()}`);
        symlinkSync(outside, link, 'junction');
        for (const name of ['x.png', 'x.psd']) {
          const r = await engine.call('export_photo', {
            document,
            file_path: join(link, name),
          });
          expect(r.isError).toBe(true);
        }
        expect(readdirSync(outside)).toEqual([]);
      }),
    CALL_TIMEOUT_MS
  );

  it(
    'canvas_size puts the image at the offset, with clear or colored space around it',
    async () => {
      for (const fill of ['transparent', '#00ff00']) {
        await withPhoto(async (document) => {
          const r = await engine.ok('canvas_size', {
            document,
            width: 200,
            height: 150,
            offset: [30, 45],
            fill,
          });
          expect(r.structuredContent).toMatchObject({ width: 200, height: 150 });
          const { path } = await save(document, 'canvas.png', { transparent: true });
          const img = readImage(path);
          expect([img.width, img.height]).toEqual([200, 150]);
          const outside = fill === 'transparent' ? 0 : 255;
          // The red square's corners: [20, 10] moved by [30, 45], and one pixel outside each.
          near(at(img, 50, 55), [255, 0, 0, 255]);
          near(at(img, 89, 94), [255, 0, 0, 255]);
          for (const [x, y] of [
            [49, 55],
            [50, 54],
            [90, 94],
            [89, 95],
            [0, 0],
            [199, 149],
          ]) {
            const p = at(img, x, y);
            expect(p[3], `${x},${y}`).toBe(outside);
            if (outside) near(p, [0, 255, 0, 255]);
          }
        });
      }
    },
    CALL_TIMEOUT_MS
  );
});

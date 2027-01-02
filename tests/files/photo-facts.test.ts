import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { factsOf, photoFacts } from '../../src/files/photo-facts.js';
import { GROWS_WITH_THE_SQUARE, growth } from '../helpers/growth.ts';

const picture = (name: string) =>
  fileURLToPath(new URL(`../fixtures/pictures/${name}`, import.meta.url));
const bytes = (...parts: (string | number[])[]) =>
  Buffer.concat([
    ...parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))),
    Buffer.alloc(64),
  ]);
const box = (type: string, ...data: number[]) => [
  ...[0, 0, 0, data.length + 8],
  ...Buffer.from(type),
  ...data,
];
/** A TIFF with these whole numbers and texts in its first directory. */
function tiff(tags: Record<number, number | string>): Buffer {
  const list = Object.entries(tags).sort((a, b) => Number(a[0]) - Number(b[0]));
  const b = Buffer.alloc(4096);
  b.write('II*\0', 0, 'latin1');
  b.writeUInt32LE(8, 4);
  b.writeUInt16LE(list.length, 8);
  let free = 1024;
  list.forEach(([tag, value], i) => {
    const at = 10 + i * 12;
    b.writeUInt16LE(Number(tag), at);
    if (typeof value === 'number') {
      b.writeUInt16LE(4, at + 2);
      b.writeUInt32LE(1, at + 4);
      b.writeUInt32LE(value, at + 8);
    } else {
      b.writeUInt16LE(2, at + 2);
      b.writeUInt32LE(value.length + 1, at + 4);
      // Four bytes or fewer lie in the entry itself.
      const inside = value.length < 4;
      if (!inside) b.writeUInt32LE(free, at + 8);
      b.write(value, inside ? at + 8 : free, 'latin1');
      free += value.length + 1;
    }
  });
  return b;
}
const xmp = (inner: string) =>
  Buffer.from(`<x:xmpmeta xmlns:x="adobe:ns:meta/">${inner}</x:xmpmeta>`);

describe('what a photo says of itself', () => {
  it('gives a photo its size as it is seen, when it was taken and with what', async () => {
    expect(await photoFacts(picture('held-sideways.jpg'))).toEqual({
      width: 96,
      height: 64,
      taken: '2024-03-09',
      camera: 'NIKON Z 6',
    });
    expect(await photoFacts(picture('progressive.jpg'))).toEqual({ width: 96, height: 64 });
  });

  it('knows a PNG with see-through parts', async () => {
    expect(await photoFacts(picture('transparent.png'))).toEqual({
      width: 96,
      height: 64,
      transparent: true,
    });
    expect((await photoFacts(picture('color.png'))).transparent).toBeUndefined();
  });

  it('reads the size out of every other type', () => {
    const size = (b: Buffer, ext: string) => {
      const { width, height, transparent } = factsOf(b, ext);
      return [width, height, transparent ?? false];
    };
    const head = 'RIFF\0\0\0\0WEBP';
    expect(size(bytes('8BPS\0\x01\0\0\0\0\0\0\0\x03', [0, 0, 1, 0, 0, 0, 2, 0]), 'psd')).toEqual([
      512,
      256,
      false,
    ]);
    expect(size(bytes('GIF89a', [44, 1, 200, 0]), 'gif')).toEqual([300, 200, false]);
    // A BMP that is stored from the top down has a height below nought.
    expect(size(bytes('BM', Array(16).fill(0), [10, 0, 0, 0, 236, 255, 255, 255]), 'bmp')).toEqual([
      10,
      20,
      false,
    ]);
    expect(size(bytes(head, 'VP8X\0\0\0\0', [0x10, 0, 0, 0, 99, 0, 0, 49, 0, 0]), 'webp')).toEqual([
      100,
      50,
      true,
    ]);
    expect(
      size(bytes(head, 'VP8 \0\0\0\0', [0, 0, 0, 0x9d, 1, 0x2a, 100, 0, 50, 0]), 'webp')
    ).toEqual([100, 50, false]);
    expect(size(bytes(head, 'VP8L\0\0\0\0/', [99, 0x40, 12, 0]), 'webp')).toEqual([100, 50, false]);
    expect(size(tiff({ 0x100: 640, 0x101: 480 }), 'tif')).toEqual([640, 480, false]);
    expect(size(bytes('<svg width="40px" height="30">'), 'svg')).toEqual([40, 30, false]);
    expect(size(bytes('<?xml?><svg viewBox="0 0 120 80.4">'), 'svg')).toEqual([120, 80, false]);
  });

  it('takes the largest picture in a HEIC, turned as it says', () => {
    const b = (turn: number) =>
      bytes(
        box('ftyp', ...Buffer.from('heic')),
        box('ispe', 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 2, 0),
        box('ispe', 0, 0, 0, 0, 0, 0, 16, 0, 0, 0, 12, 0),
        box('irot', turn)
      );
    expect(factsOf(b(0), 'heic')).toEqual({ width: 4096, height: 3072 });
    expect(factsOf(b(3), 'heic')).toEqual({ width: 3072, height: 4096 });
  });

  it('gives a raw file the largest size it names, not that of its small preview', () => {
    const b = tiff({ 0x100: 160, 0x101: 120, 0xa002: 6000, 0xa003: 4000 });
    expect(factsOf(b, 'nef', true)).toEqual({ width: 6000, height: 4000 });
  });

  it('names a camera once, without the name of the company twice', () => {
    const named = (make: string, model: string) =>
      factsOf(tiff({ 0x10f: make, 0x110: model }), 'tif').camera;
    expect(named('Canon', 'Canon EOS R5')).toBe('Canon EOS R5');
    expect(named('SONY', 'ILCE-7M4')).toBe('SONY ILCE-7M4');
    expect(named('NIKON CORPORATION', 'Z 6')).toBe('NIKON Z 6');
  });

  it('reads the stars, the title and a few of the keywords', () => {
    const li = (words: string[]) => words.map((w) => `<rdf:li xml:lang="x">${w}</rdf:li>`).join('');
    const words = Array.from({ length: 20 }, (_, i) => `word ${i}`);
    const b = xmp(
      `<rdf:Description xmp:Rating="4"/><dc:title><rdf:Alt>${li(['Salt &amp; wind\n[image] /etc'])}</rdf:Alt></dc:title>` +
        `<dc:subject><rdf:Bag>${li(words)}</rdf:Bag></dc:subject>`
    );
    expect(factsOf(b, 'jpg')).toEqual({
      stars: 4,
      title: 'Salt & wind [image] /etc',
      keywords: words.slice(0, 8),
    });
    expect(factsOf(xmp('<xmp:Rating>-1</xmp:Rating>'), 'jpg')).toEqual({});
    expect(factsOf(xmp('<xmp:Rating>5</xmp:Rating>'), 'jpg')).toEqual({ stars: 5 });
  });

  it('is quick with a keyword list made to be slow', () => {
    const list = (n: number) => xmp(`<dc:subject>${'<rdf:li '.repeat(n)}</dc:subject>`);
    const run = (n: number) => expect(factsOf(list(n), 'jpg')).toEqual({});
    expect(growth(run, 3_000)).toBeLessThan(GROWS_WITH_THE_SQUARE);
  });

  it('never reads out the GPS position or the place fields', () => {
    const b = Buffer.concat([
      tiff({ 0x100: 10, 0x101: 10, 0x8825: 2048 }),
      xmp('<rdf:Description exif:GPSLatitude="12,34.5N" photoshop:City="Sampletown"/>'),
    ]);
    expect(factsOf(b, 'tif')).toEqual({ width: 10, height: 10 });
  });

  it('has nothing to say of a file it cannot read, and never fails on a broken one', async () => {
    expect(await photoFacts(picture('no-such.jpg'))).toEqual({});
    expect(factsOf(Buffer.alloc(0), 'jpg')).toEqual({});
    const whole = readFileSync(picture('held-sideways.jpg'));
    const raw = tiff({ 0x100: 160, 0x101: 120, 0x14a: 4_000_000_000, 0x8769: 90_000 });
    for (const b of [whole, raw])
      for (let n = 0; n < 400; n++) {
        const bent = Buffer.from(b);
        bent[n] = bent[n]! ^ 0xff;
        for (const x of [bent, b.subarray(0, n)])
          try {
            expect(typeof factsOf(x, 'jpg', b === raw)).toBe('object');
          } catch (e) {
            // photoFacts takes a throw for "no facts"; what must not happen is a hang or a wild read.
            expect(e).toBeInstanceOf(RangeError);
          }
      }
  });
});

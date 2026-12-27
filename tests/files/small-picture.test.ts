import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { decode } from 'jpeg-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drawSheet, TILE } from '../../src/files/sheet.js';
import { decodeSmallJpeg, type SmallPicture } from '../../src/files/small-jpeg.js';
import { smallPicture, upright } from '../../src/files/small-picture.js';

const at = (name: string) =>
  fileURLToPath(new URL(`../fixtures/pictures/${name}`, import.meta.url));
let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'em-small-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A gray PNG of one bit a pixel, holding `rows`. */
function onePixelBits(width: number, height: number, rows: Buffer): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 1;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Every fixture is the same picture, 96 by 64: these four colours in its quarters. */
const COLORS = [
  [200, 40, 40],
  [40, 160, 60],
  [40, 60, 190],
  [220, 200, 60],
];
const grey = (c: number[]) => {
  const v = 0.299 * c[0]! + 0.587 * c[1]! + 0.114 * c[2]!;
  return [v, v, v];
};
/** The middle of each quarter. */
const quarters = (p: SmallPicture) =>
  [0.25, 0.75].flatMap((y) =>
    [0.25, 0.75].map((x) => {
      const i = (Math.floor(y * p.height) * p.width + Math.floor(x * p.width)) * 3;
      return [...p.data.subarray(i, i + 3)];
    })
  );
function expectColors(p: SmallPicture | undefined, colors: number[][], off = 12) {
  expect(p).toBeDefined();
  quarters(p!).forEach((q, i) =>
    q.forEach((v, c) =>
      expect(Math.abs(v - colors[i]![c]!), `quarter ${i + 1}: ${q}`).toBeLessThanOrEqual(off)
    )
  );
}

describe('a JPEG at an eighth of its size', () => {
  it.each(['baseline.jpg', 'full-color.jpg', 'progressive.jpg', 'restarts.jpg', 'cmyk.jpg'])(
    'reads %s',
    (name) => {
      const p = decodeSmallJpeg(readFileSync(at(name)))!;
      expect([p.width, p.height]).toEqual([12, 8]);
      expectColors(p, COLORS);
    }
  );

  it('reads a grey one', () => {
    expectColors(decodeSmallJpeg(readFileSync(at('grey.jpg'))), COLORS.map(grey));
  });

  it('comes to an end with any broken file', () => {
    for (const name of ['baseline.jpg', 'progressive.jpg', 'restarts.jpg']) {
      const whole = readFileSync(at(name));
      for (let n = 0; n < whole.length; n += 7) {
        const cut = () => decodeSmallJpeg(whole.subarray(0, n));
        const bent = Buffer.from(whole);
        bent[n] = bent[n]! ^ 0xff;
        for (const read of [cut, () => decodeSmallJpeg(bent)]) {
          let p: SmallPicture | undefined;
          try {
            p = read();
          } catch {
            // The caller takes a throw for "no small picture".
          }
          if (p) expect(p.data).toHaveLength(p.width * p.height * 3);
        }
      }
    }
  });
});

describe('a small picture of a file', () => {
  it.each(['baseline.jpg', 'progressive.jpg', 'held-sideways.jpg', 'color.png', 'palette.png'])(
    'shows %s the right way up, small and at its own size',
    async (name) => {
      const small = await smallPicture(at(name), 12);
      expect([small!.width, small!.height]).toEqual([12, 8]);
      expectColors(small, COLORS);
      const own = await smallPicture(at(name), 200);
      expect([own!.width, own!.height]).toEqual([96, 64]);
      expectColors(own, COLORS);
    }
  );

  it('reads a PNG of one bit and one of sixteen', async () => {
    const [black, white] = [
      [0, 0, 0],
      [255, 255, 255],
    ];
    const lit = COLORS.map((c) => (grey(c)[0]! > 110 ? white : black));
    expectColors(await smallPicture(at('one-bit.png'), 48), lit);
    expectColors(await smallPicture(at('sixteen-bit.png'), 48), COLORS.map(grey));
  });

  it('shows see-through parts on a light ground', async () => {
    const [first, ...rest] = quarters((await smallPicture(at('transparent.png'), 96))!);
    expect([170, 205]).toContain(first![0]);
    expect(new Set(first).size).toBe(1);
    expect(rest).toEqual(COLORS.slice(1));
  });

  it('shows the JPEG that a raw or layered file carries, the one that suits best', async () => {
    const inside = join(dir, 'layers.psd');
    writeFileSync(
      inside,
      Buffer.concat([
        Buffer.from('8BPS and so on'),
        readFileSync(at('baseline.jpg')),
        Buffer.alloc(99),
      ])
    );
    expectColors(await smallPicture(inside, 12), COLORS);
  });

  it('has none for a type it cannot read, a broken file or a missing one', async () => {
    const file = (name: string, data: string | Buffer) => {
      writeFileSync(join(dir, name), data);
      return join(dir, name);
    };
    const png = readFileSync(at('color.png'));
    // A picture that says it is far larger than what is in the file.
    const huge = Buffer.from(png);
    huge.writeUInt32BE(60_000, 16);
    huge.writeUInt32BE(60_000, 20);
    // One bit a pixel: small as a file and in bytes, and far more pixels than may be drawn.
    const line = (width: number, height: number) =>
      onePixelBits(width, height, Buffer.alloc((Math.ceil(width / 8) + 1) * height));
    for (const path of [
      file('a.webp', 'RIFF'),
      file('b.jpg', 'no picture'),
      file('c.png', png.subarray(0, 60)),
      file('d.png', huge),
      file('wide.png', line(65_536, 1)),
      file('large.png', line(20_000, 5_001)),
      file('tall.png', line(1, 65_536)),
      file('e.cr2', 'II*\0'),
      file('f.jpg', ''),
      join(dir, 'missing.jpg'),
    ])
      expect(await smallPicture(path, 100), path).toBeUndefined();
    expect(await smallPicture(file('wide-ok.png', line(65_535, 1)), 100)).toBeDefined();
    expect(await smallPicture(file('tall-ok.png', line(1, 65_535)), 100)).toBeDefined();
  });

  it('is turned the way each of the eight ways to hold a camera asks for', () => {
    // 1 2 3 over 4 5 6, as it should be seen; and how a camera stores that for each way of holding it.
    const stored: Record<number, number[][]> = {
      1: [
        [1, 2, 3],
        [4, 5, 6],
      ],
      2: [
        [3, 2, 1],
        [6, 5, 4],
      ],
      3: [
        [6, 5, 4],
        [3, 2, 1],
      ],
      4: [
        [4, 5, 6],
        [1, 2, 3],
      ],
      5: [
        [1, 4],
        [2, 5],
        [3, 6],
      ],
      6: [
        [3, 6],
        [2, 5],
        [1, 4],
      ],
      7: [
        [6, 3],
        [5, 2],
        [4, 1],
      ],
      8: [
        [4, 1],
        [5, 2],
        [6, 3],
      ],
    };
    for (const [held, rows] of Object.entries(stored)) {
      const p = upright(
        {
          width: rows[0]!.length,
          height: rows.length,
          data: Uint8Array.from(rows.flat().flatMap((v) => [v, v, v])),
        },
        Number(held)
      );
      expect([p.width, p.height], held).toEqual([3, 2]);
      expect(
        [...p.data].filter((_, i) => i % 3 === 0),
        held
      ).toEqual([1, 2, 3, 4, 5, 6]);
    }
  });
});

describe('the sheet', () => {
  it('puts each photo in its place, and keeps a place for one that is missing', () => {
    const plain = (v: number[]): SmallPicture => ({
      width: TILE,
      height: 100,
      data: Uint8Array.from(Array.from({ length: TILE * 100 }, () => v).flat()),
    });
    const s = drawSheet([plain([200, 30, 30]), undefined, plain([30, 30, 200])]);
    const seen = decode(s.data, { useTArray: true });
    expect([seen.width, seen.height]).toEqual([s.width, s.height]);
    const middle = (i: number) => {
      const o = ((8 + TILE / 2) * seen.width + 8 + i * (TILE + 8) + TILE / 2) * 4;
      return [...seen.data.subarray(o, o + 3)];
    };
    expect(middle(0)[0]).toBeGreaterThan(180);
    expect(new Set(middle(1)).size).toBe(1);
    expect(middle(2)[2]).toBeGreaterThan(180);
  });
});

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script, no types
import * as script from '../scripts/icons.mjs';

const { mergeIcns, mergeIco, readIcns, readIco, SMALL_UP_TO } = script as {
  mergeIcns: (large: Buffer, small: Buffer) => Buffer;
  mergeIco: (large: Buffer, small: Buffer) => Buffer;
  readIcns: (file: Buffer) => { type: string; bytes: Buffer }[];
  readIco: (file: Buffer) => { size: number; data: Buffer }[];
  SMALL_UP_TO: number;
};

const folder = fileURLToPath(new URL('../src-tauri/icons/', import.meta.url));
const icon = (name: string) => readFileSync(folder + name);

/** One pixel, as [red, green, blue, alpha], of a PNG with 8 bits a channel and no interlacing. */
function pixel(png: Buffer, x: number, y: number): number[] {
  expect([...png.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0]);
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT')
      parts.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  const rows = inflateSync(Buffer.concat(parts));
  const stride = png.readUInt32BE(16) * 4;
  let above = Buffer.alloc(stride);
  for (let row = 0; ; row++) {
    const start = row * (stride + 1);
    const line = Buffer.from(rows.subarray(start + 1, start + 1 + stride));
    for (let i = 0; i < stride; i++) {
      const a = i < 4 ? 0 : line[i - 4];
      const b = above[i];
      const c = i < 4 ? 0 : above[i - 4];
      const [pa, pb, pc] = [Math.abs(b - c), Math.abs(a - c), Math.abs(a + b - 2 * c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      line[i] += [0, a, b, (a + b) >> 1, paeth][rows[start]];
    }
    if (row === y) return [...line.subarray(x * 4, x * 4 + 4)];
    above = line;
  }
}

/** An .ico whose picture of each size is that many bytes of `fill`. */
function ico(sizes: number[], fill: number): Buffer {
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let offset = head.length;
  sizes.forEach((size, i) => {
    head[6 + 16 * i] = size % 256;
    head.writeUInt32LE(size + fill, 14 + 16 * i);
    head.writeUInt32LE(offset, 18 + 16 * i);
    offset += size + fill;
  });
  return Buffer.concat([head, ...sizes.map((size) => Buffer.alloc(size + fill, fill))]);
}

function icns(types: string[], fill: number): Buffer {
  const entries = types.map((type) => {
    const entry = Buffer.alloc(8 + fill, fill);
    entry.write(type, 0, 'latin1');
    entry.writeUInt32BE(entry.length, 4);
    return entry;
  });
  const head = Buffer.from('icns0000', 'latin1');
  head.writeUInt32BE(8 + entries.reduce((n, e) => n + e.length, 0), 4);
  return Buffer.concat([head, ...entries]);
}

describe('the app icon set', () => {
  it('takes the small drawing for the small pictures of icon.ico and keeps the rest', () => {
    const merged = readIco(mergeIco(ico([16, 32, 64, 256], 1), ico([256, 64, 32, 16], 2)));
    expect(merged.map((p) => [p.size, p.data[0], p.data.length])).toEqual([
      [16, 2, 18],
      [32, 2, 34],
      [64, 2, 66],
      [256, 1, 257],
    ]);
  });

  it('takes the small drawing for the small entries of icon.icns and keeps the length right', () => {
    const merged = mergeIcns(icns(['ic12', 'ic09', 'il32'], 1), icns(['il32', 'ic09', 'ic12'], 2));
    expect(merged.readUInt32BE(4)).toBe(merged.length);
    expect(readIcns(merged).map((e) => [e.type, e.bytes[8]])).toEqual([
      ['ic12', 2],
      ['ic09', 1],
      ['il32', 2],
    ]);
  });

  it('has a picture for the menu bar of a Mac that is only a shape', () => {
    const png = readFileSync(fileURLToPath(new URL('../src-tauri/menu-bar-icon.png', import.meta.url)));
    // Drawn 22 points high, so 44 pixels on a sharp screen.
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([44, 44]);
    expect(pixel(png, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(pixel(png, 17, 20)).toEqual([0, 0, 0, 255]);
  });

  it('refuses a small set that lacks a size', () => {
    expect(() => mergeIco(ico([16, 256], 1), ico([256], 2))).toThrow(/16 px/);
    expect(() => mergeIcns(icns(['ic11'], 1), icns(['ic09'], 2))).toThrow(/ic11/);
  });

  it('was built by the script: the small pictures show the small drawing', () => {
    const inIco = readIco(icon('icon.ico'));
    // The order that `tauri icon` writes.
    expect(inIco.map((p) => p.size)).toEqual([16, 24, 32, 48, 64, 256]);
    const pictures = [
      ...inIco.map((p): [string, Buffer] => [`icon.ico ${p.size}`, p.data]),
      ...readdirSync(folder)
        .filter((f) => f.endsWith('.png'))
        .map((f): [string, Buffer] => [f, icon(f)]),
    ];
    const shown = pictures.map(([name, png]) => {
      const size = png.readUInt32BE(16);
      // The ring of the small drawing sits further out: here it is dark green, and the other one is still light.
      const red = pixel(png, Math.floor((35.5 / 128) * size), Math.floor((33.5 / 128) * size))[0];
      return { name, size, drawing: red < 156 ? 'small' : 'large' };
    });
    for (const s of shown)
      expect(s.drawing, `${s.name}: run \`npm run icons\`, not \`tauri icon\``).toBe(
        s.size <= SMALL_UP_TO ? 'small' : 'large',
      );
    // Both sides of the limit are in the set.
    const sizes = shown.map((s) => s.size);
    expect(sizes).toEqual(expect.arrayContaining([30, 44, 50, 71, 89, 107]));
    expect(SMALL_UP_TO).toBe(71);
    const mac = new Map(readIcns(icon('icon.icns')).map((e) => [e.type, e.bytes.subarray(8)]));
    expect(mac.get('ic12')?.equals(icon('64x64.png'))).toBe(true);
    expect(mac.get('ic11')?.equals(icon('32x32.png'))).toBe(true);
  });

  it('goes into the installers with every size that Linux asks for', () => {
    const config = readFileSync(
      fileURLToPath(new URL('../src-tauri/tauri.conf.json', import.meta.url)),
      'utf8',
    );
    const listed = (JSON.parse(config) as { bundle: { icon: string[] } }).bundle.icon;
    const pngs = listed.filter((f) => f.endsWith('.png')).map((f) => icon(f.replace('icons/', '')));
    expect(pngs.map((png) => png.readUInt32BE(16))).toEqual([32, 64, 128, 256]);
    expect(listed.filter((f) => !f.endsWith('.png'))).toEqual(['icons/icon.icns', 'icons/icon.ico']);
  });
});

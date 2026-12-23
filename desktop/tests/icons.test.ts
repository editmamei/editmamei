import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

const icon = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../src-tauri/icons/${name}`, import.meta.url)));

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

  it('refuses a small set that lacks a size', () => {
    expect(() => mergeIco(ico([16, 256], 1), ico([256], 2))).toThrow(/16 px/);
    expect(() => mergeIcns(icns(['ic11'], 1), icns(['ic09'], 2))).toThrow(/ic11/);
  });

  it('was built by the script: the small pictures match across the files', () => {
    const pictures = new Map(readIco(icon('icon.ico')).map((p) => [p.size, p.data]));
    expect([...pictures.keys()].sort((a, b) => a - b)).toEqual([16, 24, 32, 48, 64, 256]);
    expect(SMALL_UP_TO).toBeGreaterThanOrEqual(64);
    const mac = new Map(readIcns(icon('icon.icns')).map((e) => [e.type, e.bytes.subarray(8)]));
    expect(mac.get('ic12')?.equals(icon('64x64.png'))).toBe(true);
    expect(mac.get('ic11')?.equals(icon('32x32.png'))).toBe(true);
  });
});

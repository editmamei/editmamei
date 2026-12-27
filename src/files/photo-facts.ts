/**
 * What a picture file says of itself: its size in pixels, when and with what it was taken, its stars and its keywords.
 * Only the beginning of the file is read, and the picture is not decoded. Its GPS position and place fields are never read out;
 * a title or a keyword is given as the person wrote it.
 *
 * The files are anyone's, so every offset is checked, and text out of one is cut short and kept on one line.
 */
import { open } from 'node:fs/promises';
import { parseTiff, readIfd, type TagValue } from '../utils/exif-reader.js';
import { extOf, isRaw } from './kinds.js';

export interface PhotoFacts {
  /** As the picture is seen: turned the way the camera was held. */
  width?: number;
  height?: number;
  /** YYYY-MM-DD, by the camera's own clock. */
  taken?: string;
  camera?: string;
  /** 1 to 5, as photo apps rate a photo. */
  stars?: number;
  title?: string;
  keywords?: string[];
  /** It has see-through parts, or room for them. */
  transparent?: boolean;
}

const HEAD = 256 * 1024;
const MAX_KEYWORDS = 8;
/** How much of one list of titles or keywords is looked through. */
const MAX_LIST = 64 * 1024;

/** One line of plain text, cut short. */
export function plain(text: string, most: number): string {
  const line = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
}

export async function readHead(path: string, bytes = HEAD): Promise<Buffer> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    let got = 0;
    while (got < bytes) {
      const { bytesRead } = await file.read(buffer, got, bytes - got, got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    return buffer.subarray(0, got);
  } finally {
    await file.close();
  }
}

/** Never throws: a file that cannot be read, or is not what its name says, has no facts. */
export async function photoFacts(path: string): Promise<PhotoFacts> {
  try {
    return factsOf(await readHead(path), extOf(path), isRaw(path));
  } catch {
    return {};
  }
}

export function factsOf(head: Buffer, ext: string, raw = false): PhotoFacts {
  const facts: PhotoFacts = {};
  const tiffs = tiffsIn(head);
  let held: number | undefined;
  for (const t of tiffs) {
    held ??= orientation(t);
    facts.camera ??= camera(t);
    facts.taken ??= taken(t);
  }
  const size = raw ? rawSize(head, tiffs) : (sizeOf(head) ?? (ext === 'svg' ? svgSize(head) : {}));
  if (size?.width && size.height) {
    // HEIC and AVIF say in the picture's own box how it is turned, and `sizeOf` has read that.
    const turned = held !== undefined && held >= 5 && held <= 8 && !isBoxed(head);
    facts.width = turned ? size.height : size.width;
    facts.height = turned ? size.width : size.height;
  }
  if (size?.transparent) facts.transparent = true;
  return Object.assign(facts, xmpFacts(head));
}

// ── Sizes ───────────────────────────────────────────────────────────────────

interface Size {
  width?: number;
  height?: number;
  transparent?: boolean;
}

const isBoxed = (b: Buffer) => b.length > 12 && b.toString('latin1', 4, 8) === 'ftyp';

function sizeOf(b: Buffer): Size | undefined {
  if (b.length < 30) return undefined;
  const word = (at: number, n = 4) => b.toString('latin1', at, at + n);
  if (b[0] === 0xff && b[1] === 0xd8) return jpegSize(b);
  if (b.readUInt32BE(0) === 0x89504e47) {
    const kind = b[25];
    const seeThrough = kind === 4 || kind === 6 || b.subarray(33, 4096).includes('tRNS');
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), transparent: seeThrough };
  }
  if (word(0) === '8BPS') return { width: b.readUInt32BE(18), height: b.readUInt32BE(14) };
  if (word(0, 3) === 'GIF') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (word(0, 2) === 'BM') return { width: b.readInt32LE(18), height: Math.abs(b.readInt32LE(22)) };
  if (word(0) === 'RIFF' && word(8) === 'WEBP') return webpSize(b, word(12));
  if (isBoxed(b)) return boxedSize(b);
  const tiff = parseTiff(b);
  if (tiff) return { width: number(tiff.ifd0.get(0x100)), height: number(tiff.ifd0.get(0x101)) };
  return undefined;
}

export function jpegSize(b: Buffer): Size | undefined {
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return undefined;
    const marker = b[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    // SOF0 to SOF15, but for the tables that share the range.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { width: b.readUInt16BE(at + 7), height: b.readUInt16BE(at + 5) };
    if (marker === 0xda || marker === 0xd9) return undefined;
    at += 2 + b.readUInt16BE(at + 2);
  }
  return undefined;
}

function webpSize(b: Buffer, kind: string): Size | undefined {
  if (kind === 'VP8X')
    return {
      width: b.readUIntLE(24, 3) + 1,
      height: b.readUIntLE(27, 3) + 1,
      transparent: (b[20] & 0x10) !== 0,
    };
  if (kind === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
      transparent: ((bits >>> 28) & 1) === 1,
    };
  }
  if (kind === 'VP8 ')
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  return undefined;
}

/** HEIC and AVIF: the largest picture named in it, turned as its `irot` says. */
function boxedSize(b: Buffer): Size | undefined {
  let best: { width: number; height: number } | undefined;
  for (let at = b.indexOf('ispe'); at >= 0 && at + 16 <= b.length; at = b.indexOf('ispe', at + 4)) {
    const [width, height] = [b.readUInt32BE(at + 8), b.readUInt32BE(at + 12)];
    if (width < 65536 && height < 65536 && (!best || width * height > best.width * best.height))
      best = { width, height };
  }
  if (!best) return undefined;
  const turn = b.indexOf('irot');
  const sideways = turn >= 0 && turn + 4 < b.length && (b[turn + 4] & 1) === 1;
  return sideways ? { width: best.height, height: best.width } : best;
}

function svgSize(b: Buffer): Size {
  const tag = /<svg\b[^>]*>/i.exec(b.toString('utf8', 0, 16 * 1024))?.[0];
  if (!tag) return {};
  const side = (name: string) =>
    Number(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(?:px)?\\s*["']`, 'i').exec(tag)?.[1]);
  const box = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
  const [w, h] = [side('width') || Number(box?.[1]), side('height') || Number(box?.[2])];
  return { width: Math.round(w) || undefined, height: Math.round(h) || undefined };
}

/** A raw file's first directory is often about its small preview, so the largest size it gives is taken. */
function rawSize(b: Buffer, tiffs: Tiff[]): Size {
  let best: Size & { area: number } = { area: 0 };
  const take = (w?: number, h?: number) => {
    if (w && h && w * h > best.area) best = { width: w, height: h, area: w * h };
  };
  for (const t of tiffs) {
    take(number(t.ifd0.get(0x100)), number(t.ifd0.get(0x101)));
    take(number(t.exif.get(0xa002)), number(t.exif.get(0xa003)));
    take(number(t.ifd0.get(0xa002)), number(t.ifd0.get(0xa003)));
    const subs = t.ifd0.get(0x14a)?.value;
    for (const at of (Array.isArray(subs) ? subs : [subs]).slice(0, 8)) {
      if (typeof at !== 'number' || at >= t.bytes.length) continue;
      const sub = readIfd(t.bytes, at, b.readUInt16BE(t.at) === 0x4949);
      take(number(sub.get(0x100)), number(sub.get(0x101)));
    }
  }
  return best;
}

// ── When and with what ──────────────────────────────────────────────────────

interface Tiff {
  at: number;
  bytes: Buffer;
  ifd0: Map<number, TagValue>;
  exif: Map<number, TagValue>;
}

/** Each place the head holds camera data: the file itself, a JPEG's Exif part, or a part inside a HEIC, CR3 or RAF. */
function tiffsIn(b: Buffer): Tiff[] {
  const out: Tiff[] = [];
  const at = (from: number) => {
    const bytes = b.subarray(from);
    const t = parseTiff(bytes);
    if (t && t.ifd0.size) out.push({ at: from, bytes, ifd0: t.ifd0, exif: t.exif });
  };
  at(0);
  if (out.length) return out;
  for (const mark of ['II*\0', 'MM\0*'])
    for (let i = b.indexOf(mark, 0, 'latin1'), n = 0; i >= 0 && n < 6; n++) {
      at(i);
      i = b.indexOf(mark, i + 4, 'latin1');
    }
  return out.sort((x, y) => x.at - y.at);
}

function number(tag: TagValue | undefined): number | undefined {
  const v = Array.isArray(tag?.value) ? (tag.value as unknown[])[0] : tag?.value;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

function text(tag: TagValue | undefined, most: number): string | undefined {
  return typeof tag?.value === 'string' ? plain(tag.value, most) || undefined : undefined;
}

const orientation = (t: Tiff) => number(t.ifd0.get(0x112));

function camera(t: Tiff): string | undefined {
  const model = text(t.ifd0.get(0x110), 40);
  const make = text(t.ifd0.get(0x10f), 40)?.replace(
    /\s+(?:corporation|imaging corp\.?|co\.?,? ?ltd\.?)$/i,
    ''
  );
  if (!model || !make) return model;
  return model.toLowerCase().startsWith(make.split(' ')[0].toLowerCase())
    ? model
    : plain(`${make} ${model}`, 40);
}

function taken(t: Tiff): string | undefined {
  const said = text(t.exif.get(0x9003) ?? t.ifd0.get(0x9003), 40);
  const [, y, m, d] = /^(\d{4})[:-](\d\d)[:-](\d\d)/.exec(said ?? '') ?? [];
  return y && y > '1900' && m >= '01' && m <= '12' && d >= '01' && d <= '31'
    ? `${y}-${m}-${d}`
    : undefined;
}

// ── What the person said of it ──────────────────────────────────────────────

function xmpFacts(b: Buffer): Pick<PhotoFacts, 'stars' | 'title' | 'keywords'> {
  const from = b.indexOf('<x:xmpmeta');
  if (from < 0) return {};
  const end = b.indexOf('</x:xmpmeta>', from);
  const xmp = b.toString('utf8', from, end < 0 ? b.length : end);
  const items = (name: string) => {
    const open = xmp.indexOf(`<dc:${name}`);
    const close = open < 0 ? -1 : xmp.indexOf(`</dc:${name}>`, open);
    if (close < 0) return [];
    // Both limits keep a file made to be slow to read from holding up the rest.
    const said = xmp.slice(open, Math.min(close, open + MAX_LIST));
    return [...said.matchAll(/<rdf:li[^>]{0,200}>([^<]*)<\/rdf:li>/g)]
      .map((m) => plain(unescaped(m[1]), 40))
      .filter(Boolean);
  };
  const stars = Number(/xmp:Rating(?:="|>)\s*([1-5])\b/.exec(xmp)?.[1]);
  const title = items('title')[0];
  const keywords = items('subject').slice(0, MAX_KEYWORDS);
  return {
    ...(stars ? { stars } : {}),
    ...(title ? { title } : {}),
    ...(keywords.length ? { keywords } : {}),
  };
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescaped = (s: string) =>
  s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w+));/gi, (all, dec, hex, name) => {
    if (name) return NAMED[name] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

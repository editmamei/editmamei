// Builds src-tauri/icons from two drawings: app-icon.png, and app-icon-small.png for sizes where the
// engraved lines of the first would blur into gray.
//
//   npm run icons
//
// `tauri icon` makes a whole set from one picture, so it runs once for each. The small pictures of the
// second set then replace those of the first, one by one inside icon.ico and icon.icns too.
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tauriDir = join(desktop, 'src-tauri');
const target = join(tauriDir, 'icons');

/** The largest icon, in pixels, that takes the small drawing: the mark in it is under 60 px. */
export const SMALL_UP_TO = 71;

/** The icns entries that hold a picture of SMALL_UP_TO or less: 16, 32, 16@2x and 32@2x. */
const SMALL_ICNS = new Set(['is32', 's8mk', 'il32', 'l8mk', 'ic11', 'ic12']);

const pngWidth = (png) => png.readUInt32BE(16);

/** The pictures in an .ico, in order: the 16-byte entry and the bytes it points at. */
export function readIco(file) {
  return Array.from({ length: file.readUInt16LE(4) }, (_, i) => {
    const entry = Buffer.from(file.subarray(6 + 16 * i, 22 + 16 * i));
    const start = entry.readUInt32LE(12);
    return {
      size: entry[0] || 256,
      entry,
      data: file.subarray(start, start + entry.readUInt32LE(8)),
    };
  });
}

/** `large` with every picture up to SMALL_UP_TO taken from `small`. */
export function mergeIco(large, small) {
  const replacement = new Map(readIco(small).map((p) => [p.size, p]));
  const pictures = readIco(large).map((p) => {
    if (p.size > SMALL_UP_TO) return p;
    const found = replacement.get(p.size);
    if (!found) throw new Error(`the small set has no ${p.size} px picture for icon.ico`);
    return found;
  });
  let offset = 6 + 16 * pictures.length;
  for (const p of pictures) {
    p.entry.writeUInt32LE(p.data.length, 8);
    p.entry.writeUInt32LE(offset, 12);
    offset += p.data.length;
  }
  return Buffer.concat([
    large.subarray(0, 6),
    ...pictures.map((p) => p.entry),
    ...pictures.map((p) => p.data),
  ]);
}

/** The entries of an .icns: four letters, a length that counts its own 8-byte header, and the bytes. */
export function readIcns(file) {
  const entries = [];
  for (let at = 8; at < file.length; at += file.readUInt32BE(at + 4)) {
    entries.push({
      type: file.toString('latin1', at, at + 4),
      bytes: file.subarray(at, at + file.readUInt32BE(at + 4)),
    });
  }
  return entries;
}

/** `large` with the entries in SMALL_ICNS taken from `small`. */
export function mergeIcns(large, small) {
  const replacement = new Map(readIcns(small).map((e) => [e.type, e.bytes]));
  const entries = readIcns(large).map((e) => {
    if (!SMALL_ICNS.has(e.type)) return e.bytes;
    const found = replacement.get(e.type);
    if (!found) throw new Error(`the small set has no ${e.type} entry for icon.icns`);
    return found;
  });
  const header = Buffer.from(large.subarray(0, 8));
  header.writeUInt32BE(8 + entries.reduce((n, e) => n + e.length, 0), 4);
  return Buffer.concat([header, ...entries]);
}

function build() {
  const work = mkdtempSync(join(tmpdir(), 'editmamei-icons-'));
  try {
    const cli = join(desktop, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
    const [large, small] = ['app-icon.png', 'app-icon-small.png'].map((name) => {
      const out = join(work, name);
      execFileSync(process.execPath, [cli, 'icon', join(tauriDir, name), '-o', out], {
        cwd: desktop,
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      return (file) => readFileSync(join(out, file));
    });
    // Only the files already in the set: `tauri icon` also makes phone icons, which the app doesn't use.
    const files = readdirSync(target).filter((file) => /\.(png|ico|icns)$/.test(file));
    const built = files.map((file) => {
      let bytes = large(file);
      if (file.endsWith('.ico')) bytes = mergeIco(bytes, small(file));
      else if (file.endsWith('.icns')) bytes = mergeIcns(bytes, small(file));
      else if (pngWidth(bytes) <= SMALL_UP_TO) bytes = small(file);
      return { file, bytes };
    });
    for (const { file, bytes } of built) writeFileSync(join(target, file), bytes);
    console.log(`wrote ${built.length} files in src-tauri/icons`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) build();

/**
 * saved_selection op=import in PhotoCraft: a grayscale mask file (white selected, black not, gray
 * partly) becomes a saved selection. The mask is scaled to the document, or to a layer's box, in
 * Node, so PhotoCraft only ever loads a mask the size of the document.
 */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import type { DecodedImage } from '../../detection/runtime.js';
import { decodePng, encodeGrayPng } from './image.js';
import { readActive } from './inspect.js';
import { layerState, pick } from './layers.js';
import { loadMask } from './select.js';
import { channels, select } from './steps.js';

/** The largest mask file read, in bytes. */
export const MAX_MASK_FILE_BYTES = 256 * 1024 * 1024;
/** The longest side of a mask image, in pixels (GIMP's load_mask has the same). */
export const MAX_MASK_SIDE_PX = 30_000;
/** The most pixels in a mask image. It is decoded to RGBA in memory: 64 MP is 256 MB. */
export const MAX_MASK_PIXELS = 64_000_000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A box in document pixels. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The PNG's size from its header, refusing a file that is no PNG or too large to decode. */
export function maskPngSize(buf: Buffer): { width: number; height: number } {
  if (
    buf.length < 33 ||
    !buf.subarray(0, 8).equals(PNG_SIGNATURE) ||
    buf.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    throw new PhotoCraftError('The mask file is not a PNG. Nothing was changed.', 'bad_input');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!width || !height) {
    throw new PhotoCraftError('The mask PNG has no pixels. Nothing was changed.', 'bad_input');
  }
  if (width > MAX_MASK_SIDE_PX || height > MAX_MASK_SIDE_PX || width * height > MAX_MASK_PIXELS) {
    throw new PhotoCraftError(
      `The mask is ${width}x${height}: at most ${MAX_MASK_SIDE_PX} px a side and ${MAX_MASK_PIXELS / 1_000_000} megapixels. Nothing was changed.`,
      'bad_input'
    );
  }
  return { width, height };
}

/** Each pixel's gray, over black where it is transparent (white = selected). */
export function maskGray(img: DecodedImage): Uint8Array {
  const out = new Uint8Array(img.width * img.height);
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const d = img.data;
    const luma = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
    out[i] = Math.round((luma * d[p + 3]) / 255);
  }
  return out;
}

/**
 * The mask scaled (bilinear) to `box` and placed on a document of `docWidth` x `docHeight`:
 * unselected outside the box, and the part of the box off the canvas dropped.
 */
export function placeMask(
  gray: Uint8Array,
  width: number,
  height: number,
  box: Box,
  docWidth: number,
  docHeight: number
): Uint8Array {
  const out = new Uint8Array(docWidth * docHeight);
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(docWidth, Math.ceil(box.x + box.width));
  const y1 = Math.min(docHeight, Math.ceil(box.y + box.height));
  const sx = width / box.width;
  const sy = height / box.height;
  const at = (x: number, y: number) => gray[y * width + x];
  for (let y = y0; y < y1; y++) {
    const v = Math.min(height - 1, Math.max(0, (y + 0.5 - box.y) * sy - 0.5));
    const vy = Math.floor(v);
    const vy1 = Math.min(height - 1, vy + 1);
    const fy = v - vy;
    for (let x = x0; x < x1; x++) {
      const u = Math.min(width - 1, Math.max(0, (x + 0.5 - box.x) * sx - 0.5));
      const ux = Math.floor(u);
      const ux1 = Math.min(width - 1, ux + 1);
      const fx = u - ux;
      const top = at(ux, vy) * (1 - fx) + at(ux1, vy) * fx;
      const bottom = at(ux, vy1) * (1 - fx) + at(ux1, vy1) * fx;
      out[y * docWidth + x] = Math.round(top * (1 - fy) + bottom * fy);
    }
  }
  return out;
}

/** Read the mask file: a PNG within the caps, as gray. */
export function readMaskFile(path: string): { gray: Uint8Array; width: number; height: number } {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    throw new PhotoCraftError(`No mask file at ${path}. Nothing was changed.`, 'bad_input');
  }
  if (size > MAX_MASK_FILE_BYTES) {
    throw new PhotoCraftError(
      `The mask file is over ${MAX_MASK_FILE_BYTES / 1024 / 1024} MB. Nothing was changed.`,
      'bad_input'
    );
  }
  const buf = readFileSync(path);
  const { width, height } = maskPngSize(buf);
  let img: DecodedImage;
  try {
    img = decodePng(buf);
  } catch (e) {
    throw new PhotoCraftError(
      `The mask PNG could not be read (${e instanceof Error ? e.message : String(e)}). Nothing was changed.`,
      'bad_input'
    );
  }
  if (img.width !== width || img.height !== height) {
    throw new PhotoCraftError('The mask PNG is damaged. Nothing was changed.', 'bad_input');
  }
  return { gray: maskGray(img), width, height };
}

let made = 0;

export interface Imported {
  name: string;
  replaced: boolean;
  /** How much of the document the mask selects, 0..1 (a half-gray pixel counts half). */
  fraction: number;
  /** Where the mask was placed, in document pixels. */
  box: Box;
}

/**
 * Import the mask at `path` as the saved selection `name` (replacing one of that name), scaled to
 * the document or to `layer`'s box. The current selection is left as it was.
 */
export async function importSelection(
  pc: PhotoCraftBackend,
  index: number,
  path: string,
  name: string,
  layer?: string
): Promise<Imported> {
  const doc = await pc.editing(index);
  const mask = readMaskFile(path);
  const d = await readActive(pc);
  const docWidth = Number(d.width ?? doc.width);
  const docHeight = Number(d.height ?? doc.height);
  let box: Box = { x: 0, y: 0, width: docWidth, height: docHeight };
  if (layer !== undefined) {
    const s = await layerState(pc);
    const l = pick(s.all, s.active, layer);
    const b = l.bounds;
    if (!b || !(b[2] > 0) || !(b[3] > 0)) {
      throw new PhotoCraftError(
        `${l.name} has no pixels to place the mask on. Nothing was changed.`,
        'bad_input'
      );
    }
    box = { x: b[0], y: b[1], width: b[2], height: b[3] };
  }
  const placed = placeMask(mask.gray, mask.width, mask.height, box, docWidth, docHeight);
  let sum = 0;
  for (const v of placed) sum += v;
  if (sum === 0) {
    throw new PhotoCraftError(
      'The mask selects nothing on this document (it is all black, or off the canvas). Nothing was changed.',
      'bad_input'
    );
  }
  const replaced = (d.channels?.alpha ?? []).some((c) => c.name === name);
  const hadSelection = Boolean(d.hasSelection);
  const keep = `editmamei-import-${process.pid}-${++made}`;
  const file = pc.writePath('.editmamei', `import-${process.pid}-${Date.now()}-${made}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, encodeGrayPng(placed, docWidth, docHeight));
  if (hadSelection) {
    // Storing the selection makes the new channel the edit target: put it back on the image.
    await pc.run('Keep selection', [channels.storeSelection(keep), channels.targetComposite()]);
  }
  let restored = false;
  try {
    await loadMask(pc, index, file, undefined);
    await pc.run('Import selection', [
      select.save(name, replaced),
      ...(hadSelection
        ? [channels.loadSelection(keep), channels.remove(keep)]
        : [select.deselect()]),
    ]);
    restored = true;
  } finally {
    rmSync(file, { force: true });
    if (!restored) {
      await pc
        .run(
          'Restore selection',
          hadSelection ? [channels.loadSelection(keep), channels.remove(keep)] : [select.deselect()]
        )
        .catch(() => undefined);
    }
  }
  return {
    name,
    replaced,
    fraction: Number((sum / (255 * placed.length)).toFixed(4)),
    box,
  };
}

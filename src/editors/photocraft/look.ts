/**
 * The look family's reads in PhotoCraft: histograms counted from the exact composite, the image
 * before and after its live edits, and the selection as pixels. None of it changes the document:
 * each read that needs a second image makes a throwaway document and closes it.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import type { DecodedImage } from '../../detection/runtime.js';
import { downscale, encodeGrayPng, exactComposite, jpegBase64 } from './image.js';
import { readActive } from './inspect.js';
import { flatten, type RawLayer } from './layers.js';
import { listSelections } from './selection.js';
import { file } from './steps.js';

export type Rect = { x: number; y: number; width: number; height: number };

export type Bins = Record<'luminance' | 'red' | 'green' | 'blue', number[]>;

/** The part of `r` inside a w by h image, as [x0, y0, x1, y1]; the whole image when no `r`. */
export function clipRect(
  r: Rect | undefined,
  w: number,
  h: number
): [number, number, number, number] {
  if (!r) return [0, 0, w, h];
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(w, Math.ceil(r.x + r.width));
  const y1 = Math.min(h, Math.ceil(r.y + r.height));
  if (x1 <= x0 || y1 <= y0) {
    throw new PhotoCraftError(
      `The region lies outside the ${w}×${h} image: there is nothing in it.`,
      'bad_input'
    );
  }
  return [x0, y0, x1, y1];
}

/**
 * The 256 counts of each channel, inside `region` and, with `mask`, where it is at least half
 * selected (as GIMP counts a soft selection). Luminance is 0.3 R + 0.59 G + 0.11 B on the encoded
 * values, Photoshop's weights. Fully transparent pixels are not counted.
 */
export function histogramBins(
  img: DecodedImage,
  o: { region?: Rect; mask?: Uint8Array } = {}
): Bins {
  const bins: Bins = {
    luminance: new Array(256).fill(0),
    red: new Array(256).fill(0),
    green: new Array(256).fill(0),
    blue: new Array(256).fill(0),
  };
  const [x0, y0, x1, y1] = clipRect(o.region, img.width, img.height);
  const d = img.data;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = y * img.width + x;
      if (o.mask && o.mask[i] < 128) continue;
      const p = i * 4;
      if (d[p + 3] === 0) continue;
      const r = d[p],
        g = d[p + 1],
        b = d[p + 2];
      bins.red[r]++;
      bins.green[g]++;
      bins.blue[b]++;
      bins.luminance[Math.min(255, Math.round(0.3 * r + 0.59 * g + 0.11 * b))]++;
    }
  }
  return bins;
}

/** Make a throwaway document with `make`, read it, close it, and put `index` back in front. */
export async function inThrowaway<T>(
  pc: PhotoCraftBackend,
  index: number,
  make: () => Promise<unknown>,
  read: (doc: number) => Promise<T>
): Promise<T> {
  const before = (await pc.session()).documents.length;
  const made = (await make()) as { document?: unknown } | undefined;
  let doc = typeof made?.document === 'number' ? made.document : undefined;
  if (doc === undefined) {
    // Only a document that wasn't there before is the working copy: it is changed and discarded.
    const s = await pc.session();
    const grew = s.documents.length > before;
    doc = grew && s.active !== null && s.active !== index ? s.active : undefined;
  }
  if (doc === undefined) {
    throw new PhotoCraftError('PhotoCraft made no working copy to read.', 'command_failed');
  }
  try {
    await pc.activate(doc);
    return await read(doc);
  } finally {
    const close = file.close(doc);
    await pc.command(close.id, close.params).catch(() => undefined);
    await pc.activate(index > doc ? index - 1 : index).catch(() => undefined);
  }
}

/**
 * The selection of document `index` (or the saved selection `name`) as one 0-255 value per
 * pixel, white where selected; null when nothing is selected. Read through Calculations into a
 * new document, so the document's own history and selection stay as they were.
 */
export async function selectionMask(
  pc: PhotoCraftBackend,
  index: number,
  name?: string
): Promise<{ mask: Uint8Array; width: number; height: number } | null> {
  await pc.editing(index);
  if (name !== undefined) {
    const saved = await listSelections(pc, index);
    if (!saved.includes(name)) {
      throw new PhotoCraftError(
        `No saved selection named "${name}". Saved: ${saved.join(', ') || 'none'}.`,
        'bad_input'
      );
    }
  } else if (!(await readActive(pc)).hasSelection) {
    return null;
  }
  const channel = name === undefined ? 'selection' : { name };
  return inThrowaway(
    pc,
    index,
    () =>
      pc.command('image.calculations', {
        source1: { channel },
        source2: { channel },
        blending: 'normal',
        result: 'newDocument',
      }),
    async () => {
      const img = await exactComposite(pc);
      const mask = new Uint8Array(img.width * img.height);
      for (let i = 0; i < mask.length; i++) mask[i] = img.data[i * 4];
      return { mask, width: img.width, height: img.height };
    }
  );
}

/** What a before_after read turned off: the live edits, by kind. */
export interface LiveEdits {
  adjustment_layers: string[];
  smart_filters: string[];
}

function liveEdits(layers: RawLayer[] | undefined): {
  adjustments: number[];
  filtered: number[];
  names: LiveEdits;
} {
  const all = flatten(layers);
  const adj = all.filter((l) => l.adjustment && l.visible);
  const sf = all.filter(
    (l) =>
      Array.isArray(l.raw.smartFilters) &&
      l.raw.smartFilters.length > 0 &&
      l.raw.smartFiltersEnabled !== false
  );
  return {
    adjustments: adj.map((l) => all.indexOf(l)),
    filtered: sf.map((l) => all.indexOf(l)),
    names: { adjustment_layers: adj.map((l) => l.name), smart_filters: sf.map((l) => l.name) },
  };
}

/**
 * Document `index` rendered with its long side at most `maxSide`, without (before) and with
 * (after) its live edits: visible adjustment layers and enabled Smart Filters. The before is
 * rendered from a duplicate with those switched off, then the duplicate is closed.
 */
export async function beforeAndAfter(
  pc: PhotoCraftBackend,
  index: number,
  maxSide: number
): Promise<{ before: DecodedImage; after: DecodedImage; scale: number; live: LiveEdits }> {
  await pc.editing(index);
  const full = await exactComposite(pc);
  const after = downscale(full, maxSide);
  const scale = after.width / full.width;
  const here = liveEdits((await readActive(pc)).layers as RawLayer[] | undefined);
  if (!here.adjustments.length && !here.filtered.length) {
    return { before: after, after, scale, live: here.names };
  }
  const before = await inThrowaway(
    pc,
    index,
    () => pc.command('image.duplicate', { name: 'Editmamei before' }),
    async () => {
      await switchOffLiveEdits(pc);
      return downscale(await exactComposite(pc), maxSide);
    }
  );
  return { before, after, scale, live: here.names };
}

/** In the active document (a duplicate): hide its adjustment layers and turn off its Smart Filters. */
export async function switchOffLiveEdits(pc: PhotoCraftBackend): Promise<void> {
  const layers = (await readActive(pc)).layers as RawLayer[] | undefined;
  const all = flatten(layers);
  const live = liveEdits(layers);
  const ids = (at: number[]) => at.map((i) => all[i]!.id);
  const hide = ids(live.adjustments);
  if (hide.length) await pc.command('layer.setProps', { layers: hide, visible: false });
  for (const layer of ids(live.filtered)) {
    await pc.command('layer.smartFilter.disableSmartFilters', { layer, enabled: false });
  }
}

/** The mask at another size, each value the average of what it covers (or the nearest one). */
export function resizeMask(
  m: { mask: Uint8Array; width: number; height: number },
  width: number,
  height: number
): Uint8Array {
  if (m.width === width && m.height === height) return m.mask;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * m.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * m.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * m.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * m.width) / width));
      let sum = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) sum += m.mask[yy * m.width + xx]!;
      }
      out[y * width + x] = Math.round(sum / ((y1 - y0) * (x1 - x0)));
    }
  }
  return out;
}

/** The selection drawn for the eye: `overlay` washes the selected area red, `mask` is black there. */
export function selectionView(
  img: DecodedImage | undefined,
  sel: { mask: Uint8Array; width: number; height: number },
  view: 'overlay' | 'mask',
  maxSide: number
): { data: string; mimeType: string } {
  const n = sel.width * sel.height;
  if (view === 'mask') {
    const rgba = new Uint8Array(n * 4);
    for (let i = 0; i < n; i++) {
      const v = 255 - sel.mask[i];
      rgba.set([v, v, v, 255], i * 4);
    }
    const small = downscale({ width: sel.width, height: sel.height, data: rgba }, maxSide);
    const gray = new Uint8Array(small.width * small.height);
    for (let i = 0; i < gray.length; i++) gray[i] = small.data[i * 4];
    return {
      data: encodeGrayPng(gray, small.width, small.height).toString('base64'),
      mimeType: 'image/png',
    };
  }
  if (!img || img.width !== sel.width || img.height !== sel.height) {
    throw new PhotoCraftError('The selection and the image differ in size.', 'command_failed');
  }
  const tinted = new Uint8Array(img.data);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const t = (sel.mask[i] / 255) * 0.55;
    if (!t) continue;
    tinted[p] = tinted[p] * (1 - t) + 255 * t;
    tinted[p + 1] = tinted[p + 1] * (1 - t);
    tinted[p + 2] = tinted[p + 2] * (1 - t);
  }
  return {
    data: jpegBase64(
      downscale({ width: img.width, height: img.height, data: tinted }, maxSide),
      85
    ),
    mimeType: 'image/jpeg',
  };
}

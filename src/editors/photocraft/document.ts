/**
 * The document verbs in PhotoCraft: a new canvas, crop, resize, canvas size, rotate or flip, and
 * color mode. Each acts on the whole document as one unit (`PhotoCraftBackend.run`) and returns
 * the document's size afterwards.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { layerState } from './layers.js';
import {
  file,
  fillColor,
  image,
  layers,
  moveTargetedBelow,
  unlockBackground,
  type Anchor,
  type ColorMode,
  type Resample,
  type Step,
} from './steps.js';

export interface Size {
  width: number;
  height: number;
}

async function sizeNow(pc: PhotoCraftBackend): Promise<Size> {
  const d = await readActive(pc);
  return { width: Number(d.width), height: Number(d.height) };
}

/** The size a command reported, or the document's when it reported none. */
async function sizeAfter(pc: PhotoCraftBackend, r: unknown): Promise<Size> {
  const s = r as { width?: unknown; height?: unknown; documentWidth?: unknown } | null;
  if (s && typeof s.documentWidth === 'number') {
    const c = s as { documentWidth: number; documentHeight: number };
    return { width: c.documentWidth, height: c.documentHeight };
  }
  if (s && typeof s.width === 'number' && typeof s.height === 'number') {
    return { width: s.width, height: s.height };
  }
  return sizeNow(pc);
}

export interface NewCanvas {
  width: number;
  height: number;
  mode?: ColorMode;
  depth?: 8 | 16 | 32;
  /** white, black, transparent or #rrggbb */
  background?: string;
  ppi?: number;
  name?: string;
}

/** A new document; it becomes the active one. Returns its index, name and size. */
export async function newCanvas(
  pc: PhotoCraftBackend,
  o: NewCanvas
): Promise<{ index: number; name: string } & Size> {
  await pc.ensureNoDialog();
  const s = file.create({
    width: o.width,
    height: o.height,
    mode: o.mode,
    depth: o.depth,
    background: o.background,
    resolution: o.ppi,
    name: o.name,
  });
  pc.requireCommands([s.id]);
  const r = await pc.command<{ document?: number } | null>(s.id, s.params);
  const session = await pc.session();
  const index = typeof r?.document === 'number' ? r.document : session.active;
  const doc = session.documents.find((d) => d.index === index);
  if (!doc) {
    throw new PhotoCraftError('PhotoCraft made a document but lists no new one.', 'command_failed');
  }
  await pc.target(doc.index);
  return { index: doc.index, name: doc.name, width: doc.width, height: doc.height };
}

/** Crop to a rectangle, clipped to the image: what lies outside it was never there to keep. */
export async function crop(
  pc: PhotoCraftBackend,
  index: number,
  r: Size & { x: number; y: number }
) {
  await pc.editing(index);
  const size = await sizeNow(pc);
  const x = Math.round(r.x);
  const y = Math.round(r.y);
  const right = Math.min(size.width, Math.round(r.x + r.width));
  const bottom = Math.min(size.height, Math.round(r.y + r.height));
  if (right - x < 1 || bottom - y < 1) {
    throw new PhotoCraftError(
      `The region falls outside the ${size.width}x${size.height} image. Nothing was changed.`,
      'bad_input'
    );
  }
  const region = { x, y, width: right - x, height: bottom - y };
  const [res] = await pc.run('Crop', [image.crop(region)]);
  return { ...(await sizeAfter(pc, res)), region };
}

/** The document's size at the current size, to work a size out against. */
export async function documentSize(pc: PhotoCraftBackend, index: number): Promise<Size> {
  await pc.editing(index);
  return sizeNow(pc);
}

/** Resample to a long edge, or to width and/or height (one side alone keeps the ratio). */
export async function resize(
  pc: PhotoCraftBackend,
  index: number,
  o: { longEdge?: number; width?: number; height?: number; resample?: Resample }
): Promise<Size> {
  await pc.editing(index);
  const s =
    o.longEdge !== undefined
      ? image.fit(o.longEdge, o.longEdge, o.resample)
      : image.size({ width: o.width, height: o.height, resample: o.resample });
  const [res] = await pc.run('Resize', [s]);
  return sizeAfter(pc, res);
}

export interface CanvasResult extends Size {
  /** The Background layer was made a normal layer, so the added space stays transparent. */
  unlocked: boolean;
  /** The layer the fill color went on, when there was no Background layer to take it. */
  fillLayer?: string;
}

const FILL_LAYER = 'Canvas Fill';

/**
 * Canvas Size, as Photoshop's: a Background layer takes the fill in the added space (white when
 * none is given; transparent makes it a normal layer first). Without one, the added space is
 * transparent, and a fill color goes on a new layer under all the others; the active layer stays
 * active. PhotoCraft's Canvas Size clears the selection, as its Crop does.
 */
export async function canvasSize(
  pc: PhotoCraftBackend,
  index: number,
  o: Size & { anchor: Anchor; offset?: [number, number]; fill?: string }
): Promise<CanvasResult> {
  await pc.editing(index);
  const s = await layerState(pc);
  const bottom = s.top[s.top.length - 1];
  const background = bottom !== undefined && !bottom.group && bottom.name === 'Background';
  const fill = o.fill?.toLowerCase();
  const color = fill !== undefined && fill !== 'transparent' ? fill : undefined;
  const steps: Step[] = [];
  const unlocked = background && fill === 'transparent';
  if (unlocked) steps.push(unlockBackground());
  const space = background && !unlocked ? (color ?? 'white') : undefined;
  if (o.offset) {
    // Canvas Size places by anchor only: first the space above and to the left, then the rest.
    const now = await sizeNow(pc);
    const [x, y] = o.offset.map(Math.round);
    const [right, bottomEdge] = [x + now.width, y + now.height];
    if (x < 0 || y < 0 || right > o.width || bottomEdge > o.height) {
      throw new PhotoCraftError(
        `offset [${x}, ${y}] puts the ${now.width}x${now.height} image outside the ${o.width}x${o.height} canvas. Nothing was changed.`,
        'bad_input'
      );
    }
    if (x > 0 || y > 0) steps.push(image.canvasSize(right, bottomEdge, 'bottomRight', space));
    steps.push(image.canvasSize(o.width, o.height, 'topLeft', space));
  } else {
    steps.push(image.canvasSize(o.width, o.height, o.anchor, space));
  }
  const sized = steps.length - 1;
  const fillLayer = !background && color !== undefined && bottom !== undefined;
  if (fillLayer) {
    steps.push(
      layers.create({ name: FILL_LAYER }),
      fillColor(color),
      moveTargetedBelow(bottom.id),
      ...(s.active !== null ? [layers.target(s.active)] : [])
    );
  }
  const res = await pc.run('Canvas size', steps);
  return {
    ...(await sizeAfter(pc, res[sized])),
    unlocked,
    ...(fillLayer ? { fillLayer: FILL_LAYER } : {}),
  };
}

/** Rotate clockwise by `degrees` (negative: counterclockwise); quarter turns are exact. */
export async function rotate(
  pc: PhotoCraftBackend,
  index: number,
  degrees: number
): Promise<Size & { turned: boolean }> {
  await pc.editing(index);
  const turn = ((degrees % 360) + 360) % 360;
  if (turn === 0) return { ...(await sizeNow(pc)), turned: false };
  const s =
    turn === 90
      ? image.rotate90(true)
      : turn === 270
        ? image.rotate90(false)
        : turn === 180
          ? image.rotate180()
          : image.rotate(turn > 180 ? turn - 360 : turn);
  const [res] = await pc.run('Rotate', [s]);
  return { ...(await sizeAfter(pc, res)), turned: true };
}

export async function flip(
  pc: PhotoCraftBackend,
  index: number,
  direction: 'horizontal' | 'vertical'
): Promise<Size> {
  await pc.editing(index);
  await pc.run('Flip', [image.flip(direction)]);
  return sizeNow(pc);
}

export interface Halftone {
  frequency?: number;
  angle?: number;
  shape?: string;
}

export interface Converted {
  changed: boolean;
  flattened: boolean;
  layersBefore: number;
  layersAfter: number;
  mode: string;
  depth: number;
}

/**
 * Change the color mode, the bits per channel, or both. Bitmap goes through grayscale first, as
 * PhotoCraft needs, and flattens. A mode or depth the document already has is left alone.
 */
export async function convertMode(
  pc: PhotoCraftBackend,
  index: number,
  o: { mode?: ColorMode | 'bitmap'; depth?: 8 | 16; halftone?: Halftone }
): Promise<Converted> {
  await pc.editing(index);
  const d = await readActive(pc);
  const mode = String(d.mode ?? '').toLowerCase();
  const before = (await layerState(pc)).top.length;
  const steps: Step[] = [];
  if (o.mode === 'bitmap') {
    if (mode !== 'bitmap') {
      if (mode !== 'grayscale') steps.push(image.mode('grayscale'));
      steps.push(image.bitmap(o.halftone ?? {}));
    }
  } else {
    if (o.mode !== undefined && o.mode !== mode) steps.push(image.mode(o.mode));
    if (o.depth !== undefined && o.depth !== Number(d.depth)) steps.push(image.depth(o.depth));
  }
  if (steps.length) await pc.run('Convert mode', steps);
  const after = await readActive(pc);
  const layersAfter = (await layerState(pc)).top.length;
  return {
    changed: steps.length > 0,
    flattened: before > 1 && layersAfter === 1,
    layersBefore: before,
    layersAfter,
    mode: String(after.mode ?? ''),
    depth: Number(after.depth ?? 0),
  };
}

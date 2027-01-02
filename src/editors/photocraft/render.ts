/**
 * Pictures of a PhotoCraft document to look at, made small inside PhotoCraft: the whole image, a
 * region, one layer on its own, or the image without its live edits. Headless, a large photo is not
 * decoded at full size for a picture. To measure pixels use `exactComposite`: a picture's colors can
 * differ from the document's by a few levels.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import type { DecodedImage } from '../../detection/runtime.js';
import { decodePng, downscale, exactComposite } from './image.js';
import { readActive } from './inspect.js';
import { flatten, type FoundLayer, type RawLayer } from './layers.js';
import { clipRect, inThrowaway, switchOffLiveEdits, type Rect } from './look.js';
import { image, layers } from './steps.js';

/** The largest picture PhotoCraft's own preview makes, long side. */
export const MAX_PICTURE_PX = 2048;

/** The image with whatever is transparent put onto white. */
export function onWhite(img: DecodedImage): DecodedImage {
  const data = new Uint8Array(img.data);
  for (let p = 0; p < data.length; p += 4) {
    const a = data[p + 3]!;
    if (a === 255) continue;
    for (let c = p; c < p + 3; c++) data[c] = Math.round((data[c]! * a + 255 * (255 - a)) / 255);
    data[p + 3] = 255;
  }
  return { width: img.width, height: img.height, data };
}

/** The active document on white, long side at most `maxSide`; never enlarged. */
export async function pictureOf(pc: PhotoCraftBackend, maxSide: number): Promise<DecodedImage> {
  const max = Math.min(MAX_PICTURE_PX, Math.max(1, Math.round(maxSide)));
  const fromPixels = async () => downscale(onWhite(await exactComposite(pc)), max);
  // In the window PhotoCraft's preview is a screenshot of the window.
  if (!(await pc.isHeadless())) return fromPixels();
  let shot;
  try {
    shot = (await pc.call('render_preview', { max_side: max })).images[0];
  } catch (e) {
    // PhotoCraft's preview has a limit in bytes, which a photo with much detail passes, and one in
    // pixels (67 megapixels in 0.24), which a very large photo passes. An export has neither.
    if (e instanceof PhotoCraftError && /(PNG|preview source) exceeds/i.test(e.message))
      return fromPixels();
    throw e;
  }
  if (!shot) throw new PhotoCraftError('PhotoCraft returned no picture.', 'command_failed');
  try {
    return onWhite(decodePng(Buffer.from(shot.data, 'base64')));
  } catch (e) {
    throw new PhotoCraftError(
      `PhotoCraft returned a picture that can't be read: ${e instanceof Error ? e.message : String(e)}`,
      'command_failed'
    );
  }
}

export interface PictureRequest {
  /** Default `MAX_PICTURE_PX`. */
  maxSide?: number;
  /** Only this rectangle, in document pixels; the part outside the canvas is left out. */
  region?: Rect;
  /**
   * Only this layer or group (its id), as if it were shown, opaque and in Normal mode, with its own
   * mask, styles, filters and fill opacity, and the masks of the groups it is in. The area is where
   * its own pixels are on the canvas: a shadow past them is cut off.
   */
  layer?: number;
  /** false: without adjustment layers and Smart Filters. */
  liveEdits?: boolean;
  /** Pixel for pixel, transparency included, at full size: for a region that will be edited. */
  exact?: boolean;
}

export interface Picture {
  image: DecodedImage;
  /** What the picture shows, in document pixels. */
  area: Rect;
  document: { width: number; height: number };
}

type Box = [number, number, number, number];

/** Where the layer's own pixels are, [left, top, right, bottom]; a group's are its layers'. */
function extentOf(l: FoundLayer, all: FoundLayer[], canvas: Box): Box | undefined {
  if (l.group) {
    const inside = all
      .filter((x) => x.parent === l.id && x.visible)
      .map((x) => extentOf(x, all, canvas))
      .filter((b) => b !== undefined)
      // A layer off the canvas shows nothing, and must not stretch the group's area.
      .filter((b) => b[2] > 0 && b[3] > 0 && b[0] < canvas[2] && b[1] < canvas[3]);
    if (!inside.length) return undefined;
    return [
      Math.min(...inside.map((b) => b[0])),
      Math.min(...inside.map((b) => b[1])),
      Math.max(...inside.map((b) => b[2])),
      Math.max(...inside.map((b) => b[3])),
    ];
  }
  if (l.adjustment) return undefined;
  const b = l.bounds;
  if (!b) return l.kind === 'Fill' ? canvas : undefined;
  if (!(b[2]! > 0 && b[3]! > 0)) return undefined;
  return [Math.floor(b[0]!), Math.floor(b[1]!), Math.ceil(b[0]! + b[2]!), Math.ceil(b[1]! + b[3]!)];
}

/**
 * A picture of document `index`, made active; the document and its History stay as they are. One
 * call at a time, like a verb's: the steps act on the active document, so another call between them
 * could make them land on the document itself.
 */
export function renderPicture(
  pc: PhotoCraftBackend,
  index: number,
  r: PictureRequest = {}
): Promise<Picture> {
  return pc.verbCall(() => render(pc, index, r));
}

async function render(pc: PhotoCraftBackend, index: number, r: PictureRequest): Promise<Picture> {
  const partial = r.region !== undefined || r.layer !== undefined || r.liveEdits === false;
  // A duplicate is made and changed for these: never behind a dialog in the person's window.
  await (partial ? pc.editing(index) : pc.target(index));
  const d = await readActive(pc);
  const document = { width: Number(d.width), height: Number(d.height) };
  const [w, h] = [document.width, document.height];
  if (!(w > 0 && h > 0)) {
    throw new PhotoCraftError(
      'PhotoCraft did not say how large the document is.',
      'command_failed'
    );
  }
  const finish = () => (r.exact ? exactComposite(pc) : pictureOf(pc, r.maxSide ?? MAX_PICTURE_PX));

  const all = flatten(d.layers as RawLayer[] | undefined);
  const at = r.layer === undefined ? -1 : all.findIndex((l) => l.id === r.layer);
  let box = clipRect(r.region, w, h);
  if (r.layer !== undefined) {
    const l = all[at];
    if (!l) throw new PhotoCraftError('That layer is not in the document.', 'bad_input');
    const own = extentOf(l, all, [0, 0, w, h]);
    if (!own) throw new PhotoCraftError(`"${l.name}" has no pixels to show.`, 'bad_input');
    box = [
      Math.max(box[0], own[0]),
      Math.max(box[1], own[1]),
      Math.min(box[2], own[2]),
      Math.min(box[3], own[3]),
    ];
    if (box[2] <= box[0] || box[3] <= box[1]) {
      throw new PhotoCraftError(`"${l.name}" has no pixels there on the canvas.`, 'bad_input');
    }
  }
  const area = { x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1] };
  const whole = area.width === w && area.height === h;
  if (whole && r.layer === undefined && r.liveEdits !== false) {
    return { image: await finish(), area, document };
  }

  const picture = await inThrowaway(
    pc,
    index,
    // Not merged: framing the layers is far quicker than merging a large photo, and shows the same.
    () => pc.command('image.duplicate', { name: 'Editmamei picture', mergedOnly: false }),
    async () => {
      if (r.layer !== undefined) await showOnly(pc, at, all[at]!.name);
      if (r.liveEdits === false) await switchOffLiveEdits(pc);
      if (!whole) {
        await setFills(pc);
        const frame = image.frame(area);
        await pc.command(frame.id, frame.params);
      }
      return finish();
    }
  );
  return { image: picture, area, document };
}

/**
 * On a duplicate: turn a fill layer that shows into pixels, with whatever else shows. A gradient or
 * pattern spans the canvas, so it would be drawn anew for a smaller one. (PhotoCraft lists a solid
 * color as the same kind of layer.)
 */
async function setFills(pc: PhotoCraftBackend): Promise<void> {
  const all = flatten((await readActive(pc)).layers as RawLayer[] | undefined);
  const shows = (l: FoundLayer | undefined): boolean =>
    !l || (l.visible && shows(all.find((x) => x.id === l.parent)));
  const shown = all.filter((l) => !l.group && shows(l));
  if (!shown.some((l) => l.kind === 'Fill')) return;
  const s = shown.length > 1 ? layers.mergeVisible() : layers.rasterize(shown[0]!.id);
  await pc.command(s.id, s.params);
}

/** On a duplicate: show the layer at `at` in walk order alone, plainly. */
async function showOnly(pc: PhotoCraftBackend, at: number, name: string): Promise<void> {
  // The duplicate's layers walk in the same order; its ids are its own.
  const copy = flatten((await readActive(pc)).layers as RawLayer[] | undefined);
  const target = copy[at];
  if (!target || target.name !== name) {
    throw new PhotoCraftError('The working copy did not match the layers.', 'command_failed');
  }
  const parentOf = (l: FoundLayer) => copy.find((x) => x.id === l.parent);
  const above = new Set<number>();
  for (let p = parentOf(target); p; p = parentOf(p)) above.add(p.id);
  const inside = (l: FoundLayer): boolean => {
    for (let p: FoundLayer | undefined = l; p; p = parentOf(p)) if (p.id === target.id) return true;
    return false;
  };
  const hide = copy.filter((l) => l.visible && !above.has(l.id) && !inside(l)).map((l) => l.id);
  if (hide.length) await pc.command('layer.setProps', { layers: hide, visible: false });
  for (const id of above) {
    await pc.command('layer.setProps', {
      layer: id,
      visible: true,
      opacity: 1,
      blend: 'Normal',
      // A clipped group or layer shows only where the hidden layer below it does.
      clipped: false,
    });
  }
  await pc.command('layer.setProps', {
    layer: target.id,
    visible: true,
    opacity: 1,
    blend: 'Normal',
    clipped: false,
  });
}

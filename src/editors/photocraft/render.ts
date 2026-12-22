/**
 * Pictures of a PhotoCraft document to look at, made small inside PhotoCraft: the whole image, a
 * region, one layer on its own, or the image without its live edits. A large photo is never decoded
 * at full size here. To measure pixels use `exactComposite`: a picture's colors can differ from the
 * document's by a few levels.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import type { DecodedImage } from '../../detection/runtime.js';
import { decodePng, downscale, exactComposite } from './image.js';
import { readActive } from './inspect.js';
import { flatten, type FoundLayer, type RawLayer } from './layers.js';
import { clipRect, inThrowaway, switchOffLiveEdits, type Rect } from './look.js';
import { image } from './steps.js';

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
  // In the window PhotoCraft's preview is a screenshot of the window.
  if (!(await pc.isHeadless())) return downscale(onWhite(await exactComposite(pc)), max);
  const shot = (await pc.call('render_preview', { max_side: max })).images[0];
  if (!shot) throw new PhotoCraftError('PhotoCraft returned no picture.', 'command_failed');
  return onWhite(decodePng(Buffer.from(shot.data, 'base64')));
}

export interface PictureRequest {
  /** Default `MAX_PICTURE_PX`. */
  maxSide?: number;
  /** Only this rectangle, in document pixels; the part outside the canvas is left out. */
  region?: Rect;
  /**
   * Only this layer (its id), as if it were shown, opaque and in Normal mode, with its own mask,
   * styles and filters; the area is the part of it on the canvas.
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

/** A picture of document `index`, made active; the document and its History stay as they are. */
export async function renderPicture(
  pc: PhotoCraftBackend,
  index: number,
  r: PictureRequest = {}
): Promise<Picture> {
  await pc.target(index);
  const d = await readActive(pc);
  const document = { width: Number(d.width), height: Number(d.height) };
  const [w, h] = [document.width, document.height];
  const finish = () => (r.exact ? exactComposite(pc) : pictureOf(pc, r.maxSide ?? MAX_PICTURE_PX));

  const all = flatten(d.layers as RawLayer[] | undefined);
  const at = r.layer === undefined ? -1 : all.findIndex((l) => l.id === r.layer);
  let box = clipRect(r.region, w, h);
  if (r.layer !== undefined) {
    const l = all[at];
    if (!l) throw new PhotoCraftError('That layer is not in the document.', 'bad_input');
    const b = l.bounds;
    if (l.adjustment || !b || b[2]! <= 0 || b[3]! <= 0) {
      throw new PhotoCraftError(`"${l.name}" has no pixels to show.`, 'bad_input');
    }
    box = [
      Math.max(box[0], b[0]!),
      Math.max(box[1], b[1]!),
      Math.min(box[2], b[0]! + b[2]!),
      Math.min(box[3], b[1]! + b[3]!),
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
    // Not merged: cropping the layers is far quicker than merging a large photo, and shows the same.
    () => pc.command('image.duplicate', { name: 'Editmamei picture', mergedOnly: false }),
    async () => {
      if (r.layer !== undefined) await showOnly(pc, at, all[at]!.name);
      if (r.liveEdits === false) await switchOffLiveEdits(pc);
      if (!whole) {
        const crop = image.crop(area);
        await pc.command(crop.id, crop.params);
      }
      return finish();
    }
  );
  return { image: picture, area, document };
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
    await pc.command('layer.setProps', { layer: id, visible: true, opacity: 1, blend: 'Normal' });
  }
  await pc.command('layer.setProps', {
    layer: target.id,
    visible: true,
    opacity: 1,
    blend: 'Normal',
    // A clipped layer shows only where the hidden layer below it does.
    clipped: false,
  });
}

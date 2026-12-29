/**
 * transform_layer and place_image in PhotoCraft. A transform maps the layer's box onto four
 * corners worked out here (Free Transform's quad), so scale, rotate, flip, skew, fit and distort
 * are one command each and mean the same about any anchor; a move is a whole-pixel translate.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { findWorkLayer, layerState, pick, wholeShape, type FoundLayer } from './layers.js';
import { openNew } from './open-photo.js';
import {
  channels,
  file,
  layers,
  placing,
  select,
  transform,
  unlockBackground,
  type Interpolation,
  type Point,
  type Quad,
  type Step,
} from './steps.js';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** [a, b, c, d]: x' = a·x + b·y, y' = c·x + d·y, about an origin. */
export type Linear = [number, number, number, number];

export const corners = (b: Box): Quad => [
  [b.x, b.y],
  [b.x + b.width, b.y],
  [b.x + b.width, b.y + b.height],
  [b.x, b.y + b.height],
];

/** The quad `m` makes of box `b` about `origin`, then moved by `shift`. */
export function mapBox(b: Box, m: Linear, origin: Point, shift: Point = [0, 0]): Quad {
  const [a, bb, c, d] = m;
  return corners(b).map(([x, y]): Point => {
    const dx = x - origin[0];
    const dy = y - origin[1];
    return [origin[0] + a * dx + bb * dy + shift[0], origin[1] + c * dx + d * dy + shift[1]];
  }) as Quad;
}

const rad = (deg: number) => (deg * Math.PI) / 180;

/** Scale by sx, sy (1 = unchanged), then turn `degrees` clockwise. */
export function scaleRotate(sx: number, sy: number, degrees = 0): Linear {
  const c = Math.cos(rad(degrees));
  const s = Math.sin(rad(degrees));
  return [c * sx, -s * sy, s * sx, c * sy];
}

/** Slant: the top edge moves right by `h` degrees, the left edge down by `v`. */
export function skew(h: number, v: number): Linear {
  return [1, -Math.tan(rad(h)), -Math.tan(rad(v)), 1];
}

/** Steps that change the whole layer with nothing selected, then put the selection back. */
function wholeLayer(hasSelection: boolean, inner: Step[], keep: string): Step[] {
  if (!hasSelection) return inner;
  return [
    channels.storeSelection(keep),
    channels.targetComposite(),
    select.deselect(),
    ...inner,
    channels.loadSelection(keep),
    channels.remove(keep),
  ];
}

let kept = 0;

export interface Plan {
  quad?: Quad;
  by?: Point;
}

/**
 * Transform one layer: `plan` gets its box and the canvas and gives the corners it goes to, or a
 * move. A selection doesn't confine it (the whole layer changes) and is left as it was.
 */
export async function transformLayer(
  pc: PhotoCraftBackend,
  index: number,
  name: string | undefined,
  label: string,
  plan: (box: Box, canvas: { width: number; height: number }) => Plan,
  interpolation?: Interpolation
): Promise<{ name: string; bounds: number[] | null }> {
  const l = await findWorkLayer(pc, index, name);
  const box = boxOf(l);
  const d = await readActive(pc);
  const p = plan(box, { width: Number(d.width), height: Number(d.height) });
  const inner: Step[] = [
    // The Background can be turned and scaled as it is, but not moved.
    ...(p.by && l.name === 'Background' ? [unlockBackground()] : []),
    ...(p.quad
      ? [
          transform.toQuad(
            l.id,
            [box.x, box.y, box.x + box.width, box.y + box.height],
            p.quad,
            interpolation
          ),
        ]
      : []),
    ...(p.by ? [transform.translate(l.id, p.by[0], p.by[1])] : []),
  ];
  const keep = `editmamei-keep-${process.pid}-${++kept}`;
  await pc.run(label, wholeLayer(Boolean(d.hasSelection), inner, keep));
  const s = await layerState(pc);
  const after = s.all.find((x) => x.id === l.id);
  return {
    name: l.name,
    bounds: after ? (await wholeShape(pc, after, s.size)).bounds : null,
  };
}

function boxOf(l: FoundLayer): Box {
  if (l.group) {
    throw new PhotoCraftError(
      `${l.name} is a group: transform_layer changes one layer here. Nothing was changed.`,
      'bad_input'
    );
  }
  const b = l.bounds;
  if (!b || !(b[2] > 0) || !(b[3] > 0)) {
    throw new PhotoCraftError(
      `${l.name} has no pixels to transform. Nothing was changed.`,
      'bad_input'
    );
  }
  return { x: b[0], y: b[1], width: b[2], height: b[3] };
}

export interface PlaceRequest {
  /** Where its top-left corner goes. Default [0, 0]. */
  at?: Point;
  /** Its size from its own: [width, height] in pixels. Default its own. */
  size?: (width: number, height: number) => Point;
  name?: string;
  group?: string;
  interpolation?: Interpolation;
}

/**
 * Place an image file in document `index` as a smart object above the selected layer: open the
 * file, make its layers one smart object, copy that in, close the file.
 */
export async function placeImage(
  pc: PhotoCraftBackend,
  index: number,
  path: string,
  req: PlaceRequest
): Promise<{ name: string; bounds: number[] | null }> {
  await pc.editing(index);
  const before = await layerState(pc);
  const group = req.group !== undefined ? pick(before.all, before.active, req.group) : undefined;
  if (group && !group.group) {
    throw new PhotoCraftError(`${group.name} is not a group. Nothing was changed.`, 'bad_input');
  }
  const opened = await openNew(pc, path);
  const at = req.at ?? [0, 0];
  let id: number;
  try {
    // Select All Layers leaves out the Background (and refuses when it is the only layer).
    const several = (await layerState(pc)).top.length > 1;
    for (const s of [...(several ? [placing.allLayers()] : []), placing.toSmartObject()]) {
      await pc.command(s.id, s.params);
    }
    await pc.activate(index);
    const copy = placing.copyInto(index, opened.index, at, req.name);
    const [r] = await pc.run('Place image', [copy]);
    const made = (r as { layers?: number[] } | null)?.layers?.[0];
    if (made === undefined) {
      throw new PhotoCraftError('PhotoCraft placed no layer.', 'command_failed');
    }
    id = made;
  } finally {
    const close = file.close(opened.index);
    await pc.command(close.id, close.params).catch(() => undefined);
    await pc.activate(index).catch(() => undefined);
  }
  const after: Step[] = [];
  if (req.size) {
    const l = (await layerState(pc)).all.find((x) => x.id === id);
    if (l?.bounds) {
      const [w, h] = req.size(opened.width, opened.height);
      // The whole picture takes the size, see-through edges included: the layer's box is only its visible part.
      after.push(
        transform.toQuad(
          id,
          [at[0], at[1], at[0] + opened.width, at[1] + opened.height],
          corners({ x: at[0], y: at[1], width: w, height: h }),
          req.interpolation
        )
      );
    }
  }
  if (group) after.push(layers.moveTo(id, group.id, 'into'));
  if (after.length) await pc.run('Fit placed image', after);
  const placed = (await layerState(pc)).all.find((x) => x.id === id);
  return { name: placed?.name ?? req.name ?? '', bounds: placed?.bounds ?? null };
}

/** guides: one guide, an even layout, or none. */
export async function changeGuides(
  pc: PhotoCraftBackend,
  index: number,
  step: Step
): Promise<void> {
  await pc.editing(index);
  await pc.run('Guides', [step]);
}

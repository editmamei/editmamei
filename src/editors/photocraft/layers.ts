/**
 * layer in PhotoCraft: layers are found by name (the verbs' handle) and changed by id (PhotoCraft's
 * handle). Every change runs as one unit (`PhotoCraftBackend.run`).
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { shownBy, workLayer } from './stack.js';
import {
  channels,
  fill,
  layers,
  masks,
  select,
  type LayerProps,
  type Point,
  type Step,
} from './steps.js';

/** One layer as doc_inspect lists it; a group holds its layers in `children`. */
export interface RawLayer {
  id: number;
  name: string;
  kind: string;
  visible: boolean;
  hasMask?: boolean;
  adjustment?: { kind: string; params: unknown };
  /** [x, y, width, height] of its pixels; null when empty. */
  bounds?: number[] | null;
  /** Clipped to the layer below. */
  clipped?: boolean;
  children?: RawLayer[];
  /** Everything else doc_inspect reports: effects, smartContents, smartFilters, text, hasXmp, … */
  [more: string]: unknown;
}

export interface FoundLayer {
  id: number;
  name: string;
  kind: string;
  visible: boolean;
  hasMask: boolean;
  /** The adjustment kind, for an adjustment layer. */
  adjustment?: string;
  settings?: unknown;
  /** The group it is in, if any. */
  parent: number | null;
  group: boolean;
  /** [x, y, width, height] of its pixels; null when empty or not reported. */
  bounds: number[] | null;
  /** Clipped to the layer below. */
  clipped: boolean;
  /** The layer as doc_inspect listed it. */
  raw: RawLayer;
}

/** Every layer, top first, in document walk order (a group before what it holds). */
export function flatten(list: RawLayer[] = [], parent: number | null = null): FoundLayer[] {
  return list.flatMap((l) => [
    {
      id: l.id,
      name: l.name,
      kind: l.kind,
      visible: l.visible,
      hasMask: Boolean(l.hasMask),
      ...(l.adjustment ? { adjustment: l.adjustment.kind, settings: l.adjustment.params } : {}),
      parent,
      group: Array.isArray(l.children),
      bounds: Array.isArray(l.bounds) ? l.bounds : null,
      clipped: l.clipped === true,
      raw: l,
    },
    ...flatten(l.children, l.id),
  ]);
}

/** The active document's layers, its active layer, and whether something is selected. */
export async function layerState(pc: PhotoCraftBackend): Promise<{
  all: FoundLayer[];
  top: FoundLayer[];
  active: number | null;
  hasSelection: boolean;
  /** The document's width and height. */
  size: [number, number];
}> {
  const d = (await readActive(pc)) as {
    width?: number;
    height?: number;
    layers?: RawLayer[];
    activeLayer?: number | null;
    hasSelection?: boolean;
  };
  const all = flatten(d.layers);
  return {
    all,
    top: all.filter((l) => l.parent === null),
    active: d.activeLayer ?? null,
    hasSelection: Boolean(d.hasSelection),
    size: [Number(d.width ?? 0), Number(d.height ?? 0)],
  };
}

/** What shape.info says of a shape layer, as far as its box and its color need it. */
export interface ShapeInfo {
  /** A color, or the gradient or pattern it is filled with; null without a fill. */
  fill?: unknown;
  stroke?: { width?: number; align?: string } | null;
  path?: { subpaths?: Array<{ knots?: Array<{ anchor: Point; in?: Point; out?: Point }> }> };
}

/**
 * The layer with the box of all of it. PhotoCraft cuts a shape's box off at the canvas edge, and
 * gives none for a shape wholly outside: the sides it cuts come from the shape's outline.
 */
export async function wholeShape(
  pc: PhotoCraftBackend,
  l: FoundLayer,
  [width, height]: [number, number]
): Promise<FoundLayer> {
  if (l.kind !== 'Shape') return l;
  const b = l.bounds && l.bounds[2]! > 0 && l.bounds[3]! > 0 ? l.bounds : undefined;
  const shown = b && [b[0]!, b[1]!, b[0]! + b[2]!, b[1]! + b[3]!];
  const edges = [0, 0, width, height];
  if (shown && shown.every((v, i) => (i < 2 ? v > edges[i]! : v < edges[i]!))) return l;
  // What is seen of it is still a box to go by.
  const info = await pc.command<ShapeInfo>('shape.info', { layer: l.id }).catch(() => undefined);
  const points = (info?.path?.subpaths ?? []).flatMap((s) =>
    (s.knots ?? []).flatMap((k) => [k.anchor, k.in ?? k.anchor, k.out ?? k.anchor])
  );
  if (!info || !points.length) return l;
  const stroke = Number(info.stroke?.width ?? 0);
  const out =
    info.stroke?.align === 'inside' ? 0 : stroke / (/out/.test(info.stroke?.align ?? '') ? 1 : 2);
  const of = (axis: 0 | 1) => points.map((p) => p[axis]);
  const drawn = [
    Math.min(...of(0)) - out,
    Math.min(...of(1)) - out,
    Math.max(...of(0)) + out,
    Math.max(...of(1)) + out,
  ].map(Math.round);
  const [x0, y0, x1, y1] = drawn.map((v, i) => {
    const s = shown?.[i];
    if (s === undefined) return v;
    return i < 2 ? (s > edges[i]! ? s : Math.min(s, v)) : s < edges[i]! ? s : Math.max(s, v);
  });
  return { ...l, bounds: [x0!, y0!, x1! - x0!, y1! - y0!] };
}

/** A layer by name (the first in walk order), or the active layer when no name is given. */
export function pick(all: FoundLayer[], active: number | null, name?: string): FoundLayer {
  if (name === undefined) {
    const l = all.find((x) => x.id === active);
    if (!l) throw new PhotoCraftError('No layer is selected in PhotoCraft. Name one.', 'bad_input');
    return l;
  }
  const l = all.find((x) => x.name === name);
  if (!l) {
    throw new PhotoCraftError(
      `No layer named "${name}". Layers: ${all.map((x) => x.name).join(', ') || 'none'}.`,
      'bad_input'
    );
  }
  return l;
}

/** Find a layer in document `index` (made active), by name or the active one. */
export async function findLayer(
  pc: PhotoCraftBackend,
  index: number,
  name?: string
): Promise<FoundLayer> {
  await pc.editing(index);
  const s = await layerState(pc);
  return wholeShape(pc, pick(s.all, s.active, name), s.size);
}

/**
 * Find the layer for a call that works on pixels: the one it names, or the active layer, or when
 * that is an adjustment (as after add_adjustment), the nearest one below that is not.
 */
export async function findWorkLayer(
  pc: PhotoCraftBackend,
  index: number,
  name?: string
): Promise<FoundLayer> {
  await pc.editing(index);
  const s = await layerState(pc);
  const l =
    (name === undefined ? workLayer(s.all, s.active) : undefined) ?? pick(s.all, s.active, name);
  return wholeShape(pc, l, s.size);
}

/** The same for a new edit, which goes on the retouch copy that covers the layer, if one does. */
export async function findEditLayer(
  pc: PhotoCraftBackend,
  index: number,
  name?: string
): Promise<FoundLayer> {
  const l = await findWorkLayer(pc, index, name);
  return shownBy((await layerState(pc)).all, l);
}

export interface Changed {
  id: number;
  name: string;
}

async function named(pc: PhotoCraftBackend, id: number): Promise<Changed> {
  const s = await layerState(pc);
  return { id, name: s.all.find((l) => l.id === id)?.name ?? '' };
}

const newLayerOf = (r: unknown) => (r as { layer?: number } | null)?.layer;

let kept = 0;

/** Steps that do `inner`, which may use the selection up or change it, and put it back after. */
export function restoringSelection(hasSelection: boolean, inner: Step[]): Step[] {
  if (!hasSelection) return inner;
  const name = `editmamei-keep-${process.pid}-${++kept}`;
  return [
    channels.storeSelection(name),
    channels.targetComposite(),
    ...inner,
    channels.loadSelection(name),
    channels.remove(name),
  ];
}

/** Steps that do `inner` on the whole layer and leave the selection as it was. */
export const keepingSelection = (hasSelection: boolean, inner: Step[]): Step[] =>
  hasSelection ? restoringSelection(true, [select.all(), ...inner]) : inner;

/**
 * PhotoCraft gives a new adjustment or fill layer a mask that is all white when nothing is
 * selected. Taken off, so that a mask means the layer is confined, and layer_mask can add one.
 */
export async function dropWhiteMask(pc: PhotoCraftBackend, id: number): Promise<void> {
  const made = (await layerState(pc)).all.find((l) => l.id === id);
  if (made?.hasMask) await pc.run('Cover the whole layer', [masks.remove(id)]);
}

export interface NewLayer {
  name?: string;
  fill?: 'transparent' | 'white' | 'black';
  /** 0..1 */
  opacity?: number;
  /** PhotoCraft's blend mode name. */
  blend?: string;
}

/** A new pixel layer above the active one. */
export async function createLayer(
  pc: PhotoCraftBackend,
  index: number,
  o: NewLayer
): Promise<Changed> {
  await pc.editing(index);
  const { hasSelection } = await layerState(pc);
  const filled = o.fill === 'white' || o.fill === 'black';
  const results = await pc.run('New layer', [
    layers.create({ name: o.name, opacity: o.opacity, mode: o.blend }),
    ...(filled ? keepingSelection(hasSelection, [fill(o.fill as 'white' | 'black')]) : []),
  ]);
  const id = newLayerOf(results[0]);
  if (id === undefined) throw new PhotoCraftError('PhotoCraft made no layer.', 'command_failed');
  return named(pc, id);
}

export async function duplicateLayer(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string,
  name?: string
): Promise<Changed> {
  const l = await findLayer(pc, index, layer);
  const [r] = await pc.run('Duplicate layer', [layers.duplicate(l.id, name)]);
  const id = newLayerOf(r);
  if (id === undefined) throw new PhotoCraftError('PhotoCraft made no copy.', 'command_failed');
  return named(pc, id);
}

/** Delete a layer (a group goes with everything in it). */
export async function deleteLayer(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string
): Promise<Changed> {
  const l = await findLayer(pc, index, layer);
  await pc.run('Delete layer', [layers.remove(l.id)]);
  return { id: l.id, name: l.name };
}

export async function setLayer(
  pc: PhotoCraftBackend,
  index: number,
  layer: string | undefined,
  p: LayerProps
): Promise<Changed> {
  const l = await findLayer(pc, index, layer);
  await pc.run('Layer properties', [layers.set(l.id, p)]);
  return named(pc, l.id);
}

export type Position = 'top' | 'bottom' | 'above' | 'below' | 'inside';

/**
 * Move a layer: top or bottom of the document (out of any group), above or below another layer,
 * or into a group at its top.
 */
export async function reorderLayer(
  pc: PhotoCraftBackend,
  index: number,
  layer: string | undefined,
  position: Position,
  relativeTo?: string
): Promise<Changed> {
  await pc.editing(index);
  const s = await layerState(pc);
  const l = pick(s.all, s.active, layer);
  let step: Step;
  if (position === 'top' || position === 'bottom') {
    const others = s.top.filter((x) => x.id !== l.id);
    if (!others.length) return { id: l.id, name: l.name };
    const end = position === 'top' ? others[0] : others[others.length - 1];
    // Nothing goes under the Background: the bottom is just above it.
    const background = position === 'bottom' && end.name === 'Background' && !end.group;
    step = layers.moveTo(l.id, end.id, position === 'top' || background ? 'above' : 'below');
  } else {
    if (relativeTo === undefined) {
      throw new PhotoCraftError(
        position === 'inside'
          ? 'position inside needs relative_to: the group to go into.'
          : `position ${position} needs relative_to: the layer to go ${position}.`,
        'bad_input'
      );
    }
    const r = pick(s.all, s.active, relativeTo);
    if (position === 'inside' && !r.group) {
      throw new PhotoCraftError(`${r.name} is not a group.`, 'bad_input');
    }
    step = layers.moveTo(l.id, r.id, position === 'inside' ? 'into' : position);
  }
  await pc.run('Move layer', [step]);
  return named(pc, l.id);
}

export async function mergeDown(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string
): Promise<Changed> {
  const l = await findLayer(pc, index, layer);
  await pc.run('Merge down', [layers.mergeDown(l.id)]);
  const s = await layerState(pc);
  return named(pc, s.active ?? l.id);
}

export async function mergeVisible(pc: PhotoCraftBackend, index: number): Promise<Changed> {
  await pc.editing(index);
  await pc.run('Merge visible', [layers.mergeVisible()]);
  const s = await layerState(pc);
  return named(pc, s.active ?? 0);
}

/** A new layer holding every visible layer merged; the layers stay as they are. */
export async function stampVisible(
  pc: PhotoCraftBackend,
  index: number,
  name?: string
): Promise<Changed> {
  await pc.editing(index);
  const results = await pc.run('Stamp visible', [
    layers.create({ name: name ?? 'Stamp' }),
    layers.stampVisible(),
  ]);
  const id = newLayerOf(results[1]) ?? newLayerOf(results[0]);
  if (id === undefined) throw new PhotoCraftError('PhotoCraft made no layer.', 'command_failed');
  return named(pc, id);
}

/** Flatten; with keepHidden, refuse when a layer is hidden rather than drop it. */
export async function flattenImage(
  pc: PhotoCraftBackend,
  index: number,
  refuseHidden: boolean
): Promise<Changed> {
  await pc.editing(index);
  if (refuseHidden) {
    const hidden = (await layerState(pc)).all.filter((l) => !l.visible).map((l) => l.name);
    if (hidden.length) {
      throw new PhotoCraftError(
        `Hidden layers would be dropped: ${hidden.join(', ')}. Show or delete them first, or flatten with discard_hidden true. Nothing was changed.`,
        'bad_input'
      );
    }
  }
  await pc.run('Flatten image', [layers.flatten()]);
  const s = await layerState(pc);
  return named(pc, s.active ?? s.all[0]?.id ?? 0);
}

/** Group layers (by name, or the active one) under a new group, optionally inside another. */
export async function groupLayers(
  pc: PhotoCraftBackend,
  index: number,
  names: string[] | undefined,
  name?: string,
  into?: string
): Promise<Changed> {
  await pc.editing(index);
  const s = await layerState(pc);
  const ids = names?.length
    ? names.map((n) => pick(s.all, s.active, n).id)
    : [pick(s.all, s.active).id];
  const parent = into !== undefined ? pick(s.all, s.active, into) : undefined;
  if (parent && !parent.group)
    throw new PhotoCraftError(`${parent.name} is not a group.`, 'bad_input');
  // The group is made first; it goes into its parent in a second run, once its id is known.
  return pc.verbCall(async () => {
    const results = await pc.run('Group layers', [layers.targetMany(ids), layers.group(name)]);
    const id = newLayerOf(results[1]);
    if (id === undefined) throw new PhotoCraftError('PhotoCraft made no group.', 'command_failed');
    if (parent) await pc.run('Move group', [layers.moveTo(id, parent.id, 'into')]);
    return named(pc, id);
  });
}

export async function ungroupLayers(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string
): Promise<Changed> {
  const l = await findLayer(pc, index, layer);
  if (!l.group) throw new PhotoCraftError(`${l.name} is not a group.`, 'bad_input');
  await pc.run('Ungroup layers', [layers.ungroup(l.id)]);
  return { id: l.id, name: l.name };
}

export async function rasterizeLayer(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string
): Promise<Changed> {
  const l = await findLayer(pc, index, layer);
  await pc.run('Rasterize layer', [layers.rasterize(l.id)]);
  return named(pc, l.id);
}

/** The selected part of a layer as a new layer, optionally inside a group. */
export async function copySelection(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string,
  into?: string,
  name?: string
): Promise<Changed> {
  await pc.editing(index);
  const s = await layerState(pc);
  if (!s.hasSelection) {
    throw new PhotoCraftError('Nothing is selected to copy. Nothing was changed.', 'bad_input');
  }
  const l = pick(s.all, s.active, layer);
  if (l.group) {
    throw new PhotoCraftError(
      `${l.name} is a group: name one of its layers in layer. Nothing was changed.`,
      'bad_input'
    );
  }
  const parent = into !== undefined ? pick(s.all, s.active, into) : undefined;
  if (parent && !parent.group)
    throw new PhotoCraftError(`${parent.name} is not a group.`, 'bad_input');
  return pc.verbCall(async () => {
    const results = await pc.run('Layer via copy', [layers.target(l.id), layers.copySelection()]);
    const id = newLayerOf(results[1]);
    if (id === undefined) throw new PhotoCraftError('PhotoCraft made no layer.', 'command_failed');
    if (parent) await pc.run('Move layer', [layers.moveTo(id, parent.id, 'into')]);
    if (name) await pc.run('Layer properties', [layers.set(id, { name })]);
    return named(pc, id);
  });
}

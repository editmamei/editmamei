/** layer_mask in PhotoCraft: pixel masks only (PhotoCraft's vector masks come from paths). */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { layerState, pick, restoringSelection, type Changed, type FoundLayer } from './layers.js';
import { channels, layers, masks, select, type Step } from './steps.js';

async function target(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string
): Promise<{ l: FoundLayer; hasSelection: boolean }> {
  await pc.editing(index);
  const s = await layerState(pc);
  return { l: pick(s.all, s.active, layer), hasSelection: s.hasSelection };
}

/** An adjustment or fill layer, which has no mask while it covers the whole canvas. */
const coversAll = (l: FoundLayer) => l.adjustment !== undefined || l.kind === 'Fill';

/** The step that gives such a layer the mask it has in effect: all white. */
const wholeMask = (l: FoundLayer): Step[] =>
  !l.hasMask && coversAll(l) ? [masks.create(l.id, 'revealAll')] : [];

function needsMask(l: FoundLayer): void {
  if (!l.hasMask && !coversAll(l)) {
    throw new PhotoCraftError(
      `${l.name} has no layer mask. Make one with layer_mask create. Nothing was changed.`,
      'bad_input'
    );
  }
}

/** Steps on a mask, done with nothing selected: a selection would confine them to a part of it. */
const onWholeMask = (hasSelection: boolean, steps: Step[]): Step[] =>
  restoringSelection(hasSelection, [...(hasSelection ? [select.deselect()] : []), ...steps]);

export type MaskSource = 'selection' | 'reveal_all' | 'hide_all';

/**
 * A new layer mask, in place of any it had: from the selection (the default when there is one), or
 * all shown or hidden.
 */
export async function createMask(
  pc: PhotoCraftBackend,
  index: number,
  layer: string | undefined,
  source: MaskSource | undefined
): Promise<Changed & { source: MaskSource }> {
  const { l, hasSelection } = await target(pc, index, layer);
  const from = source ?? (hasSelection ? 'selection' : 'reveal_all');
  if (from === 'selection' && !hasSelection) {
    throw new PhotoCraftError(
      'source selection, but nothing is selected. Nothing was changed.',
      'bad_input'
    );
  }
  const kind = {
    selection: 'revealSelection',
    reveal_all: 'revealAll',
    hide_all: 'hideAll',
  } as const;
  // Making the mask uses the selection up.
  await pc.run(
    'Add layer mask',
    restoringSelection(hasSelection, [
      ...(l.hasMask ? [masks.remove(l.id)] : []),
      masks.create(l.id, kind[from]),
    ])
  );
  return { id: l.id, name: l.name, source: from };
}

export async function invertMask(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string
): Promise<Changed> {
  const { l, hasSelection } = await target(pc, index, layer);
  needsMask(l);
  await pc.run(
    'Invert layer mask',
    onWholeMask(hasSelection, [
      ...wholeMask(l),
      layers.target(l.id),
      channels.targetLayerMask(),
      masks.invertTarget(),
      channels.targetComposite(),
    ])
  );
  return { id: l.id, name: l.name };
}

export async function deleteMask(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string
): Promise<Changed & { had: boolean }> {
  const { l } = await target(pc, index, layer);
  needsMask(l);
  if (l.hasMask) await pc.run('Delete layer mask', [masks.remove(l.id)]);
  return { id: l.id, name: l.name, had: l.hasMask };
}

/** Bake the mask into the layer's pixels. */
export async function applyMask(
  pc: PhotoCraftBackend,
  index: number,
  layer?: string
): Promise<Changed> {
  const { l } = await target(pc, index, layer);
  needsMask(l);
  if (coversAll(l)) {
    throw new PhotoCraftError(
      `${l.name} has no pixels for its mask to go into: a mask is applied to a pixel layer. Nothing was changed.`,
      'bad_input'
    );
  }
  await pc.run('Apply layer mask', [masks.apply(l.id)]);
  return { id: l.id, name: l.name };
}

/**
 * A linear fade on the mask: the layer fully shown at `from`, fully hidden at `to`. A layer with
 * no mask gets one in the same step.
 */
export async function gradientMask(
  pc: PhotoCraftBackend,
  index: number,
  layer: string | undefined,
  from: number[],
  to: number[]
): Promise<Changed> {
  const { l, hasSelection } = await target(pc, index, layer);
  const steps = onWholeMask(hasSelection, [
    ...(l.hasMask ? [] : [masks.create(l.id, 'revealAll')]),
    masks.gradient(l.id, from, to),
  ]);
  await pc.run('Mask gradient', steps);
  return { id: l.id, name: l.name };
}

/**
 * A round fade on the mask: the layer fully shown at `center`, fully hidden from `radius` pixels
 * out. Defaults as GIMP's: the document center, and half its shorter side. A layer with no mask
 * gets one in the same step.
 */
export async function radialMask(
  pc: PhotoCraftBackend,
  index: number,
  layer: string | undefined,
  center: number[] | undefined,
  radius: number | undefined
): Promise<Changed & { center: number[]; radius: number }> {
  const doc = await pc.editing(index);
  const d = await readActive(pc);
  const w = Number(d.width ?? doc.width);
  const h = Number(d.height ?? doc.height);
  const { l, hasSelection } = await target(pc, index, layer);
  const c = center ?? [w / 2, h / 2];
  const r = radius ?? Math.min(w, h) / 2;
  const steps = onWholeMask(hasSelection, [
    ...(l.hasMask ? [] : [masks.create(l.id, 'revealAll')]),
    masks.gradient(l.id, c, [c[0] + r, c[1]], 'radial'),
  ]);
  await pc.run('Mask gradient', steps);
  return { id: l.id, name: l.name, center: c, radius: r };
}

export async function setMask(
  pc: PhotoCraftBackend,
  index: number,
  layer: string | undefined,
  o: { enabled?: boolean; linked?: boolean }
): Promise<Changed> {
  const { l, hasSelection } = await target(pc, index, layer);
  needsMask(l);
  const steps: Step[] = [
    ...(o.enabled !== undefined || o.linked !== undefined
      ? restoringSelection(hasSelection && !l.hasMask, wholeMask(l))
      : []),
    ...(o.enabled !== undefined ? [masks.enabled(l.id, o.enabled)] : []),
    ...(o.linked !== undefined ? [masks.linked(l.id, o.linked)] : []),
  ];
  if (!steps.length) {
    throw new PhotoCraftError('layer_mask set needs enabled or linked.', 'bad_input');
  }
  await pc.run('Layer mask options', steps);
  return { id: l.id, name: l.name };
}

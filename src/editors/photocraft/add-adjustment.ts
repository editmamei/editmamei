/** add_adjustment in PhotoCraft: a live adjustment layer. */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { findLayer, layerState, pick } from './layers.js';
import {
  channels,
  layer,
  layers as layerOps,
  masks,
  select,
  type AdjustmentKind,
  type AdjustmentLayerOptions,
  type Step,
} from './steps.js';

export interface AdjustmentRequest extends AdjustmentLayerOptions {
  kind: AdjustmentKind;
  /** The adjustment's own PhotoCraft settings. */
  settings: Record<string, unknown>;
  /** 'selection' masks the layer to the current selection (refused when there is none). */
  mask: 'selection' | 'none';
  /** With mask 'selection': mask everything but the selection. */
  invertMask?: boolean;
  /** Add it above this layer (by name) instead of the selected one. */
  above?: string;
  /** Put it inside this group (by name), at its top. */
  group?: string;
}

export interface AdjustmentAdded {
  layerId: number | null;
  name: string | null;
  masked: boolean;
  /** The settings PhotoCraft applied, as it reports them. */
  applied: unknown;
}

export async function addAdjustment(
  pc: PhotoCraftBackend,
  index: number,
  req: AdjustmentRequest
): Promise<AdjustmentAdded> {
  await pc.editing(index);
  const before = await layerState(pc);
  if (req.mask === 'selection' && !before.hasSelection) {
    throw new PhotoCraftError(
      'The adjustment is to be masked to the selection, but nothing is selected. Nothing was changed.',
      'bad_input'
    );
  }
  if (req.invertMask && req.mask !== 'selection') {
    throw new PhotoCraftError(
      'invert_mask inverts the selection mask, and this adjustment has none. Nothing was changed.',
      'bad_input'
    );
  }
  const above = req.above !== undefined ? pick(before.all, before.active, req.above) : undefined;
  const group = req.group !== undefined ? pick(before.all, before.active, req.group) : undefined;
  if (group && !group.group) {
    throw new PhotoCraftError(`${group.name} is not a group. Nothing was changed.`, 'bad_input');
  }
  // PhotoCraft masks a new adjustment layer to the current selection: clear it for a full layer.
  const steps: Step[] = [
    ...(req.mask === 'none' && before.hasSelection ? [select.deselect()] : []),
    ...(above ? [layerOps.target(above.id)] : []),
    layer.newAdjustment(req.kind, req.settings, {
      name: req.name,
      opacity: req.opacity,
      mode: req.mode,
      clipToPrevious: req.clipToPrevious,
    }),
    // The new layer is the active one: its mask is the edit target for the invert.
    ...(req.invertMask
      ? [channels.targetLayerMask(), masks.invertTarget(), channels.targetComposite()]
      : []),
  ];
  const made = await pc.verbCall(async () => {
    const results = await pc.run(`Add ${req.kind}`, steps);
    const created = results[
      steps.findIndex((x) => x.id.startsWith('layer.newAdjustmentLayer.'))
    ] as { layer?: number } | undefined;
    if (group && created?.layer !== undefined) {
      await pc.run('Move into group', [layerOps.moveTo(created.layer, group.id, 'into')]);
    }
    return created?.layer;
  });
  const added = (await layerState(pc)).all.find((l) => l.id === made);
  return {
    layerId: made ?? null,
    name: added?.name ?? null,
    masked: Boolean(added?.hasMask && req.mask === 'selection'),
    applied: added?.settings ?? null,
  };
}

export interface AdjustmentRetuned {
  layerId: number;
  name: string;
  applied: unknown;
}

/**
 * Re-tune the adjustment layer named `layer`: `settings` gets its current settings and returns
 * the changes (PhotoCraft keeps every setting left out). Its mask stays as it is.
 */
export async function retuneAdjustment(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string,
  kind: AdjustmentKind,
  settings: (current: Record<string, unknown>) => Record<string, unknown>
): Promise<AdjustmentRetuned> {
  const l = await findLayer(pc, index, layerName);
  if (l.adjustment === undefined) {
    throw new PhotoCraftError(`${l.name} is not an adjustment layer.`, 'bad_input');
  }
  if (l.adjustment !== kind) {
    throw new PhotoCraftError(
      `${l.name} is a ${l.adjustment} adjustment, not ${kind}: give its own type.`,
      'bad_input'
    );
  }
  const current = (l.settings ?? {}) as Record<string, unknown>;
  await pc.run(`Re-tune ${kind}`, [layerOps.setAdjustment(l.id, settings(current))]);
  const after = await findLayer(pc, index, l.name);
  return { layerId: l.id, name: l.name, applied: after.settings ?? null };
}

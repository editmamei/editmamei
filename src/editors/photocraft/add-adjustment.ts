/** add_adjustment in PhotoCraft: a live adjustment layer. */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { withArticle } from '../../utils/article.js';
import {
  dropWhiteMask,
  findLayer,
  layerState,
  pick,
  restoringSelection,
  type FoundLayer,
} from './layers.js';
import {
  adjustedBy,
  adjustmentsOn,
  clippedWith,
  editsOn,
  isBottom,
  overClipped,
  shownBy,
} from './stack.js';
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
  /**
   * The layer it is for, by name. It changes that layer alone, unless `group` is given or
   * `clipToPrevious` is false: then it changes what is below it.
   */
  layer?: string;
  /** Put it inside this group (by name), at its top. */
  group?: string;
}

export interface AdjustmentAdded {
  layerId: number;
  name: string | null;
  masked: boolean;
  /** The layer it was made for. */
  on?: string;
  /** The others it changes with that one, where they show: a layer that is clipped shares its base. */
  also?: string[];
  /** The settings PhotoCraft applied, as it reports them. */
  applied: unknown;
}

/**
 * Where a new adjustment goes and whether it is clipped there. One for a named layer goes above the
 * adjustments that layer has and is clipped to it, unless nothing lies below. One that names none goes
 * above the active layer and the edits it has, and changes everything below. Either goes on the
 * retouch copy that covers its layer.
 */
function placeOf(
  s: Awaited<ReturnType<typeof layerState>>,
  req: AdjustmentRequest
): { above?: FoundLayer; clip?: boolean; on?: FoundLayer } {
  if (req.layer !== undefined) {
    const named = pick(s.all, s.active, req.layer);
    if (named.adjustment !== undefined) return { above: named, clip: req.clipToPrevious };
    const on = shownBy(s.all, named);
    if (req.group !== undefined) return { above: on, clip: req.clipToPrevious };
    if (req.clipToPrevious === false) {
      return { above: overClipped(s.all, editsOn(s.all, on)), clip: false };
    }
    const clip = req.clipToPrevious ?? !isBottom(s.all, on);
    return { above: adjustmentsOn(s.all, on, clip), clip, on };
  }
  const active = s.all.find((l) => l.id === s.active);
  const on = active?.adjustment === undefined ? active : adjustedBy(s.all, active);
  if (!on || on.group || req.group !== undefined) return { clip: req.clipToPrevious };
  return { above: editsOn(s.all, shownBy(s.all, on)), clip: req.clipToPrevious };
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
  const place = placeOf(before, req);
  const group = req.group !== undefined ? pick(before.all, before.active, req.group) : undefined;
  if (group && !group.group) {
    throw new PhotoCraftError(`${group.name} is not a group. Nothing was changed.`, 'bad_input');
  }
  // PhotoCraft puts a layer made with a group selected inside the group: moved above it after.
  const overGroup = place.above?.group === true && !group ? place.above : undefined;
  // PhotoCraft masks a new adjustment layer to the current selection, and uses it up: cleared for a
  // full layer, and put back either way.
  const steps: Step[] = restoringSelection(before.hasSelection, [
    ...(req.mask === 'none' && before.hasSelection ? [select.deselect()] : []),
    ...(place.above ? [layerOps.target(place.above.id)] : []),
    layer.newAdjustment(req.kind, req.settings, {
      name: req.name,
      opacity: req.opacity,
      mode: req.mode,
      ...(overGroup ? {} : { clipToPrevious: place.clip }),
    }),
    // The new layer is the active one: its mask is the edit target for the invert.
    ...(req.invertMask
      ? [channels.targetLayerMask(), masks.invertTarget(), channels.targetComposite()]
      : []),
  ]);
  const made = await pc.verbCall(async () => {
    const results = await pc.run(`Add ${req.kind}`, steps);
    const created = results[
      steps.findIndex((x) => x.id.startsWith('layer.newAdjustmentLayer.'))
    ] as { layer?: number } | undefined;
    const id = created?.layer;
    if (id === undefined) {
      throw new PhotoCraftError('PhotoCraft made no adjustment layer.', 'command_failed');
    }
    if (group) await pc.run('Move into group', [layerOps.moveTo(id, group.id, 'into')]);
    if (overGroup) {
      await pc.run('Move above group', [
        layerOps.moveTo(id, overGroup.id, 'above'),
        ...(place.clip ? [layerOps.set(id, { clipped: true })] : []),
      ]);
    }
    if (req.mask === 'none') await dropWhiteMask(pc, id);
    return id;
  });
  const added = (await layerState(pc)).all.find((l) => l.id === made);
  const also = place.on ? clippedWith(before.all, place.on).map((l) => l.name) : [];
  return {
    layerId: made,
    name: added?.name ?? null,
    masked: Boolean(added?.hasMask && req.mask === 'selection'),
    ...(place.on ? { on: place.on.name } : {}),
    ...(also.length ? { also } : {}),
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
      `${l.name} is ${withArticle(l.adjustment)} adjustment, not ${kind}: give its own type.`,
      'bad_input'
    );
  }
  const current = (l.settings ?? {}) as Record<string, unknown>;
  await pc.run(`Re-tune ${kind}`, [layerOps.setAdjustment(l.id, settings(current))]);
  const after = await findLayer(pc, index, l.name);
  return { layerId: l.id, name: l.name, applied: after.settings ?? null };
}

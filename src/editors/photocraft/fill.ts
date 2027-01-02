/**
 * fill in PhotoCraft: paint a color into a pixel layer (inside the selection), recolor a solid
 * color fill in place, or add an editable color or gradient fill layer, placed and masked as an
 * adjustment layer is.
 */
import {
  PhotoCraftError,
  PhotoCraftUnansweredError,
  type PhotoCraftBackend,
} from '../../backends/photocraft/backend.js';
import { withArticle } from '../../utils/article.js';
import {
  dropWhiteMask,
  findLayer,
  layerState,
  pick,
  restoringSelection,
  type ShapeInfo,
} from './layers.js';
import { overClipped, shownBy } from './stack.js';
import {
  BLEND_NAMES,
  channels,
  fillColor,
  layer,
  layers,
  masks,
  select,
  type Step,
} from './steps.js';

export interface FillLayerRequest {
  /** The command that makes the layer (newSolidFill, newGradientFill or newGradientFillAt). */
  make: Step;
  /** 'selection' masks the layer to the current selection; 'none' fills the whole canvas. */
  mask: 'selection' | 'none';
  invertMask?: boolean;
  /** Add it above this layer (by name) instead of the selected one. */
  above?: string;
  /** Put it inside this group (by name), at its top. */
  group?: string;
  name?: string;
  /** 0..1 */
  opacity?: number;
  /** PhotoCraft's blend mode name. */
  blend?: string;
}

export interface FillLayerAdded {
  layerId: number;
  name: string;
  masked: boolean;
}

export async function addFillLayer(
  pc: PhotoCraftBackend,
  index: number,
  req: FillLayerRequest
): Promise<FillLayerAdded> {
  await pc.editing(index);
  const before = await layerState(pc);
  if (req.mask === 'selection' && !before.hasSelection && req.invertMask) {
    throw new PhotoCraftError('invert_mask needs a selection. Nothing was changed.', 'bad_input');
  }
  const named = req.above !== undefined ? pick(before.all, before.active, req.above) : undefined;
  // Over the retouch copy that covers the layer, and over what is clipped to it.
  const above = named && overClipped(before.all, shownBy(before.all, named));
  const group = req.group !== undefined ? pick(before.all, before.active, req.group) : undefined;
  if (group && !group.group) {
    throw new PhotoCraftError(`${group.name} is not a group. Nothing was changed.`, 'bad_input');
  }
  const masked = req.mask === 'selection' && before.hasSelection;
  // The selection becomes the layer's mask, and PhotoCraft uses it up: put back after.
  const steps: Step[] = restoringSelection(before.hasSelection, [
    ...(req.mask === 'none' && before.hasSelection ? [select.deselect()] : []),
    ...(above ? [layers.target(above.id)] : []),
    req.make,
    ...(req.invertMask
      ? [channels.targetLayerMask(), masks.invertTarget(), channels.targetComposite()]
      : []),
  ]);
  const id = await pc.verbCall(async () => {
    const results = await pc.run('Add fill layer', steps);
    const made = (results[steps.indexOf(req.make)] as { layer?: number } | null)?.layer;
    if (made === undefined)
      throw new PhotoCraftError('PhotoCraft made no layer.', 'command_failed');
    const props = {
      ...(req.name !== undefined ? { name: req.name } : {}),
      ...(req.opacity !== undefined ? { opacity: req.opacity } : {}),
      ...(req.blend !== undefined ? { blend: BLEND_NAMES[req.blend] ?? req.blend } : {}),
    };
    const after: Step[] = [
      ...(Object.keys(props).length ? [layers.set(made, props)] : []),
      ...(group ? [layers.moveTo(made, group.id, 'into')] : []),
      // PhotoCraft puts a layer made with a group selected inside the group.
      ...(above?.group && !group ? [layers.moveTo(made, above.id, 'above')] : []),
    ];
    if (after.length) await pc.run('Set fill layer', after);
    if (!masked) await dropWhiteMask(pc, made);
    return made;
  });
  const added = (await layerState(pc)).all.find((l) => l.id === id);
  return { layerId: id, name: added?.name ?? req.name ?? '', masked };
}

/**
 * fill color: a solid color fill (or shape) layer is recolored in place; a pixel layer is painted,
 * inside the selection when there is one.
 */
export async function fillWithColor(
  pc: PhotoCraftBackend,
  index: number,
  color: string,
  layerName?: string
): Promise<{ name: string; recolored: boolean }> {
  const l = await findLayer(pc, index, layerName);
  if (l.kind === 'Shape') {
    const { fill } = await pc.command<ShapeInfo>('shape.info', { layer: l.id });
    if (fill && typeof fill !== 'string') {
      throw new PhotoCraftError(
        `${l.name} is a shape with a gradient or pattern: color recolors a solid color fill or shape layer, or paints a pixel layer.`,
        'bad_input'
      );
    }
    await pc.run('Recolor shape', [layer.setShapeFill(l.id, color)]);
    return { name: l.name, recolored: true };
  }
  if (l.kind === 'Fill') {
    try {
      await pc.run('Recolor fill', [layer.setSolidFill(l.id, color)]);
    } catch (e) {
      // Only PhotoCraft refusing the step says anything about the layer.
      if (e instanceof PhotoCraftUnansweredError) throw e;
      if (e instanceof PhotoCraftError && e.code !== 'command_failed') throw e;
      throw new PhotoCraftError(
        `${l.name} is a gradient or pattern fill: color recolors a solid color fill or shape layer, or paints a pixel layer. (${e instanceof Error ? e.message : String(e)})`,
        'bad_input'
      );
    }
    return { name: l.name, recolored: true };
  }
  if (l.kind !== 'Pixel') {
    throw new PhotoCraftError(
      `${l.name} is ${withArticle(l.group ? 'group' : (l.adjustment ?? l.kind).toLowerCase())} layer: color paints a pixel layer or recolors a color fill.`,
      'bad_input'
    );
  }
  await pc.run('Fill', [layers.target(l.id), fillColor(color)]);
  return { name: l.name, recolored: false };
}

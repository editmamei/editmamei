/**
 * add_effect, manage_filters and bake in PhotoCraft. Filters run as Smart Filters, as in
 * Photoshop: a filter run on a smart object stays on it, editable (`layer.smartFilter.*`, by its
 * index from the bottom), and a layer that isn't one is converted first. A baked effect changes
 * the pixels of a pixel layer, inside the selection.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { withArticle } from '../../utils/article.js';
import { readActive } from './inspect.js';
import {
  findEditLayer,
  findWorkLayer,
  layerState,
  restoringSelection,
  type FoundLayer,
} from './layers.js';
import { BLEND_NAMES, layers, select, step, type Step } from './steps.js';

/** One Smart Filter as PhotoCraft's doc_inspect lists it. */
export interface SmartFilter {
  command: string;
  params: Record<string, unknown>;
  visible: boolean;
  /** 0..1 */
  opacity: number;
  blend: string;
}

export interface EffectRequest {
  command: string;
  params: Record<string, unknown>;
  /** Keep it editable as a Smart Filter (the layer becomes a smart object if it isn't one). */
  smart: boolean;
  /** Apply it, baked, to a copy of the layer; the original stays as it is. */
  onCopy?: boolean;
  /** 0..1: a Smart Filter's opacity, or how much of a baked effect is kept. */
  opacity?: number;
  /** Commands that only bake (they change pixels and have no Smart Filter form). */
  bakeOnly?: boolean;
  /**
   * What it covers while something is selected: the selection (the default), all but it, or the
   * whole layer. The selection is as it was afterwards.
   */
  area?: 'selection' | 'rest' | 'whole';
}

export const SMART = 'Smart Object';

export const sf = {
  convert: (layer: number) => step('filter.convertForSmartFilters', { layer }),
  setParams: (layer: number, index: number, params: Record<string, unknown>) =>
    step('layer.smartFilter.setParams', { layer, index, params }),
  visible: (layer: number, index: number, visible: boolean) =>
    step('layer.smartFilter.setVisible', { layer, index, visible }),
  remove: (layer: number, index: number) => step('layer.smartFilter.delete', { layer, index }),
  blend: (layer: number, index: number, blend?: string, opacity?: number) =>
    step('layer.smartFilter.blendingOptions', { layer, index, blend, opacity }),
  rasterize: (layer: number) => step('layer.rasterize.smartObject', { layer }),
};

/** The Smart Filters on layer `id` of the active document, bottom first. */
export async function filtersOf(pc: PhotoCraftBackend, id: number): Promise<SmartFilter[]> {
  const d = (await readActive(pc)) as { layers?: unknown[] };
  const find = (list: unknown[] = []): { smartFilters?: SmartFilter[] } | undefined => {
    for (const l of list as Array<{ id: number; children?: unknown[] }>) {
      if (l.id === id) return l as { smartFilters?: SmartFilter[] };
      const inner = find(l.children);
      if (inner) return inner;
    }
    return undefined;
  };
  return find(d.layers)?.smartFilters ?? [];
}

export interface Applied {
  layer: string;
  /** Its place among the layer's Smart Filters, from 1 at the bottom; absent when baked. */
  filterId?: number;
  smart: boolean;
}

/** A layer by its name, or one the caller has found: another may have the same name. */
export type LayerRef = string | FoundLayer | undefined;

/**
 * Whether the layer's Smart Filters are held to a part of it. They share one mask, made by the
 * first when something is selected, and PhotoCraft doesn't list it: only a step that needs one
 * tells. That step turns on a mask someone turned off, so a caller that finds one must refuse.
 */
export async function filtersMasked(pc: PhotoCraftBackend, layer: number): Promise<boolean> {
  try {
    // By run, so a call that is refused after this is stepped back with it.
    await pc.run('Look for a filter mask', [
      step('layer.smartFilter.disableFilterMask', { layer, enabled: true }),
    ]);
    return true;
  } catch (e) {
    if (e instanceof PhotoCraftError && /no filter mask/.test(e.message)) return false;
    throw e;
  }
}

/**
 * Refuses a live effect that would not land where the call says: a layer's live effects share one
 * mask, so a later one goes wherever the first went. `what` names the effect. `instead` is another way
 * than baking them, `unmasked` one that only helps where the effects there cover the whole layer.
 */
export async function assertOwnMask(
  pc: PhotoCraftBackend,
  on: FoundLayer,
  masked: boolean,
  what: string,
  { instead = '', unmasked = '' }: { instead?: string; unmasked?: string } = {}
): Promise<void> {
  if (!Array.isArray(on.raw.smartFilters) || !on.raw.smartFilters.length) return;
  const shared = `and PhotoCraft gives all of a layer's live effects one mask, so ${what}`;
  if (await filtersMasked(pc, on.id)) {
    throw new PhotoCraftError(
      `"${on.name}" has live effects kept to an earlier selection, ${shared} would be kept to that one too. Bake them first (bake op=in_place)${instead}. Nothing was changed.`,
      'bad_input'
    );
  }
  if (masked) {
    throw new PhotoCraftError(
      `"${on.name}" has live effects, ${shared} can't be kept to the selection there. Bake them first (bake op=in_place)${instead}${unmasked}. Nothing was changed.`,
      'bad_input'
    );
  }
}

export async function applyEffect(
  pc: PhotoCraftBackend,
  index: number,
  layer: LayerRef,
  req: EffectRequest
): Promise<Applied> {
  const l = typeof layer === 'object' ? layer : await findEditLayer(pc, index, layer);
  if (l.group) {
    throw new PhotoCraftError(
      `${l.name} is a group: effects go on a layer. Nothing was changed.`,
      'bad_input'
    );
  }
  if (l.adjustment !== undefined) {
    throw new PhotoCraftError(
      `${l.name} is an adjustment layer, with no pixels for an effect: name the photo layer in layer. Nothing was changed.`,
      'bad_input'
    );
  }
  if (req.onCopy) return pc.verbCall(() => onCopy(pc, l, req));
  const smart = req.smart && !req.bakeOnly;
  if (!smart && l.kind === SMART) {
    throw new PhotoCraftError(
      `${l.name} is a smart object, so effects on it stay editable: bake op=in_place first to change its pixels, or leave smart out.`,
      'bad_input'
    );
  }
  const area = req.area ?? 'selection';
  const selected = area !== 'selection' && (await layerState(pc)).hasSelection;
  const steps: Step[] = restoringSelection(selected, [
    ...(selected ? [area === 'rest' ? select.inverse() : select.deselect()] : []),
    layers.target(l.id),
    ...(smart && l.kind !== SMART ? [sf.convert(l.id)] : []),
    step(req.command, req.params),
    ...(!smart && req.opacity !== undefined
      ? [step('edit.fade', { opacity: Math.round(req.opacity * 100) })]
      : []),
  ]);
  return pc.verbCall(async () => {
    await pc.run('Add effect', steps);
    if (!smart) return { layer: l.name, smart: false };
    // Converting keeps the layer's id in PhotoCraft; read the active one to be sure.
    const s = await layerState(pc);
    const id = s.active ?? l.id;
    const count = (await filtersOf(pc, id)).length;
    if (req.opacity !== undefined)
      await pc.run('Effect opacity', [sf.blend(id, count - 1, undefined, req.opacity)]);
    const name = s.all.find((x) => x.id === id)?.name ?? l.name;
    return { layer: name, filterId: count, smart: true };
  });
}

async function onCopy(pc: PhotoCraftBackend, l: FoundLayer, req: EffectRequest): Promise<Applied> {
  const [r] = await pc.run('Duplicate layer', [layers.duplicate(l.id)]);
  const copy = (r as { layer?: number } | null)?.layer;
  if (copy === undefined) throw new PhotoCraftError('PhotoCraft made no copy.', 'command_failed');
  await pc.run('Add effect', [
    layers.target(copy),
    ...(l.kind === SMART ? [sf.rasterize(copy)] : []),
    step(req.command, req.params),
  ]);
  const name = (await layerState(pc)).all.find((x) => x.id === copy)?.name ?? '';
  return { layer: name, smart: false };
}

/** A Smart Filter by its filter_id (1 at the bottom), refusing one the layer doesn't have. */
async function filterAt(
  pc: PhotoCraftBackend,
  index: number,
  ref: LayerRef,
  filterId: number
): Promise<{ layer: FoundLayer; filters: SmartFilter[]; filter: SmartFilter }> {
  const layer = typeof ref === 'object' ? ref : await findWorkLayer(pc, index, ref);
  const filters = await filtersOf(pc, layer.id);
  const filter = filters[filterId - 1];
  if (!filter) {
    throw new PhotoCraftError(
      filters.length
        ? `"${layer.name}" has ${filters.length} Smart Filter${filters.length > 1 ? 's' : ''}: filter_id runs from 1 to ${filters.length}. manage_filters list shows them.`
        : `"${layer.name}" has no Smart Filters.`,
      'bad_input'
    );
  }
  return { layer, filters, filter };
}

/**
 * Re-tune Smart Filter `filterId`: `check` refuses one of another kind and gives the settings
 * to merge into its own.
 */
export async function retuneEffect(
  pc: PhotoCraftBackend,
  index: number,
  ref: LayerRef,
  filterId: number,
  check: (f: SmartFilter) => Record<string, unknown>,
  opacity?: number
): Promise<Applied> {
  const { layer, filter } = await filterAt(pc, index, ref, filterId);
  const params = check(filter);
  const steps: Step[] = [
    ...(Object.keys(params).length ? [sf.setParams(layer.id, filterId - 1, params)] : []),
    ...(opacity !== undefined ? [sf.blend(layer.id, filterId - 1, undefined, opacity)] : []),
  ];
  if (steps.length) await pc.run('Edit Smart Filter', steps);
  return { layer: layer.name, filterId, smart: true };
}

/** The verbs' blend mode name for PhotoCraft's. */
export const verbBlend = (pcName: string) => pcName.toLowerCase().replace(/ /g, '_');

export async function listEffects(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<{ layer: string; filters: SmartFilter[] }> {
  const layer = await findWorkLayer(pc, index, layerName);
  return { layer: layer.name, filters: await filtersOf(pc, layer.id) };
}

export async function showEffect(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  filterId: number,
  visible: boolean
): Promise<string> {
  const { layer } = await filterAt(pc, index, layerName, filterId);
  await pc.run(visible ? 'Show Smart Filter' : 'Hide Smart Filter', [
    sf.visible(layer.id, filterId - 1, visible),
  ]);
  return layer.name;
}

export async function removeEffects(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  filterIds: number[]
): Promise<string> {
  const ids = [...new Set(filterIds)].sort((a, b) => b - a);
  let name = '';
  for (const id of ids) name = (await filterAt(pc, index, layerName, id)).layer.name;
  const layer = await findWorkLayer(pc, index, layerName);
  // Highest first: removing one shifts the ids above it.
  await pc.run(
    'Delete Smart Filter',
    ids.map((id) => sf.remove(layer.id, id - 1))
  );
  return name;
}

export async function blendEffect(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  filterId: number,
  blend?: string,
  opacity?: number
): Promise<string> {
  const { layer } = await filterAt(pc, index, layerName, filterId);
  const mode = blend !== undefined ? (BLEND_NAMES[blend] ?? blend) : undefined;
  await pc.run('Smart Filter Blending Options', [sf.blend(layer.id, filterId - 1, mode, opacity)]);
  return layer.name;
}

/** bake in_place: a smart object's Smart Filters and contents become the layer's pixels. */
export async function bakeInPlace(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<string> {
  const l = await findWorkLayer(pc, index, layerName);
  if (l.kind !== SMART) {
    throw new PhotoCraftError(
      `${l.name} is ${withArticle(l.group ? 'group' : l.kind.toLowerCase())} layer, not a smart object: it has no live effects to bake.`,
      'bad_input'
    );
  }
  await pc.run('Rasterize Smart Object', [sf.rasterize(l.id)]);
  return l.name;
}

/** bake in_place all: every layer with Smart Filters, as bakeInPlace. Returns their names. */
export async function bakeAll(pc: PhotoCraftBackend, index: number): Promise<string[]> {
  await pc.editing(index);
  const live = (await layerState(pc)).all.filter(
    (l) => Array.isArray(l.raw.smartFilters) && l.raw.smartFilters.length > 0
  );
  if (live.length) {
    await pc.run(
      'Rasterize Smart Objects',
      live.map((l) => sf.rasterize(l.id))
    );
    const left = (await layerState(pc)).all.filter(
      (l) => Array.isArray(l.raw.smartFilters) && l.raw.smartFilters.length > 0
    );
    if (left.length) {
      throw new PhotoCraftError(
        `PhotoCraft left the live effects of ${left.map((l) => l.name).join(', ')}.`,
        'command_failed'
      );
    }
  }
  return live.map((l) => l.name);
}

/**
 * bake new_layer: a new pixel layer above `layerName` with its whole look (its Smart Filters,
 * the layers clipped to it, its style); the original stays. Every other layer is hidden, the
 * visible result stamped above the top of its clipping group, and the visibility put back.
 */
export async function bakeToNewLayer(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<string> {
  const l = await findWorkLayer(pc, index, layerName);
  const s = await layerState(pc);
  const keep = lookOf(l, s.all);
  const hide = s.all.filter((x) => x.visible && !keep.has(x.id) && !inside(x, l, keep, s.all));
  const top = s.all.find((x) => keep.has(x.id) && x.parent === l.parent) ?? l;
  const name = `${l.name} baked`;
  return pc.verbCall(async () => {
    const results = await pc.run('Bake to new layer', [
      ...hide.map((x) => layers.set(x.id, { visible: false })),
      layers.target(top.id),
      layers.stampVisible(),
      ...hide.map((x) => layers.set(x.id, { visible: true })),
    ]);
    const made = (results[hide.length + 1] as { layer?: number } | null)?.layer;
    if (made === undefined)
      throw new PhotoCraftError('PhotoCraft stamped no layer.', 'command_failed');
    const stamped = (await layerState(pc)).all.find((x) => x.id === made);
    await pc.run('Name baked layer', [
      ...(stamped?.clipped ? [step('layer.releaseClippingMask', { layer: made })] : []),
      layers.set(made, { name }),
    ]);
    return name;
  });
}

/** `l`, the groups around it and the layers clipped to it: what its look is made of. */
function lookOf(l: FoundLayer, all: FoundLayer[]): Set<number> {
  const keep = new Set<number>([l.id]);
  for (let p = l.parent; p !== null; p = all.find((x) => x.id === p)?.parent ?? null) keep.add(p);
  // The layers clipped to l sit right above it in its list (walk order is top first).
  const siblings = all.filter((x) => x.parent === l.parent);
  for (let i = siblings.findIndex((x) => x.id === l.id) - 1; i >= 0 && siblings[i]!.clipped; i--) {
    keep.add(siblings[i]!.id);
  }
  return keep;
}

/** A layer inside `l` (a group) or inside a group clipped to it shows with it. */
function inside(x: FoundLayer, l: FoundLayer, keep: Set<number>, all: FoundLayer[]): boolean {
  for (let p = x.parent; p !== null; p = all.find((y) => y.id === p)?.parent ?? null) {
    if (p === l.id) return true;
    if (keep.has(p) && all.find((y) => y.id === p)?.clipped) return true;
  }
  return false;
}

/** Document `index`'s canvas size (made active first). */
export async function canvasSize(
  pc: PhotoCraftBackend,
  index: number
): Promise<{ width: number; height: number }> {
  await pc.editing(index);
  const d = await readActive(pc);
  return { width: Number(d.width), height: Number(d.height) };
}

/**
 * The retouch family in Photoshop. fill, patch and move run Photoshop's content-aware commands on
 * the selection; a region becomes that selection first, cut down to the selection already there,
 * and the selection is put back as it was afterwards.
 * heal and clone stroke Photoshop's own Healing Brush and Clone Stamp, which the selection
 * confines natively. spot_heal has no scriptable Photoshop tool, so it isn't bound here.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { AM, script, targetLayer } from '../../adapters/photoshop-lib.js';
import { sc, withFields } from '../../adapters/util.js';
import type { ToolResult } from '../../../core/tool-registry.js';
import { ltrb } from '../core/photoshop.js';
import { labelKey } from '../core/named-object.js';

type Args = Record<string, unknown>;
type Box = { x: number; y: number; width: number; height: number };

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

/** Whether the active document has a selection, read without the DOM (which can't catch it). */
const SELECTION_PROBE = `var __sr=new ActionReference();__sr.putProperty(c('Prpr'),c('fsel'));__sr.putEnumerated(c('Dcmn'),c('Ordn'),c('Trgt'));`;

export const HAS_SELECTION = `${AM}
${SELECTION_PROBE}
return {has_selection:executeActionGet(__sr).hasKey(c('fsel'))};`;

/** The channel that holds the selection a region was cut from, until it is put back. */
export const AREA_CHANNEL = 'editmamei-retouch-area';

/**
 * Put the selection back as it was before areaScript: the saved one when there was one, else none.
 * The saved channel is removed.
 */
export const RESTORE_AREA = `var __d=app.activeDocument;var __ach=null;
try{__ach=__d.channels.getByName('${AREA_CHANNEL}');}catch(e){}
if(__ach){__d.selection.load(__ach);__ach.remove();}else{__d.selection.deselect();}
return {restored:true};`;

/**
 * Select `region`, intersected with the selection when there is one, so a selection confines the
 * repair. That selection is saved first, for RESTORE_AREA. Reports whether anything is left
 * selected; when nothing is, the selection is already put back.
 */
export function areaScript(region: Box): string {
  const { left, top, right, bottom } = ltrb(region);
  return `${AM}
${SELECTION_PROBE}
var __d=app.activeDocument;
try{__d.channels.getByName('${AREA_CHANNEL}').remove();}catch(e){}
var had=executeActionGet(__sr).hasKey(c('fsel'));
if(had){var __ach=__d.channels.add();__ach.name='${AREA_CHANNEL}';__d.selection.store(__ach);__d.activeChannels=__d.componentChannels;}
function __back(){${RESTORE_AREA.replace('return {restored:true};', '')}}
var d=new ActionDescriptor();var s=new ActionReference();s.putProperty(c('Chnl'),c('fsel'));d.putReference(c('null'),s);
var b=new ActionDescriptor();b.putUnitDouble(c('Top '),c('#Pxl'),${top});b.putUnitDouble(c('Left'),c('#Pxl'),${left});
b.putUnitDouble(c('Btom'),c('#Pxl'),${bottom});b.putUnitDouble(c('Rght'),c('#Pxl'),${right});
d.putObject(c('T   '),c('Rctn'),b);
try{executeAction(c(had?'IntW':'setd'),d,DialogModes.NO);}catch(e){__back();return {selected:false,confined:had};}
if(!executeActionGet(__sr).hasKey(c('fsel'))){__back();return {selected:false,confined:had};}
return {selected:true,confined:had};`;
}

/** Refuse a verb that can't be confined to a selection while one exists. */
export async function refuseWithSelection(ctx: BindContext, why: string): Promise<void> {
  const r = (await script(ctx, HAS_SELECTION)) as { has_selection?: boolean } | undefined;
  if (r?.has_selection === true) {
    throw new VerbError(
      `${why}, so it can't be confined to the selection. Clear it with select mode=none first.`,
      'unsupported_op',
      { editor: 'photoshop' }
    );
  }
}

/**
 * Make the area the selection: region cut to the current selection, or the selection itself.
 * True when it changed the selection, which RESTORE_AREA then puts back.
 */
async function useArea(ctx: BindContext, a: Args): Promise<boolean> {
  if (a.region === undefined) return false;
  const r = (await script(ctx, areaScript(a.region as Box))) as { selected?: boolean } | undefined;
  if (r?.selected === false) {
    throw new VerbError(
      'region lies outside the selection, so nothing is left to repair. Clear the selection with select mode=none, or give a region inside it.',
      'bad_input'
    );
  }
  return true;
}

/** The layer the editor painted, under the shared key. */
export function namedLayer(r: ToolResult, key: string): ToolResult {
  if (r.isError) return r;
  const name = sc(r)[key];
  return typeof name === 'string' ? withFields(r, { layer: name }) : r;
}

const inPlace = (a: Args) =>
  a.in_place !== undefined ? { apply_to_active_layer: a.in_place === true } : {};

const offset = (a: Args) => {
  const [dx, dy] = a.offset_px as number[];
  return { offset_x: dx, offset_y: dy };
};

const sliders = (a: Args) => ({
  ...(a.structure !== undefined ? { patch_structure: a.structure } : {}),
  ...(a.color_amount !== undefined ? { patch_color: a.color_amount } : {}),
  ...(a.smoothing !== undefined ? { heal_smooth_factor: a.smoothing } : {}),
  ...(a.sample_all_layers !== undefined ? { sample_all_layers: a.sample_all_layers } : {}),
  ...(a.respect_transparency !== undefined ? { transparent: a.respect_transparency } : {}),
});

/** One content-aware command on the area. */
const contentAware = (method: string, args: (a: Args) => Args): Binding =>
  bind('ps_retouch', async (a, ctx) => {
    await targetLayer(ctx, a);
    const area = await useArea(ctx, a);
    let r: ToolResult;
    try {
      r = await ctx.invoke('ps_retouch', { method, ...args(a), ...inPlace(a) });
    } catch (e) {
      if (area) await script(ctx, RESTORE_AREA).catch(() => undefined);
      throw e;
    }
    if (area) await script(ctx, RESTORE_AREA);
    return namedLayer(r, 'target_layer_name');
  });

/**
 * A stroke as Photoshop's path anchors. A one-point stroke becomes a one-pixel stroke, because a
 * Photoshop path needs two anchors.
 */
export function strokePath(points: number[][]): { x: number; y: number }[] {
  const pts = points.length === 1 ? [points[0], [points[0][0] + 1, points[0][1]]] : points;
  return pts.map(([x, y]) => ({ x, y }));
}

/** Heal or clone along the stroke, sampling offset_px from its first point. */
const stroke = (tool: 'healing_brush' | 'clone_stamp'): Binding =>
  bind('ps_apply_brush_stroke', async (a, ctx) => {
    if (a.source_layer !== undefined) {
      throw new VerbError(
        'Sampling from another layer isn’t available through Editmamei yet in Photoshop: leave out source_layer, or use GIMP.',
        'unsupported_field',
        { editor: 'photoshop', fields: ['source_layer'] }
      );
    }
    await targetLayer(ctx, a);
    const points = a.points as number[][];
    const [dx, dy] = a.offset_px as number[];
    const r = await ctx.invoke('ps_apply_brush_stroke', {
      tool,
      path: strokePath(points),
      brush_size: Math.max(1, Math.round(Number(a.size_px ?? 20))),
      ...(a.hardness_pct !== undefined ? { hardness_pct: a.hardness_pct } : {}),
      ...(a.opacity !== undefined ? { opacity_pct: a.opacity } : {}),
      ...(a.flow !== undefined ? { flow_pct: a.flow } : {}),
      ...(a.brush !== undefined ? { brush_preset: a.brush } : {}),
      source_point: { x: points[0][0] + dx, y: points[0][1] + dy },
      ...inPlace(a),
    });
    return namedLayer(r, 'target_layer_name');
  });

// ── find_objects ────────────────────────────────────────────────────────────

/** [x1, y1, x2, y2] as the shared region, in whole pixels. */
export function boxOf(bbox: unknown): Box | undefined {
  if (!Array.isArray(bbox) || bbox.length !== 4) return undefined;
  const [x1, y1, x2, y2] = bbox.map(Number);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return undefined;
  const x = Math.round(x1);
  const y = Math.round(y1);
  return { x, y, width: Math.round(x2) - x, height: Math.round(y2) - y };
}

const round2 = (v: unknown) => Math.round(Number(v) * 100) / 100;

type Found = { bbox?: unknown; confidence?: unknown; label?: unknown };

/** Count each label, most common first: "person 2, dog 1". */
export function tally(objects: { label: string }[]): string {
  const n = new Map<string, number>();
  for (const o of objects) n.set(o.label, (n.get(o.label) ?? 0) + 1);
  return [...n.entries()]
    .sort((p, q) => q[1] - p[1])
    .map(([l, c]) => `${l} ${c}`)
    .join(', ');
}

/** ps_detect's result with boxes as regions, objects narrowed to `label`. */
export function foundObjects(r: ToolResult, a: Args): ToolResult {
  const s = sc(r);
  const kind = String(a.kind ?? 'both');
  const want = typeof a.label === 'string' ? labelKey(a.label) : undefined;
  const faces = ((s.faces as Found[] | undefined) ?? []).map((f) => ({
    box: boxOf(f.bbox),
    confidence: round2(f.confidence),
  }));
  const objects = ((s.objects as Found[] | undefined) ?? [])
    .map((o) => ({ label: String(o.label), box: boxOf(o.bbox), confidence: round2(o.confidence) }))
    .filter((o) => want === undefined || labelKey(o.label) === want);
  const parts: string[] = [];
  if (kind !== 'objects') parts.push(`${faces.length} face${faces.length === 1 ? '' : 's'}`);
  if (kind !== 'faces') {
    const t = tally(objects);
    parts.push(`${objects.length} object${objects.length === 1 ? '' : 's'}${t ? ` (${t})` : ''}`);
  }
  const text = `Found ${parts.join(' and ')}. Each box is {x, y, width, height} in document pixels.`;
  const images = (r.content ?? []).filter((c) => c.type === 'image');
  return {
    content: [...images, { type: 'text', text }],
    structuredContent: {
      ...(kind !== 'objects' ? { faces } : {}),
      ...(kind !== 'faces' ? { objects } : {}),
      ...(s.image ? { size: s.image } : {}),
    },
  };
}

const findObjects = bind('ps_detect', async (a, ctx) => {
  const kind = String(a.kind ?? 'both');
  if (a.label !== undefined && kind === 'faces') {
    throw new VerbError('label narrows objects; leave it out with kind faces.', 'bad_input');
  }
  const conf = a.min_confidence;
  if (
    conf !== undefined &&
    (a.min_face_confidence !== undefined || a.min_object_confidence !== undefined)
  ) {
    throw new VerbError(
      'Give min_confidence, or min_face_confidence and min_object_confidence, not both.',
      'bad_input'
    );
  }
  if (kind === 'objects' && a.min_face_confidence !== undefined) {
    throw new VerbError(
      'min_face_confidence is for faces: leave it out with kind objects.',
      'bad_input'
    );
  }
  if (kind === 'faces' && a.min_object_confidence !== undefined) {
    throw new VerbError(
      'min_object_confidence is for objects: leave it out with kind faces.',
      'bad_input'
    );
  }
  const face = a.min_face_confidence ?? conf;
  const object = a.min_object_confidence ?? conf;
  const r = await ctx.invoke('ps_detect', {
    target: kind,
    ...(face !== undefined && kind !== 'objects' ? { face_threshold: face } : {}),
    ...(object !== undefined && kind !== 'faces' ? { object_threshold: object } : {}),
    ...(a.max_px !== undefined ? { max_dimension: a.max_px } : {}),
    ...(a.max_objects !== undefined ? { max_objects: a.max_objects } : {}),
    ...(a.show_boxes !== undefined ? { annotate: a.show_boxes } : {}),
  });
  return r.isError ? r : foundObjects(r, a);
});

export const photoshopRetouch: AdapterBindings = {
  retouch: {
    fill: contentAware('content_aware_fill', (a) => ({
      ...(a.color_adaptation !== undefined ? { color_adaptation: a.color_adaptation } : {}),
      ...(a.rotate !== undefined ? { rotate: a.rotate } : {}),
      ...(a.scale !== undefined ? { scale: a.scale } : {}),
      ...(a.mirror !== undefined ? { mirror: a.mirror } : {}),
      ...(a.opacity !== undefined ? { opacity: a.opacity } : {}),
      ...(a.blend_mode !== undefined ? { blend_mode: a.blend_mode } : {}),
    })),
    patch: contentAware('patch', (a) => ({
      ...offset(a),
      ...sliders(a),
      ...(a.use_source !== undefined ? { use_source: a.use_source } : {}),
    })),
    move: contentAware('content_aware_move', (a) => ({
      ...offset(a),
      ...sliders(a),
      ...(a.reshuffle !== undefined ? { reshuffle: a.reshuffle } : {}),
    })),
    heal: stroke('healing_brush'),
    clone: stroke('clone_stamp'),
  },
  find_objects: { default: findObjects },
};

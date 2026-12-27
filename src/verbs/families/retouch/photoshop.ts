/**
 * The retouch family in Photoshop. fill, patch and move run Photoshop's content-aware commands on
 * the selection; a region becomes that selection first, cut down to the selection already there,
 * and the selection is put back as it was afterwards.
 * heal and clone stroke Photoshop's own Healing Brush and Clone Stamp, which the selection
 * confines natively. Photoshop's Spot Healing Brush can't be scripted, so spot_heal fills the spots
 * from their surroundings, all at once.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { AM, script, targetLayer } from '../../adapters/photoshop-lib.js';
import { must, sc, withFields } from '../../adapters/util.js';
import { smartNote } from './spec.js';
import type { ToolResult } from '../../../core/tool-registry.js';
import { knownObject, labelKey, unknownObject } from '../../../detection/object-labels.js';
import { ltrb, cutInBox } from '../core/photoshop.js';
import {
  findNamedObject,
  type Found as NamedFound,
  type NamedObject,
} from '../core/named-object.js';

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

/**
 * Select round spots, only their part inside the selection when there is one. Saved and reported as
 * areaScript does.
 */
export function spotsScript(spots: { x: number; y: number; radius_px: number }[]): string {
  const at = spots.map((s) => [
    s.x - s.radius_px,
    s.y - s.radius_px,
    s.x + s.radius_px,
    s.y + s.radius_px,
  ]);
  return `${SET_AREA_ASIDE.replace('return {saved:true};', '')}
var had=!!__ach,some=false,at=${JSON.stringify(at)};
__d.selection.deselect();
for(var i=0;i<at.length;i++){
var d=new ActionDescriptor();var s=new ActionReference();s.putProperty(c('Chnl'),c('fsel'));d.putReference(c('null'),s);
var b=new ActionDescriptor();b.putUnitDouble(c('Left'),c('#Pxl'),at[i][0]);b.putUnitDouble(c('Top '),c('#Pxl'),at[i][1]);
b.putUnitDouble(c('Rght'),c('#Pxl'),at[i][2]);b.putUnitDouble(c('Btom'),c('#Pxl'),at[i][3]);
d.putObject(c('T   '),c('Elps'),b);d.putBoolean(c('AntA'),true);
try{executeAction(c(some?'AddT':'setd'),d,DialogModes.NO);some=executeActionGet(__sr).hasKey(c('fsel'));}catch(e){}}
if(some&&had)try{__d.selection.load(__ach,SelectionType.INTERSECT);}catch(e){some=false;}
if(!some||!executeActionGet(__sr).hasKey(c('fsel'))){${RESTORE_AREA.replace('return {restored:true};', '')}return {selected:false,confined:had};}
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

// ── an object by name ───────────────────────────────────────────────────────

/** Save the selection there is, for RESTORE_AREA. */
const SET_AREA_ASIDE = `${AM}
${SELECTION_PROBE}
var __d=app.activeDocument;
var __ach=null;
try{__d.channels.getByName('${AREA_CHANNEL}').remove();}catch(e){}
if(executeActionGet(__sr).hasKey(c('fsel'))){__ach=__d.channels.add();__ach.name='${AREA_CHANNEL}';__d.selection.store(__ach);__d.activeChannels=__d.componentChannels;}
return {saved:true};`;

/** Select boxes: the first replaces the selection, the rest add to it. */
function rectsScript(rs: Box[]): string {
  return rs
    .map((r, i) => {
      const { left, top, right, bottom } = ltrb(r);
      return `var d=new ActionDescriptor();var s=new ActionReference();s.putProperty(c('Chnl'),c('fsel'));d.putReference(c('null'),s);
var b=new ActionDescriptor();b.putUnitDouble(c('Top '),c('#Pxl'),${top});b.putUnitDouble(c('Left'),c('#Pxl'),${left});
b.putUnitDouble(c('Btom'),c('#Pxl'),${bottom});b.putUnitDouble(c('Rght'),c('#Pxl'),${right});
d.putObject(c('T   '),c('Rctn'),b);executeAction(c('${i === 0 ? 'setd' : 'AddT'}'),d,DialogModes.NO);`;
    })
    .join('\n');
}

/** Grow the selection by px, the way Select > Modify > Expand does. */
const growScript = (px: number) =>
  `var g=new ActionDescriptor();g.putUnitDouble(c('By  '),c('#Pxl'),${px});executeAction(c('Expn'),g,DialogModes.NO);`;

/** How far to grow an outline before filling: a few pixels, more on a big object. */
export function growFor(rs: Box[]): number {
  const side = Math.min(...rs.map((r) => Math.min(r.width, r.height)));
  return Math.min(30, Math.max(4, Math.round(side * 0.02)));
}

/** The share of `b` that `a` covers, 0-1. */
function coverage(a: NamedFound['bbox'], b: Box): number {
  const x = Math.max(0, Math.min(a[2], b.x + b.width) - Math.max(a[0], b.x));
  const y = Math.max(0, Math.min(a[3], b.y + b.height) - Math.max(a[1], b.y));
  return (x * y) / Math.max(1, b.width * b.height);
}

/** Above this share of a box, another object counts as something the box would wipe out. */
export const OVERLAP_SHARE = 0.05;
/** The share of box `a` that lies inside box `b`, 0-1. */
function inside(a: NamedFound['bbox'], b: NamedFound['bbox']): number {
  const x = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0]));
  const y = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return (x * y) / Math.max(1, (a[2] - a[0]) * (a[3] - a[1]));
}

/** Above this share inside an object being removed, another find is part of it (or the same one). */
export const PART_OF_SHARE = 0.8;

/**
 * Another found object, not one being removed, that covers part of a box being removed: something
 * the box would wipe out. A find lying mostly inside an object being removed is part of it, or the
 * finder seeing the same thing twice, and goes with it.
 */
export function overlapping(o: NamedObject): NamedFound | undefined {
  return o.all.find(
    (f) =>
      !o.picked.includes(f) &&
      !o.picked.some((p) => inside(f.bbox, p.bbox) > PART_OF_SHARE) &&
      o.regions.some((r) => coverage(f.bbox, r) > OVERLAP_SHARE)
  );
}

export type Around = 'box' | 'outline';

/** What useObject selected, for the result. */
export interface ObjectTarget {
  around: Around;
  why: string;
  label: string;
  count: number;
  boxes: Box[];
}

/**
 * Select the object `a.object` names (or every one, with which=all), as its box or its outline
 * grown a little, after saving the selection there was for RESTORE_AREA. Says which it used and
 * why.
 */
export async function useObject(ctx: BindContext, a: Args): Promise<ObjectTarget> {
  if (a.region !== undefined) {
    throw new VerbError('Give object or region, not both.', 'bad_input');
  }
  const want = String(a.around ?? 'auto');
  const o = await findNamedObject(
    a.object as Args,
    ctx,
    'object.label',
    'look at a preview and give a region around it instead',
    true
  );
  const rs = o.regions;
  const its = rs.length > 1 ? 'their' : 'its';
  const other = want === 'auto' ? overlapping(o) : undefined;
  await script(ctx, SET_AREA_ASIDE);
  try {
    // auto: the box, unless it would take another found object with it. Then the outline.
    let around: Around = want === 'box' || (want === 'auto' && !other) ? 'box' : 'outline';
    let why =
      want !== 'auto'
        ? `around=${want}`
        : other
          ? `a ${other.label} overlaps ${its} box`
          : `nothing else found overlaps ${its} box`;
    if (around === 'outline') {
      let cut = true;
      for (let i = 0; i < rs.length && cut; i++) {
        const r = await cutInBox(ctx, rs[i]!, i === 0 ? 'replace' : 'add');
        // After the first box the selection is there already: a box counts only if it added to it.
        cut = r.selected === true && (i === 0 || r.grew === true);
      }
      if (!cut) {
        if (want === 'outline') {
          throw new VerbError(
            `Object Selection found no edge in a ${o.label}’s box. Try around=box.`,
            'edit_failed'
          );
        }
        around = 'box';
        why = `Object Selection found no edge in ${rs.length > 1 ? 'one of their boxes' : 'its box'}`;
      }
    }
    if (around === 'box') await script(ctx, `${AM}\n${rectsScript(rs)}\nreturn {selected:true};`);
    else await script(ctx, `${AM}\n${growScript(growFor(rs))}\nreturn {selected:true};`);
    return { around, why, label: o.label, count: rs.length, boxes: rs };
  } catch (e) {
    await script(ctx, RESTORE_AREA).catch(() => undefined);
    throw e;
  }
}

/** The layer the editor painted, under the shared key. */
export function namedLayer(r: ToolResult, key: string): ToolResult {
  if (r.isError) return r;
  const name = sc(r)[key];
  return typeof name === 'string' ? withFields(r, { layer: name }) : r;
}

/**
 * Where a repair of the selected layer goes. `smart`: its name when it is a smart object. `copy`: the
 * newest visible copy an earlier repair made of it, which this selects. That copy covers the layer,
 * so a repair on anything below it would not show. With `inPlace`, a layer with pixels is its own.
 */
export const placeScript = (inPlace: boolean): string => `${AM}
var l=app.activeDocument.activeLayer;
function has(x,k){var r=new ActionReference();r.putIdentifier(c('Lyr '),x.id);return executeActionGet(r).hasKey(t(k));}
function of(n){var m=/^(?:Content-Aware Fill|Patch|Content-Aware Move|Brush Stroke) \\((.*)\\)$/.exec(n);return m?m[1]:null;}
function base(n){var o=of(n);while(o!==null){n=o;o=of(n);}return n;}
var smart=l.typename!=='LayerSet'&&has(l,'smartObject');
${inPlace ? 'if(!smart)return {smart:null,copy:null};' : ''}
var ls=l.parent.layers,top=of(l.name)!==null&&!smart?l:null,i=0;
while(i<ls.length&&ls[i].id!==l.id)i++;
for(i--;i>=0;i--){var x=ls[i];if(x.typename==='LayerSet'||of(x.name)===null||base(x.name)!==base(l.name))break;
if(x.visible&&!has(x,'smartObject'))top=x;}
if(top)app.activeDocument.activeLayer=top;
return {smart:smart?l.name:null,copy:top?top.name:null};`;

/** Turn the selected layer into pixels, as it shows; its id. */
export const AS_PIXELS = `var l=app.activeDocument.activeLayer;l.rasterize(RasterizeType.ENTIRELAYER);return {id:l.id};`;

/** Take the copy `onPixels` made away again, if it is still the selected layer. */
const dropCopy = (id: number) =>
  `var l=app.activeDocument.activeLayer;if(l.id===${id})l.remove();return {removed:true};`;

interface Place {
  /** What the tool is told about the layer it paints. */
  args: Args;
  /** Said when the call asked for the layer itself and gets a copy. */
  note: string;
  /** The smart object that has no pixels to paint and no copy that has. */
  smart?: string;
}

/**
 * The layer a repair paints: the layer itself when asked, else the copy an earlier repair made, so
 * each adds to the last, else a new copy. A smart object has no pixels of its own, and Photoshop
 * would turn it into some without a word, so it is never painted itself.
 */
export async function placeOf(ctx: BindContext, a: Args): Promise<Place> {
  const asked = a.in_place === true;
  const at = ((await script(ctx, placeScript(asked))) ?? {}) as {
    smart?: string | null;
    copy?: string | null;
  };
  const itself = (asked && !at.smart) || !!at.copy;
  return {
    args: itself || a.in_place !== undefined ? { apply_to_active_layer: itself } : {},
    note: smartNote(asked && at.smart ? at.smart : undefined),
    ...(at.smart && !at.copy ? { smart: at.smart } : {}),
  };
}

/** Run a brush, which paints pixels only: over a smart object, on a copy of it made of pixels. */
export async function onPixels(
  ctx: BindContext,
  place: Place,
  paint: (args: Args) => Promise<ToolResult>
): Promise<ToolResult> {
  if (place.smart === undefined) return paint(place.args);
  await must(ctx, 'ps_duplicate_layer', { new_name: `Brush Stroke (${place.smart})` });
  const { id } = (await script(ctx, AS_PIXELS)) as { id: number };
  let r: ToolResult | undefined;
  try {
    r = await paint({ apply_to_active_layer: true });
    return r;
  } finally {
    if (!r || r.isError) await script(ctx, dropCopy(id)).catch(() => undefined);
  }
}

export const withNote = (r: ToolResult, note: string): ToolResult =>
  note && !r.isError
    ? { ...r, content: [...(r.content ?? []), { type: 'text' as const, text: note.trim() }] }
    : r;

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

/** What an object call removed, for the result. */
function removedNote(r: ToolResult, t: ObjectTarget) {
  if (r.isError) return r;
  const what = t.count > 1 ? `${t.count} ${t.label} objects` : `the ${t.label}`;
  const part =
    t.around === 'box'
      ? t.count > 1
        ? 'their whole boxes'
        : 'its whole box'
      : t.count > 1
        ? 'their outlines'
        : 'its outline';
  const text = `Removed ${what}, replacing ${part}${t.why ? ` (${t.why})` : ''}.`;
  return {
    ...r,
    content: [
      { type: 'text' as const, text },
      ...(r.content ?? []).filter((c) => c.type !== 'text'),
    ],
    structuredContent: {
      ...sc(r),
      object: t.label,
      count: t.count,
      around: t.around,
      boxes: t.boxes,
    },
  };
}

/** One content-aware command on the area: region, the selection, or an object by name. */
const contentAware = (method: string, args: (a: Args) => Args): Binding =>
  bind('ps_retouch', async (a, ctx) => {
    if (a.object === undefined && a.around !== undefined) {
      throw new VerbError(
        'around goes with object: leave it out, or name the object.',
        'bad_input'
      );
    }
    await targetLayer(ctx, a);
    const place = await placeOf(ctx, a);
    const target = a.object !== undefined ? await useObject(ctx, a) : undefined;
    const area = target ? true : await useArea(ctx, a);
    let r: ToolResult;
    try {
      r = await ctx.invoke('ps_retouch', { method, ...args(a), ...place.args });
    } catch (e) {
      if (area) await script(ctx, RESTORE_AREA).catch(() => undefined);
      throw e;
    }
    if (area) await script(ctx, RESTORE_AREA);
    const named = namedLayer(r, 'target_layer_name');
    return withNote(target ? removedNote(named, target) : named, place.note);
  });

type Spot = { x: number; y: number; radius_px: number };

const spotHeal: Binding = {
  needs: ['ps_retouch'],
  async run(a, ctx) {
    await targetLayer(ctx, a);
    const place = await placeOf(ctx, a);
    const spots = a.spots as Spot[];
    const at = (await script(ctx, spotsScript(spots))) as
      { selected?: boolean; confined?: boolean } | undefined;
    if (at?.selected === false) {
      throw new VerbError(
        at.confined
          ? 'The spots lie outside the selection, so nothing is left to heal. Clear it with select mode=none first.'
          : 'The spots lie outside the photo.',
        'bad_input',
        { fields: ['spots'] }
      );
    }
    let r: ToolResult;
    try {
      r = await ctx.invoke('ps_retouch', { method: 'content_aware_fill', ...place.args });
    } catch (e) {
      await script(ctx, RESTORE_AREA).catch(() => undefined);
      throw e;
    }
    await script(ctx, RESTORE_AREA);
    if (r.isError) return r;
    const named = namedLayer(r, 'target_layer_name');
    const n = `${spots.length} spot${spots.length === 1 ? '' : 's'}`;
    return withNote(
      {
        ...named,
        content: [{ type: 'text', text: `Healed ${n} on "${String(sc(named).layer)}".` }],
        structuredContent: { layer: sc(named).layer, spots: spots.length },
      },
      place.note
    );
  },
};

/** The internal tool that asks the person and runs Photoshop's generative Remove. */
export const GENERATIVE_REMOVE_TOOL = 'ps_generative_remove';

/**
 * Photoshop's generative Remove on the area. The tool asks the person before it spends their
 * Adobe credits, and is not registered while they have Adobe generative features turned off.
 */
const generativeRemove = bind(GENERATIVE_REMOVE_TOOL, async (a, ctx) => {
  if (a.object === undefined && a.around !== undefined) {
    throw new VerbError('around goes with object: leave it out, or name the object.', 'bad_input');
  }
  await targetLayer(ctx, a);
  const target = a.object !== undefined ? await useObject(ctx, a) : undefined;
  const area = target ? true : await useArea(ctx, a);
  if (!area) {
    const r = (await script(ctx, HAS_SELECTION)) as { has_selection?: boolean } | undefined;
    if (r?.has_selection !== true) {
      throw new VerbError(
        'generative_remove needs something to remove: give object or region, or select it first.',
        'bad_input'
      );
    }
  }
  let r: ToolResult;
  try {
    r = await ctx.invoke(GENERATIVE_REMOVE_TOOL, {
      ...(a.confirm_adobe_credits !== undefined
        ? { confirm_adobe_credits: a.confirm_adobe_credits }
        : {}),
    });
  } catch (e) {
    if (area) await script(ctx, RESTORE_AREA).catch(() => undefined);
    throw e;
  }
  if (area) await script(ctx, RESTORE_AREA);
  return target && sc(r).removed === true ? removedNote(r, target) : r;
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
    const place = await placeOf(ctx, a);
    const points = a.points as number[][];
    const [dx, dy] = a.offset_px as number[];
    const args = {
      tool,
      path: strokePath(points),
      brush_size: Math.max(1, Math.round(Number(a.size_px ?? 20))),
      ...(a.hardness_pct !== undefined ? { hardness_pct: a.hardness_pct } : {}),
      ...(a.opacity !== undefined ? { opacity_pct: a.opacity } : {}),
      ...(a.flow !== undefined ? { flow_pct: a.flow } : {}),
      ...(a.brush !== undefined ? { brush_preset: a.brush } : {}),
      source_point: { x: points[0][0] + dx, y: points[0][1] + dy },
    };
    const r = await onPixels(ctx, place, (on) =>
      ctx.invoke('ps_apply_brush_stroke', { ...args, ...on })
    );
    return withNote(namedLayer(r, 'target_layer_name'), place.note);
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
  const want = typeof a.label === 'string' ? labelKey(knownObject(a.label)) : undefined;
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

/** find_objects' fields checked, as the confidence each kind is gated at. */
export function findArgs(a: Args): { kind: string; face?: unknown; object?: unknown } {
  const kind = String(a.kind ?? 'both');
  if (a.label !== undefined && kind === 'faces') {
    throw new VerbError('label narrows objects; leave it out with kind faces.', 'bad_input');
  }
  if (typeof a.label === 'string' && !knownObject(a.label)) {
    throw new VerbError(
      `${unknownObject(a.label)} Leave label out to see everything found.`,
      'bad_input',
      { fields: ['label'] }
    );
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
  return { kind, face: a.min_face_confidence ?? conf, object: a.min_object_confidence ?? conf };
}

const findObjects = bind('ps_detect', async (a, ctx) => {
  const { kind, face, object } = findArgs(a);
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
    generative_remove: generativeRemove,
    spot_heal: spotHeal,
    heal: stroke('healing_brush'),
    clone: stroke('clone_stamp'),
  },
  find_objects: { default: findObjects },
};

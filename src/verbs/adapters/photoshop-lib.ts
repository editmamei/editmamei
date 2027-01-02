/**
 * Photoshop helpers shared by the adapter and the family bindings (verbs/families): the script
 * runner, the Action Manager scripts no ps_* tool covers, and the shared lookup tables.
 */
import { VerbError, type BindContext } from '../types.js';
import { must } from './util.js';
import { jsLit } from '../../utils/jsx.js';
import { kelvinToRgb, toLinear, toSrgb } from '../reference/ops.js';

export async function script(
  ctx: BindContext,
  body: string,
  /** For a script that needs longer than the default. */
  timeoutMs?: number
): Promise<unknown> {
  if (!ctx.executeScript) {
    throw new VerbError('Photoshop scripting is not available on this host.', 'not_on_this_host');
  }
  return timeoutMs === undefined ? ctx.executeScript(body) : ctx.executeScript(body, timeoutMs);
}

/**
 * `f(container)`: the group of this name in it, at any depth, or null. Names match as ps_group
 * matches them: any dash is a hyphen, runs of space are one, and case is ignored.
 */
const findGroup = (group: unknown) =>
  `function k(s){return String(s).replace(/[\\u2010-\\u2015]/g,'-').replace(/\\s+/g,' ').replace(/^ | $/g,'').toLowerCase();}
var w=k(${jsLit(String(group))});
function f(c){for(var i=0;i<c.layerSets.length;i++){var s=c.layerSets[i];if(k(s.name)===w)return s;var n=f(s);if(n)return n;}return null;}`;

/** Refuse a group that isn't in the document, before anything is made. */
export async function requireGroup(ctx: BindContext, group: unknown): Promise<void> {
  const found = (await script(
    ctx,
    `${findGroup(group)}
return {found:f(app.activeDocument)!==null};`
  )) as { found?: boolean } | undefined;
  if (!found?.found) {
    throw new VerbError(
      `There's no group named "${String(group)}" in this document.`,
      'bad_input',
      {
        fields: ['group'],
      }
    );
  }
}

/**
 * Move the active layer into the group `group`, at its top: the layer itself, as another one can
 * have its name. Photoshop refuses ElementPlacement.INSIDE for a group, so one goes in beside a
 * layer made for it. A move that fails leaves the layer where it was, or says that it could not.
 */
export async function moveActiveIntoGroup(ctx: BindContext, group: unknown): Promise<void> {
  await script(
    ctx,
    `${findGroup(group)}
var d=app.activeDocument,l=d.activeLayer,was=d.activeHistoryState,g=f(d);
if(!g)throw new Error('The group is no longer in this document.');
try{
if(l.typename==='LayerSet'){var spot=g.artLayers.add();try{l.move(spot,ElementPlacement.PLACEBEFORE);}finally{spot.remove();}d.activeLayer=l;}
else l.move(g,ElementPlacement.INSIDE);
if(l.parent.typename!=='LayerSet'||l.parent.id!==g.id)throw new Error('Photoshop did not move "'+l.name+'" into "'+g.name+'".');
}catch(e){try{d.activeHistoryState=was;}catch(eBack){var x=new Error(String(e.message).replace(/[.]$/,'')+'. The document could not be put back and may be partly changed.');x.number=e.number;throw x;}
try{d.activeLayer=l;}catch(eSel){}throw e;}
return {moved:true};`
  );
}

/**
 * True when the active document has a selection, as an ExtendScript expression. Reading
 * `selection.bounds` with nothing selected throws error 1302, which Photoshop 2024+ cannot catch
 * through COM; the fsel probe never throws.
 */
export const HAS_SELECTION =
  "(function(){var r=new ActionReference();r.putProperty(charIDToTypeID('Prpr'),charIDToTypeID('fsel'));" +
  "r.putEnumerated(charIDToTypeID('Dcmn'),charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));" +
  "return executeActionGet(r).hasKey(charIDToTypeID('fsel'));})()";

/** A script body that reports whether the active document has a selection. */
export const SELECTION_NOW = `return {selected:${HAS_SELECTION}};`;

/** Action Manager prelude shared by the scripts below. */
export const AM =
  'function c(s){return charIDToTypeID(s);} function t(s){return stringIDToTypeID(s);}';

/**
 * Document `id`'s layer and group, channel, and path names with letters outside ASCII; none when
 * another document is active. Layers are read by index, one property each, which stays fast where
 * walking the DOM is slow. Index 0 is the Background, and is there only in a document that has one.
 */
export function accentedNamesScript(id: number): string {
  return `${AM}
var d=app.activeDocument,out={layers:[],selections:[],paths:[]};
if(d.id!==${id})return out;
function add(to,n){if(/[^\\x00-\\x7f]/.test(n))to.push(String(n));}
var r=new ActionReference();r.putEnumerated(t('document'),t('ordinal'),t('targetEnum'));
var info=executeActionGet(r),n=info.getInteger(t('numberOfLayers'));
for(var i=info.getBoolean(t('hasBackgroundLayer'))?0:1;i<=n;i++){
var l=new ActionReference();l.putProperty(t('property'),t('name'));l.putIndex(t('layer'),i);
var nm;try{nm=executeActionGet(l).getString(t('name'));}catch(e){continue;}
add(out.layers,nm);}
for(var j=0;j<d.channels.length;j++)if(d.channels[j].kind!==ChannelType.COMPONENT)add(out.selections,d.channels[j].name);
for(var k=0;k<d.pathItems.length;k++)add(out.paths,d.pathItems[k].name);
return out;`;
}

/** Curves adjustment layer with custom points on one channel. */
export function curvesScript(points: [number, number][], channel: string, name?: string): string {
  return curvesLayerScript([{ channel, points }], name);
}

/** One Curves adjustment layer holding a curve for each channel given. */
export function curvesLayerScript(
  curves: { channel: string; points: [number, number][] }[],
  name?: string
): string {
  const CHAN: Record<string, string> = { value: 'Cmps', red: 'Rd  ', green: 'Grn ', blue: 'Bl  ' };
  const each = curves
    .map(({ channel, points }) => {
      const pts = points
        .map(
          ([x, y]) =>
            `var p=new ActionDescriptor();p.putDouble(c('Hrzn'),${x});p.putDouble(c('Vrtc'),${y});pl.putObject(c('Pnt '),p);`
        )
        .join('');
      return `var d4=new ActionDescriptor();var r4=new ActionReference();
r4.putEnumerated(c('Chnl'),c('Chnl'),c('${CHAN[channel] ?? 'Cmps'}'));d4.putReference(c('Chnl'),r4);
var pl=new ActionList();${pts}d4.putList(c('Crv '),pl);l.putObject(c('CrvA'),d4);`;
    })
    .join('\n');
  return `${AM}
var d=new ActionDescriptor();var r=new ActionReference();r.putClass(c('AdjL'));d.putReference(c('null'),r);
var d2=new ActionDescriptor();${name ? `d2.putString(c('Nm  '),${JSON.stringify(name)});` : ''}
var d3=new ActionDescriptor();d3.putEnumerated(t('presetKind'),t('presetKindType'),t('presetKindCustom'));
var l=new ActionList();${each}d3.putList(c('Adjs'),l);
d2.putObject(c('Type'),c('Crvs'),d3);d.putObject(c('Usng'),c('AdjL'),d2);
executeAction(c('Mk  '),d,DialogModes.NO);
return {layer: app.activeDocument.activeLayer.name};`;
}

/**
 * The shared saturation `scale` (1 = unchanged, 0 = gray) as Hue/Saturation's Saturation slider.
 * Matched by eye against GIMP's Saturation on two photos: 0.4 reads as about -54, 1.6 as +45. The
 * match depends on the photo, because the slider moves muted colors less than GIMP's scale does:
 * a beach of strong blues matched near -45, a castle of muted stone and palm near -65.
 */
export function saturationSlider(scale: number): number {
  const v = scale < 1 ? -100 * (1 - Math.max(0, scale)) ** 1.2 : (scale - 1) * 75;
  return Math.max(-100, Math.min(100, Math.round(v)));
}

/**
 * Photoshop's Warming Filter (85) and Cooling Filter (82) colors. Cooling (82) over (80): GIMP's
 * Color Temperature cools toward cyan, and (80)'s deeper blue read lavender on warm stone.
 */
export const WARMING_FILTER = '#EC8A00';
export const COOLING_FILTER = '#00B5FF';

// Measured in Photoshop 27 on a mid-gray patch, Preserve Luminosity on: Photo Filter density
// against ln(R/B) in linear light, for each of the two filters.
const WARM_STEPS: [number, number][] = [
  [0, 0],
  [5, 0.051],
  [10, 0.084],
  [20, 0.187],
  [30, 0.289],
  [40, 0.391],
  [60, 0.666],
  [80, 1.059],
  [100, 2.414],
];
const COOL_STEPS: [number, number][] = [
  [0, 0],
  [5, 0.051],
  [10, 0.118],
  [20, 0.251],
  [30, 0.334],
  [40, 0.45],
  [60, 0.743],
  [80, 1.2],
  [100, 2.401],
];

/**
 * How much of the reference's shift the filter carries. The full shift read stronger than GIMP's
 * Color Temperature by eye (one photo, 6500 K to 4500 K and to 9000 K); three quarters matched.
 */
const GIMP_MATCH = 0.75;

/** ln(R/B) in linear light that the shared color_temperature gives from one Kelvin to another. */
function temperatureShift(fromKelvin: number, toKelvin: number): number {
  const from = kelvinToRgb(fromKelvin);
  const to = kelvinToRgb(toKelvin);
  return Math.log(from[0] / to[0] / (from[2] / to[2]));
}

function along(steps: [number, number][], x: number, from: 0 | 1): number {
  const to = from === 0 ? 1 : 0;
  for (let i = 1; i < steps.length; i++) {
    const [a, b] = [steps[i - 1], steps[i]];
    if (x <= b[from]) return a[to] + ((b[to] - a[to]) * (x - a[from])) / (b[from] - a[from]);
  }
  return steps[steps.length - 1][to];
}

/**
 * The shared color_temperature as Photoshop's own Warming (85) or Cooling (82) Photo Filter,
 * Preserve Luminosity on: the density gives GIMP_MATCH of the reference's red-to-blue shift on
 * mid-gray. `clipped` when that is past what density 100 reaches.
 */
export function temperatureFilter(
  fromKelvin: number,
  toKelvin: number
): { color: string; density: number; clipped: boolean } {
  const shift = temperatureShift(fromKelvin, toKelvin) * GIMP_MATCH;
  const warm = shift >= 0;
  const steps = warm ? WARM_STEPS : COOL_STEPS;
  const size = Math.abs(shift);
  return {
    color: warm ? WARMING_FILTER : COOLING_FILTER,
    density: Math.round(along(steps, size, 1)),
    clipped: size > steps[steps.length - 1][1],
  };
}

/**
 * The to_kelvin a Warming (85) or Cooling (82) Photo Filter at `density` stands for, from
 * `fromKelvin`; undefined for any other filter color.
 */
export function temperatureOfFilter(
  color: string,
  density: number,
  fromKelvin = 6500
): number | undefined {
  const hex = color.toUpperCase();
  if (hex !== WARMING_FILTER && hex !== COOLING_FILTER) return undefined;
  const warm = hex === WARMING_FILTER;
  const want = ((warm ? 1 : -1) * along(warm ? WARM_STEPS : COOL_STEPS, density, 0)) / GIMP_MATCH;
  // The shift rises as to_kelvin rises: bisect on it.
  let lo = 1000;
  let hi = 40000;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (temperatureShift(fromKelvin, mid) < want) lo = mid;
    else hi = mid;
  }
  return Math.round((lo + hi) / 2 / 50) * 50;
}

/**
 * The shared color_temperature: a gain on each channel in linear light (the reference's
 * definition), drawn as one Curves layer with a red, green and blue curve. Exact up to the
 * curve's fit between its points. New layers use temperatureFilter; this re-tunes the Curves
 * layers earlier builds made.
 */
export function temperatureCurves(
  fromKelvin: number,
  toKelvin: number
): { channel: string; points: [number, number][] }[] {
  const from = kelvinToRgb(fromKelvin);
  const to = kelvinToRgb(toKelvin);
  const gain = from.map((f, i) => f / to[i]);
  const g3 = gain.map((x) => x / gain[1]);
  const xs = [0, 16, 40, 72, 112, 160, 208, 255];
  return (['red', 'green', 'blue'] as const).map((channel, i) => ({
    channel,
    points: xs.map((x): [number, number] => [
      x,
      Math.min(255, Math.round(toSrgb(toLinear(x) * g3[i]))),
    ]),
  }));
}

/** Levels adjustment layer with input and output ranges on one channel. */
export function levelsScript(a: Record<string, unknown>, channel: string, name?: string): string {
  const chan = { value: 'Cmps', red: 'Rd  ', green: 'Grn ', blue: 'Bl  ' }[channel] ?? 'Cmps';
  const n = (v: unknown, d: number) => (v === undefined ? d : Number(v));
  return `${AM}
var d=new ActionDescriptor();var r=new ActionReference();r.putClass(c('AdjL'));d.putReference(c('null'),r);
var d2=new ActionDescriptor();${name ? `d2.putString(c('Nm  '),${JSON.stringify(name)});` : ''}
var d3=new ActionDescriptor();d3.putEnumerated(t('presetKind'),t('presetKindType'),t('presetKindCustom'));
var l=new ActionList();var d4=new ActionDescriptor();var r4=new ActionReference();
r4.putEnumerated(c('Chnl'),c('Chnl'),c('${chan}'));d4.putReference(c('Chnl'),r4);
var i=new ActionList();i.putInteger(${Math.round(n(a.in_low, 0))});i.putInteger(${Math.round(n(a.in_high, 255))});d4.putList(c('Inpt'),i);
d4.putDouble(c('Gmm '),${n(a.gamma, 1)});
var o=new ActionList();o.putInteger(${Math.round(n(a.out_low, 0))});o.putInteger(${Math.round(n(a.out_high, 255))});d4.putList(c('Otpt'),o);
l.putObject(c('LvlA'),d4);d3.putList(c('Adjs'),l);
d2.putObject(c('Type'),c('Lvls'),d3);d.putObject(c('Usng'),c('AdjL'),d2);
executeAction(c('Mk  '),d,DialogModes.NO);
return {layer: app.activeDocument.activeLayer.name};`;
}

/**
 * Target the layer's pixels (the composite channel) again. While its mask is targeted, a filter,
 * fill or retouch lands in the mask and reports success, and Photoshop leaves the mask targeted
 * after making or editing one. Needs AM's c(); never throws.
 */
export const TARGET_PIXELS_BODY = `try{var pk={'DocumentMode.RGB':'RGB ','DocumentMode.CMYK':'CMYK','DocumentMode.LAB':'Lab ','DocumentMode.GRAYSCALE':'Blck'}[String(app.activeDocument.mode)];
if(pk){var pr=new ActionReference();pr.putEnumerated(c('Chnl'),c('Chnl'),c(pk));
var pd=new ActionDescriptor();pd.putReference(c('null'),pr);pd.putBoolean(c('MkVs'),false);
executeAction(c('slct'),pd,DialogModes.NO);}}catch(e){}`;

export const TARGET_PIXELS = `${AM}
${TARGET_PIXELS_BODY}
return {pixels: true};`;

/**
 * Leave a layer with pixels selected for an effect, with its pixels targeted. An adjustment layer
 * has none: made a Smart Object for a filter it becomes an empty one, and its own adjustment is
 * lost with it. With `named`, an adjustment layer is only reported: {adjustment}. Without, the
 * picture it adjusts is selected instead: the layer it is clipped to, else the only visible pixel
 * layer below, else the nearest one when it is plainly the picture (it covers the canvas, unmasked
 * and unclipped, in normal blend at full opacity, and so are its groups). When several could be
 * meant, {adjustment, candidates} and the selection stays. The kind is read as layerKind: the
 * DOM's `kind` throws on a Clarity and Dehaze layer.
 */
export function effectTargetScript(named: boolean): string {
  return `${AM}
var d=app.activeDocument,a=d.activeLayer;
function desc(l){var r=new ActionReference();r.putIdentifier(c('Lyr '),l.id);return executeActionGet(r);}
function adj(l){if(l.typename!=='ArtLayer')return false;try{return desc(l).getInteger(t('layerKind'))===2;}catch(e){return false;}}
function solid(l){return l.opacity>99&&(l.typename==='LayerSet'||l.fillOpacity>99)&&(l.blendMode===BlendMode.NORMAL||l.blendMode===BlendMode.PASSTHROUGH);}
function masked(l){var q=desc(l),ks=['hasUserMask','hasVectorMask'];for(var i=0;i<ks.length;i++)if(q.hasKey(t(ks[i]))&&q.getBoolean(t(ks[i])))return true;return false;}
function box(l){var b=l.bounds;return {w:b[2].as('px')-b[0].as('px'),h:b[3].as('px')-b[1].as('px')};}
function px(l){if(l.typename!=='ArtLayer')return false;var k=__kindOf(l);if(k!==LayerKind.NORMAL&&k!==LayerKind.SMARTOBJECT)return false;var b=box(l);return b.w>0&&b.h>0;}
var from=null;
if(adj(a)){from=a.name;
if(${named})return {adjustment:from};
var pick=null,found=[];
if(a.grouped){var sib=a.parent.layers,at=-1;for(var i=0;i<sib.length;i++){if(sib[i].id===a.id)at=i;else if(at>=0&&!(sib[i].typename==='ArtLayer'&&sib[i].grouped)){var shows=px(sib[i])&&sib[i].visible;for(var g=a.parent;g&&g.typename==='LayerSet';g=g.parent)shows=shows&&g.visible;if(shows)pick=sib[i];break;}}}
else{var past=false;
(function walk(ls,shown,plain){for(var j=0;j<ls.length;j++){var l=ls[j];if(l.id===a.id){past=true;continue;}
if(l.typename==='LayerSet'){walk(l.layers,shown&&l.visible,plain&&solid(l)&&!masked(l));continue;}
if(past&&shown&&l.visible&&px(l))found.push({l:l,plain:plain});}})(d.layers,true,true);
if(found.length){var f=found[0],b0=box(f.l);
if(found.length===1||(f.plain&&b0.w*b0.h>=0.98*d.width.as('px')*d.height.as('px')&&!f.l.grouped&&solid(f.l)&&!masked(f.l)))pick=f.l;}}
if(!pick){var names=[];for(var n=0;n<found.length&&n<6;n++)names.push(found[n].l.name);return {adjustment:from,candidates:names};}
d.activeLayer=pick;}
${TARGET_PIXELS_BODY}
return from===null?{pixels:true}:{from:from,layer:d.activeLayer.name};`;
}

/**
 * {adjustment} when the active layer is an adjustment layer; with `together`, only when every
 * selected layer is one. The kind is read as in effectTargetScript.
 */
const adjustmentScript = (together: boolean) => `${AM}
function adj(id){var r=new ActionReference();r.putIdentifier(c('Lyr '),id);return executeActionGet(r).getInteger(t('layerKind'))===2;}
try{var l=app.activeDocument.activeLayer,ids=[l.id];
if(${together}){var r=new ActionReference();r.putProperty(t('property'),t('targetLayersIDs'));
r.putEnumerated(t('document'),t('ordinal'),t('targetEnum'));var d=executeActionGet(r),k=t('targetLayersIDs');
if(d.hasKey(k)){var s=d.getList(k);for(var i=0;i<s.count;i++)ids.push(s.getReference(i).getIdentifier());}}
for(var j=0;j<ids.length;j++)if(!adj(ids[j]))return {};
return {adjustment:l.name};}catch(e){return {};}`;

/**
 * Refuses an adjustment layer for an op that needs pixels, before anything is edited. `why` ends
 * the sentence, `instead` is another way out than naming a layer. With `together` the op takes
 * every selected layer, so one with pixels among them is enough.
 */
export async function refuseAdjustment(
  ctx: BindContext,
  why: string,
  { instead = '', together = false }: { instead?: string; together?: boolean } = {}
): Promise<void> {
  const r = (await script(ctx, adjustmentScript(together))) as { adjustment?: unknown } | undefined;
  if (typeof r?.adjustment !== 'string') return;
  throw new VerbError(
    `"${r.adjustment}" is an adjustment layer, ${why}: name the photo layer in layer${instead}. Nothing was edited.`,
    'bad_input',
    { fields: ['layer'] }
  );
}

/** Refuses an adjustment layer for rasterizing: its effect can only be worked into the layer under it. */
export const refuseToRasterize = (ctx: BindContext) =>
  refuseAdjustment(ctx, 'with no pixels to rasterize', {
    instead: ', or work its effect into the layer below it with layer op=merge_down',
  });

/** {group} when something is selected and the active layer is a group. */
const SELECTED_GROUP = `${AM}
var l=app.activeDocument.activeLayer;if(l&&l.typename==='LayerSet'&&${HAS_SELECTION})return {group:l.name};return {};`;

/** Refuses a group for a copy of the selected part: Photoshop copies all of it and ignores the selection. */
export async function refuseGroupWithSelection(ctx: BindContext): Promise<void> {
  const r = (await script(ctx, SELECTED_GROUP)) as { group?: unknown } | undefined;
  if (typeof r?.group !== 'string') return;
  throw new VerbError(
    `"${r.group}" is a group, and Photoshop would copy all of it, not the selected part: name one of its layers in layer. Nothing was edited.`,
    'bad_input',
    { fields: ['layer'] }
  );
}

/** Where an effect went when the selected layer was an adjustment layer; empty otherwise. */
export interface MovedEffect {
  from?: string;
  layer?: string;
}

/**
 * targetLayer for an effect: the layer it leaves selected has pixels of its own. Returns both
 * layers when that is another one than was selected, for movedNote.
 */
export async function targetEffectLayer(
  ctx: BindContext,
  args: Record<string, unknown>
): Promise<MovedEffect> {
  await targetLayer(ctx, args);
  const named = typeof args.layer === 'string' && args.layer !== '';
  const r = (await script(ctx, effectTargetScript(named))) as
    { adjustment?: unknown; candidates?: unknown; from?: unknown; layer?: unknown } | undefined;
  if (typeof r?.adjustment === 'string') {
    const candidates = Array.isArray(r.candidates) ? r.candidates.map((n) => `"${String(n)}"`) : [];
    const which = candidates.length
      ? `say in layer which one to use: ${candidates.join(', ')}`
      : 'name the photo layer in layer';
    throw new VerbError(
      `"${r.adjustment}" is an adjustment layer, with no pixels for an effect: ${which}. Nothing was edited.`,
      'bad_input',
      { fields: ['layer'] }
    );
  }
  return typeof r?.from === 'string' ? { from: r.from, layer: String(r.layer) } : {};
}

/**
 * The result field that says the effect went to another layer than the selected one. `result` is
 * the layer's name after the edit: Photoshop renames a Background it converts, and an effect on a
 * copy leaves the copy selected.
 */
export function movedNote(
  moved: MovedEffect,
  result: string | undefined,
  onCopy = false
): { note?: string } {
  if (moved.from === undefined) return {};
  const now = result ?? moved.layer;
  const where = onCopy ? `a copy of "${moved.layer}" below it` : `"${now}" below it`;
  return {
    note:
      `The selected layer, "${moved.from}", is an adjustment layer, so this went on ${where}. ` +
      `"${now}" is now the selected layer: a new layer goes right above it, unless you name another in layer.`,
  };
}

export const INVERT_MASK = `${AM}
var r=new ActionReference();r.putEnumerated(c('Chnl'),c('Chnl'),c('Msk '));
var d=new ActionDescriptor();d.putReference(c('null'),r);d.putBoolean(c('MkVs'),false);
executeAction(c('slct'),d,DialogModes.NO);
executeAction(c('Invr'),undefined,DialogModes.NO);
${TARGET_PIXELS_BODY}
return {inverted: true};`;

export function snapshotScript(name: string): string {
  return `${AM}
var d=new ActionDescriptor();var r=new ActionReference();r.putClass(c('SnpS'));d.putReference(c('null'),r);
var r2=new ActionReference();r2.putProperty(c('HstS'),c('CrnH'));d.putReference(c('From'),r2);
d.putString(c('Nm  '),${JSON.stringify(name)});d.putEnumerated(c('Usng'),c('HstS'),c('FllD'));
executeAction(c('Mk  '),d,DialogModes.NO);
var hs=app.activeDocument.historyStates;var there=false;
for(var i=0;i<hs.length;i++)if(hs[i].snapshot&&String(hs[i].name)===${JSON.stringify(name)})there=true;
if(!there)throw new Error('Photoshop made no checkpoint.');
return {checkpoint_id: ${JSON.stringify(name)}};`;
}

/**
 * Go back to a snapshot, then add one history state that changes nothing. While a snapshot is
 * current, the next edit has no state under it to step back to, and deleting the snapshot sends
 * the document to its first one, how it was opened.
 */
export function restoreScript(name: string): string {
  return `${AM}
var r=new ActionReference();r.putName(c('SnpS'),${JSON.stringify(name)});
var d=new ActionDescriptor();d.putReference(c('null'),r);
try{executeAction(c('slct'),d,DialogModes.NO);}catch(e){return {missing: true};}
try{app.activeDocument.suspendHistory('Restore Checkpoint',"var g=app.activeDocument.guides.add(Direction.HORIZONTAL,new UnitValue(0,'px'));g.remove();");}catch(e){}
return {restored: ${JSON.stringify(name)}};`;
}

export function deleteSnapshotScript(name: string): string {
  return `${AM}
var r=new ActionReference();r.putName(c('SnpS'),${JSON.stringify(name)});
var d=new ActionDescriptor();d.putReference(c('null'),r);
var now=app.activeDocument.activeHistoryState;
if(now.snapshot&&String(now.name)===${JSON.stringify(name)})return {current: true};
try{executeAction(c('Dlt '),d,DialogModes.NO);}catch(e){return {missing: true};}
return {deleted: ${JSON.stringify(name)}};`;
}

/**
 * Show the active layer; returns its id, its name and its document's id. Without both ids it
 * shows nothing, since the layer could not be hidden again after.
 */
const SHOW_ACTIVE_LAYER =
  "var __d=app.activeDocument;var __l=__d.activeLayer;if(typeof __l.id!=='number'||typeof __d.id!=='number')return {};__l.visible=true;return {layer:__l.id,name:__l.name,doc:__d.id};";

/**
 * Hide one layer by id, without selecting it. An op that converts the layer in place (a smart
 * filter makes it a Smart Object) gives it a new id: when the id is gone, the document's active
 * layer is hidden instead, but only if it has the same name.
 */
export function hideLayerScript(layerId: number, docId: number, name: string): string {
  return `var __L=charIDToTypeID('Lyr '),__D=charIDToTypeID('Dcmn');var __id=${layerId};
try{var __q=new ActionReference();__q.putIdentifier(__L,__id);__q.putIdentifier(__D,${docId});executeActionGet(__q);}
catch(eGone){var __a=new ActionReference();__a.putEnumerated(__L,charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));__a.putIdentifier(__D,${docId});
var __ad=executeActionGet(__a);if(__ad.getString(charIDToTypeID('Nm  '))!==${JSON.stringify(name)})return {hidden:false};__id=__ad.getInteger(stringIDToTypeID('layerID'));}
var __r=new ActionReference();__r.putIdentifier(__L,__id);__r.putIdentifier(__D,${docId});
var __ls=new ActionList();__ls.putReference(__r);var __d=new ActionDescriptor();__d.putList(charIDToTypeID('null'),__ls);
executeAction(charIDToTypeID('Hd  '),__d,DialogModes.NO);return {hidden:true};`;
}

/** SHOW_ACTIVE_LAYER, but a layer that is already shown is left alone and nothing is hidden after. */
const SHOW_ACTIVE_LAYER_IF_HIDDEN =
  "var __d=app.activeDocument;var __l=__d.activeLayer;if(__l.visible||typeof __l.id!=='number'||typeof __d.id!=='number')return {};__l.visible=true;return {layer:__l.id,name:__l.name,doc:__d.id};";

/**
 * Show the active layer with `source`, and hide it again when the call ends, failed or not.
 * Returns whether it showed a layer.
 */
async function showActiveLayerForCall(
  ctx: BindContext,
  source: string,
  fallbackName: string
): Promise<boolean> {
  if (!ctx.defer || !ctx.executeScript) return false;
  const shown = (await script(ctx, source)) as
    { layer?: unknown; name?: unknown; doc?: unknown } | undefined;
  const layerId = shown?.layer;
  const docId = shown?.doc;
  const name = typeof shown?.name === 'string' ? shown.name : fallbackName;
  if (!Number.isInteger(layerId) || !Number.isInteger(docId)) return false;
  ctx.defer(async () => {
    await script(ctx, hideLayerScript(layerId as number, docId as number, name));
  });
  return true;
}

/**
 * Select the named layer first, when the call names one. Selecting keeps a hidden layer hidden;
 * Photoshop refuses many edits on a hidden layer, so it is shown for the op and hidden again
 * after it.
 */
export async function targetLayer(
  ctx: BindContext,
  args: Record<string, unknown>
): Promise<boolean> {
  if (typeof args.layer !== 'string' || !args.layer) return false;
  const r = await must(ctx, 'ps_select_layer', { name: args.layer });
  const visible = (r.structuredContent as { visible?: unknown } | undefined)?.visible;
  if (visible !== false) return false;
  return showActiveLayerForCall(ctx, SHOW_ACTIVE_LAYER, args.layer);
}

/**
 * For an op that moves or resizes the active layer when the call names none: a hidden active
 * layer is shown for the op and hidden again after it, as targetLayer does for a named layer.
 */
export async function showHiddenActiveLayer(
  ctx: BindContext,
  args: Record<string, unknown>
): Promise<void> {
  if (typeof args.layer === 'string' && args.layer) return;
  await showActiveLayerForCall(ctx, SHOW_ACTIVE_LAYER_IF_HIDDEN, '');
}

/**
 * Run an edit on the active layer. Photoshop refuses a move, resize or opacity change on a hidden
 * layer as "not currently available", and the refusal reads as a Photoshop limit: when that
 * happens and the active layer is hidden, show it, run the edit once more, and hide it again when
 * the call ends. Any other failure, and a refusal on a layer that is shown, passes through as it
 * was. Only for an edit that fails whole: one that applies part of itself before refusing would
 * apply that part twice.
 *
 * The layer shown is the active one. An edit that selects its own layer and puts the one that was active
 * back (ps_set_layer with a layer name) leaves a different layer active when it refuses: pass
 * `show`, which shows the layer the edit is for and says whether it showed one.
 */
export async function retryOnHiddenLayer<T>(
  ctx: BindContext,
  edit: () => Promise<T>,
  show?: () => Promise<boolean>
): Promise<T> {
  try {
    return await edit();
  } catch (e) {
    if (!(e instanceof Error) || !/not currently available/i.test(e.message)) throw e;
    let shown = false;
    try {
      shown = show
        ? await show()
        : await showActiveLayerForCall(ctx, SHOW_ACTIVE_LAYER_IF_HIDDEN, '');
    } catch {
      // Nothing to show: the refusal has another cause, so report that one.
    }
    if (!shown) throw e;
    return edit();
  }
}

/** The shared blend modes in Photoshop's names. pass_through (groups only) is set separately. */
export const BLEND: Record<string, string> = {
  normal: 'NORMAL',
  dissolve: 'DISSOLVE',
  darken: 'DARKEN',
  multiply: 'MULTIPLY',
  color_burn: 'COLORBURN',
  linear_burn: 'LINEARBURN',
  darker_color: 'DARKERCOLOR',
  lighten: 'LIGHTEN',
  screen: 'SCREEN',
  color_dodge: 'COLORDODGE',
  linear_dodge: 'LINEARDODGE',
  lighter_color: 'LIGHTERCOLOR',
  overlay: 'OVERLAY',
  soft_light: 'SOFTLIGHT',
  hard_light: 'HARDLIGHT',
  vivid_light: 'VIVIDLIGHT',
  linear_light: 'LINEARLIGHT',
  pin_light: 'PINLIGHT',
  hard_mix: 'HARDMIX',
  difference: 'DIFFERENCE',
  exclusion: 'EXCLUSION',
  subtract: 'SUBTRACT',
  divide: 'DIVIDE',
  hue: 'HUE',
  saturation: 'SATURATION',
  color: 'COLORBLEND',
  luminosity: 'LUMINOSITY',
};

export const COMBINE: Record<string, string> = {
  replace: 'replace',
  add: 'add',
  subtract: 'subtract',
  intersect: 'intersect',
};

/**
 * Photoshop Black & White weights that give Rec. 709 luminance for each pure hue: the hue's
 * linear-light luminance, encoded to sRGB, as a percentage.
 */
export const BW_LUMINANCE = {
  bw_reds: 50,
  bw_yellows: 97,
  bw_greens: 86,
  bw_cyans: 90,
  bw_blues: 30,
  bw_magentas: 57,
} as const;

/**
 * The layers family in Photoshop. Smart objects, the common transforms, placing and Apply Image
 * run Photoshop's own tools; layer styles, anchored transforms, fitting into a region and
 * distorting run small scripts, because no ps_* tool covers them. A transform acts on the whole
 * layer: a selection the person has is set aside around it and put back afterwards.
 */
import type { ToolResult } from '../../../core/tool-registry.js';
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import {
  AM,
  HAS_SELECTION,
  refuseAdjustment,
  retryOnHiddenLayer,
  script,
  targetLayer,
} from '../../adapters/photoshop-lib.js';
import { hexToRgb, must, ok, pick, sc, withFields } from '../../adapters/util.js';
import { anchorFraction, scalePercents, freeParts } from './fields.js';
import { placeCutOut } from './cut-out.js';
import { photoshopCutOut } from './cut-out-photoshop.js';
import { STYLE_FIELDS } from './spec.js';
import {
  READ_SELECTION_OUTLINE,
  homographyAt,
  meshFromSurface,
  selectionCorners,
  type OutlineRead,
} from '../../../perception/selection-outline.js';

type Args = Record<string, unknown>;
type Box = { x: number; y: number; width: number; height: number };

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

/** A script whose own error comes back as the verb's failure, not a crash. */
async function run(ctx: BindContext, body: string): Promise<unknown> {
  try {
    return await script(ctx, body);
  } catch (e) {
    if (e instanceof VerbError) throw e;
    throw new VerbError(e instanceof Error ? e.message : String(e), 'edit_failed');
  }
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

// ── layer_style ─────────────────────────────────────────────────────────────

/** Each style's key in the layer's effects, and the key of its several-instances list. */
const STYLE_KEY: Record<string, { key: string; multi?: string }> = {
  drop_shadow: { key: 'DrSh', multi: 'dropShadowMulti' },
  inner_shadow: { key: 'IrSh', multi: 'innerShadowMulti' },
  outer_glow: { key: 'OrGl' },
  inner_glow: { key: 'IrGl' },
  stroke: { key: 'FrFX', multi: 'frameFXMulti' },
  color_overlay: { key: 'SoFi', multi: 'solidFillMulti' },
};

/** What a new style starts with, in the verb's own field names. */
export const STYLE_DEFAULTS: Record<string, Args> = {
  drop_shadow: {
    color: '#000000',
    opacity: 50,
    angle_degrees: 90,
    distance_px: 8,
    spread_percent: 0,
    size_px: 12,
  },
  inner_shadow: {
    color: '#000000',
    opacity: 50,
    angle_degrees: 90,
    distance_px: 8,
    spread_percent: 0,
    size_px: 12,
  },
  outer_glow: { color: '#ffffff', opacity: 50, spread_percent: 0, size_px: 12 },
  inner_glow: { color: '#ffffff', opacity: 50, spread_percent: 0, size_px: 12 },
  stroke: { color: '#000000', opacity: 100, size_px: 3, position: 'outside' },
  color_overlay: { color: '#000000', opacity: 100 },
};

/** The parts of one style that never change: its blend and Photoshop's own switches. */
const STYLE_FIXED: Record<string, string> = {
  drop_shadow:
    "e.putEnumerated(c('Md  '),c('BlnM'),c('Mltp'));e.putUnitDouble(c('Nose'),c('#Prc'),0);e.putBoolean(c('AntA'),false);e.putBoolean(t('layerConceals'),true);",
  inner_shadow:
    "e.putEnumerated(c('Md  '),c('BlnM'),c('Mltp'));e.putUnitDouble(c('Nose'),c('#Prc'),0);e.putBoolean(c('AntA'),false);",
  outer_glow:
    "e.putEnumerated(c('Md  '),c('BlnM'),c('Scrn'));e.putUnitDouble(c('Nose'),c('#Prc'),0);e.putEnumerated(c('GlwT'),c('BETE'),c('SfBL'));e.putUnitDouble(c('Inpr'),c('#Prc'),50);e.putUnitDouble(c('ShdN'),c('#Prc'),0);",
  inner_glow:
    "e.putEnumerated(c('Md  '),c('BlnM'),c('Scrn'));e.putUnitDouble(c('Nose'),c('#Prc'),0);e.putEnumerated(c('GlwT'),c('BETE'),c('SfBL'));e.putUnitDouble(c('Inpr'),c('#Prc'),50);e.putUnitDouble(c('ShdN'),c('#Prc'),0);",
  stroke:
    "e.putEnumerated(c('PntT'),c('FrFl'),c('SClr'));e.putEnumerated(c('Md  '),c('BlnM'),c('Nrml'));e.putBoolean(t('overprint'),false);",
  color_overlay: "e.putEnumerated(c('Md  '),c('BlnM'),c('Nrml'));",
};

const STROKE_POSITION: Record<string, string> = {
  outside: 'OutF',
  inside: 'InsF',
  center: 'CtrF',
};

/** Refuse a setting the style doesn't have: it would be silently ignored. */
export function checkStyleFields(style: string, a: Args): void {
  const wrong = Object.keys(STYLE_FIELDS).filter(
    (f) => a[f] !== undefined && !STYLE_FIELDS[f].includes(style)
  );
  if (wrong.length) {
    throw new VerbError(
      `${style} has no ${wrong.join(', ')}. ${wrong
        .map((f) => `${f} is for ${STYLE_FIELDS[f].join(', ')}`)
        .join('; ')}.`,
      'bad_input',
      { fields: wrong }
    );
  }
}

/** The Action Manager lines that write the given settings onto the effect `e`. */
export function styleSettingLines(style: string, s: Args): string {
  const out: string[] = [];
  if (s.color !== undefined) {
    const [r, g, b] = hexToRgb(s.color);
    out.push(
      `var k=new ActionDescriptor();k.putDouble(c('Rd  '),${r});k.putDouble(c('Grn '),${g});k.putDouble(c('Bl  '),${b});e.putObject(c('Clr '),c('RGBC'),k);`
    );
  }
  const unit = (id: string, u: string, v: unknown) =>
    out.push(`e.putUnitDouble(c('${id}'),c('${u}'),${Number(v)});`);
  if (s.opacity !== undefined) unit('Opct', '#Prc', s.opacity);
  if (s.size_px !== undefined) unit(style === 'stroke' ? 'Sz  ' : 'blur', '#Pxl', s.size_px);
  if (s.spread_percent !== undefined) unit('Ckmt', '#Prc', s.spread_percent);
  if (s.distance_px !== undefined) unit('Dstn', '#Pxl', s.distance_px);
  if (s.angle_degrees !== undefined) {
    // The angle stays this layer's own, not the document's global light.
    out.push(`e.putBoolean(c('uglg'),false);`);
    unit('lagl', '#Ang', s.angle_degrees);
  }
  if (s.position !== undefined) {
    out.push(
      `e.putEnumerated(c('Styl'),c('FStl'),c('${STROKE_POSITION[String(s.position)] ?? 'OutF'}'));`
    );
  }
  return out.join('');
}

/** Every effect key a layer's styles may hold, to tell whether any is left. */
const ALL_EFFECT_KEYS = `[c('DrSh'),c('IrSh'),c('OrGl'),c('IrGl'),c('FrFX'),c('SoFi'),c('ebbl'),c('ChFX'),c('GrFl'),t('patternFill'),t('dropShadowMulti'),t('innerShadowMulti'),t('frameFXMulti'),t('solidFillMulti'),t('gradientFillMulti')]`;

/** Read the active layer's effects into `fx`, or start an empty set. */
const READ_EFFECTS = `${AM}
var lr=new ActionReference();lr.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));
var L=executeActionGet(lr);
if(app.activeDocument.activeLayer.isBackgroundLayer)throw new Error("Photoshop can't style the Background layer. Duplicate it (layer op=duplicate) or make it a smart object first.");
var fx;if(L.hasKey(c('Lefx'))){fx=L.getObjectValue(c('Lefx'));}else{fx=new ActionDescriptor();fx.putUnitDouble(c('Scl '),c('#Prc'),100);}`;

const WRITE_EFFECTS = `var d=new ActionDescriptor();var r=new ActionReference();r.putProperty(c('Prpr'),c('Lefx'));r.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));
d.putReference(c('null'),r);d.putObject(c('T   '),c('Lefx'),fx);executeAction(c('setd'),d,DialogModes.NO);`;

/**
 * add, set or remove one style on the active layer, keeping every other style it has. Photoshop
 * may hold several of one style in a list; this verb keeps one of each, so that list is replaced.
 */
export function styleScript(op: 'add' | 'set' | 'remove', style: string, s: Args): string {
  const { key, multi } = STYLE_KEY[style];
  const K = `c('${key}')`;
  const M = multi ? `t('${multi}')` : '';
  const has = `(fx.hasKey(${K})${multi ? `||fx.hasKey(${M})` : ''})`;
  const dropMulti = multi ? `if(fx.hasKey(${M}))fx.erase(${M});` : '';
  if (op === 'remove') {
    return `${READ_EFFECTS}
if(!${has})throw new Error('The layer has no ${style} to remove.');
if(fx.hasKey(${K}))fx.erase(${K});${dropMulti}
var ks=${ALL_EFFECT_KEYS};var left=false;for(var i=0;i<ks.length;i++)if(fx.hasKey(ks[i]))left=true;
if(left){${WRITE_EFFECTS}}else{var cd=new ActionDescriptor();var cr=new ActionReference();cr.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));cd.putReference(c('null'),cr);executeAction(t('disableLayerStyle'),cd,DialogModes.NO);}
return {removed:'${style}',layer:app.activeDocument.activeLayer.name};`;
  }
  const start =
    op === 'add'
      ? `var e=new ActionDescriptor();e.putBoolean(c('enab'),true);e.putBoolean(t('present'),true);e.putBoolean(t('showInDialog'),true);${STYLE_FIXED[style]}`
      : `if(!${has})throw new Error('The layer has no ${style} to change. Use op add.');
var e;if(fx.hasKey(${K})){e=fx.getObjectValue(${K});}else{e=fx.getList(${M}).getObjectValue(0);}`;
  return `${READ_EFFECTS}
${start}
${styleSettingLines(style, s)}
${dropMulti}fx.putObject(${K},${K},e);
${WRITE_EFFECTS}
return {style:'${style}',layer:app.activeDocument.activeLayer.name};`;
}

/** The styles on a layer, read without selecting it. */
export function listStylesScript(layer: string | undefined): string {
  const ref =
    layer === undefined
      ? `lr.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));`
      : `lr.putName(c('Lyr '),${JSON.stringify(layer)});`;
  const names = Object.entries(STYLE_KEY)
    .map(
      ([style, { key, multi }]) => `['${style}',c('${key}'),${multi ? `t('${multi}')` : 'null'}]`
    )
    .join(',');
  return `${AM}
var lr=new ActionReference();${ref}
var L=executeActionGet(lr);var name=L.getString(c('Nm  '));
if(!L.hasKey(c('Lefx')))return {layer:name,styles:[]};
var fx=L.getObjectValue(c('Lefx'));var out=[];var S=[${names}];
function hex(v){var s=Math.round(v).toString(16);return s.length<2?'0'+s:s;}
function read(style,e){var o={style:style};
if(e.hasKey(c('enab')))o.enabled=e.getBoolean(c('enab'));
if(e.hasKey(c('Opct')))o.opacity=e.getUnitDoubleValue(c('Opct'));
if(e.hasKey(c('Clr '))){var k=e.getObjectValue(c('Clr '));try{o.color='#'+hex(k.getDouble(c('Rd  ')))+hex(k.getDouble(c('Grn ')))+hex(k.getDouble(c('Bl  ')));}catch(x){}}
if(e.hasKey(c('blur')))o.size_px=e.getUnitDoubleValue(c('blur'));
if(e.hasKey(c('Sz  ')))o.size_px=e.getUnitDoubleValue(c('Sz  '));
if(e.hasKey(c('Ckmt')))o.spread_percent=e.getUnitDoubleValue(c('Ckmt'));
if(e.hasKey(c('Dstn')))o.distance_px=e.getUnitDoubleValue(c('Dstn'));
if(e.hasKey(c('lagl')))o.angle_degrees=e.getUnitDoubleValue(c('lagl'));
if(e.hasKey(c('Styl'))){var p=typeIDToCharID(e.getEnumerationValue(c('Styl')));o.position=p==='InsF'?'inside':p==='CtrF'?'center':'outside';}
return o;}
for(var i=0;i<S.length;i++){var s=S[i];
if(s[2]&&fx.hasKey(s[2])){var l=fx.getList(s[2]);for(var j=0;j<l.count;j++)out.push(read(s[0],l.getObjectValue(j)));}
else if(fx.hasKey(s[1]))out.push(read(s[0],fx.getObjectValue(s[1])));}
var other=[];var O=[['bevel_emboss',c('ebbl')],['satin',c('ChFX')],['gradient_overlay',c('GrFl')],['pattern_overlay',t('patternFill')]];
for(var q=0;q<O.length;q++)if(fx.hasKey(O[q][1]))other.push(O[q][0]);
return {layer:name,styles:out,other_styles:other};`;
}

const styleOps: Record<string, Binding> = {
  add: bind('ps_add_layer_style', async (a, ctx) => {
    const style = String(a.style);
    checkStyleFields(style, a);
    await targetLayer(ctx, a);
    const settings = { ...STYLE_DEFAULTS[style], ...pick(a, ...Object.keys(STYLE_FIELDS)) };
    const r = (await run(ctx, styleScript('add', style, settings))) as Args | undefined;
    return ok(`Added ${style} to "${String(r?.layer ?? a.layer ?? 'the layer')}".`, {
      style,
      ...(r?.layer !== undefined ? { layer: r.layer } : {}),
    });
  }),
  set: bind('ps_add_layer_style', async (a, ctx) => {
    const style = String(a.style);
    checkStyleFields(style, a);
    const settings = pick(a, ...Object.keys(STYLE_FIELDS));
    if (!Object.keys(settings).length) {
      throw new VerbError(
        `Nothing to change: give a setting of ${style} (${Object.keys(STYLE_FIELDS)
          .filter((f) => STYLE_FIELDS[f].includes(style))
          .join(', ')}).`,
        'bad_input'
      );
    }
    await targetLayer(ctx, a);
    const r = (await run(ctx, styleScript('set', style, settings))) as Args | undefined;
    return ok(`Changed ${style} on "${String(r?.layer ?? a.layer ?? 'the layer')}".`, {
      style,
      ...(r?.layer !== undefined ? { layer: r.layer } : {}),
    });
  }),
  remove: bind('ps_add_layer_style', async (a, ctx) => {
    const style = String(a.style);
    await targetLayer(ctx, a);
    const r = (await run(ctx, styleScript('remove', style, {}))) as Args | undefined;
    return ok(`Removed ${style}.`, {
      removed: style,
      ...(r?.layer !== undefined ? { layer: r.layer } : {}),
    });
  }),
  clear: bind('ps_add_layer_style', async (a, ctx) => {
    await targetLayer(ctx, a);
    const r = (await run(
      ctx,
      `${AM}
var d=new ActionDescriptor();var r=new ActionReference();r.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));d.putReference(c('null'),r);
executeAction(t('disableLayerStyle'),d,DialogModes.NO);
return {layer:app.activeDocument.activeLayer.name};`
    )) as Args | undefined;
    return ok('Removed every style.', {
      cleared: true,
      ...(r?.layer !== undefined ? { layer: r.layer } : {}),
    });
  }),
  list: bind('ps_add_layer_style', async (a, ctx) => {
    const r = (await run(
      ctx,
      listStylesScript(typeof a.layer === 'string' ? a.layer : undefined)
    )) as Args | undefined;
    const styles = (r?.styles as Args[] | undefined) ?? [];
    return ok(
      styles.length
        ? `${styles.length} style${styles.length === 1 ? '' : 's'}: ${styles.map((s) => String(s.style)).join(', ')}.`
        : 'No styles on the layer.',
      r ?? { styles: [] }
    );
  }),
};

// ── transform_layer ─────────────────────────────────────────────────────────

const KEEP = 'editmamei-transform-keep';

/** Store the selection and drop it, so a transform takes the whole layer. */
export const SET_SELECTION_ASIDE = `var doc=app.activeDocument;
if(!${HAS_SELECTION})return {kept:false};
var ch=doc.channels.add();ch.name='${KEEP}';doc.selection.store(ch);doc.selection.deselect();
doc.activeChannels=doc.componentChannels;return {kept:true};`;

export const RESTORE_SELECTION = `var doc=app.activeDocument;var ch=doc.channels.getByName('${KEEP}');
doc.selection.load(ch);ch.remove();doc.activeChannels=doc.componentChannels;return {restored:true};`;

/** Run a transform on the whole layer, with any selection set aside and put back after. */
async function wholeLayer(
  ctx: BindContext,
  a: Args,
  body: () => Promise<ToolResult>
): Promise<ToolResult> {
  await targetLayer(ctx, a);
  const kept = (await run(ctx, SET_SELECTION_ASIDE)) as { kept?: boolean } | undefined;
  try {
    return await retryOnHiddenLayer(ctx, body);
  } finally {
    if (kept?.kept) await run(ctx, RESTORE_SELECTION);
  }
}

/** The active layer's box, without its styles where Photoshop can say. */
export const LAYER_BOX = `var L=app.activeDocument.activeLayer;var b=L.boundsNoEffects!==undefined?L.boundsNoEffects:L.bounds;
return {x:b[0].as('px'),y:b[1].as('px'),width:b[2].as('px')-b[0].as('px'),height:b[3].as('px')-b[1].as('px')};`;

async function layerBox(ctx: BindContext): Promise<Box> {
  const b = (await run(ctx, LAYER_BOX)) as Partial<Box> | undefined;
  if (num(b?.x) === undefined || num(b?.y) === undefined || !num(b?.width) || !num(b?.height)) {
    throw new VerbError("Couldn't read the layer's size; it may be empty.", 'edit_failed');
  }
  return b as Box;
}

/** Each anchor as Photoshop's transform reference point. */
const QCS: Record<string, string> = {
  top_left: 'Qcs0',
  top_right: 'Qcs1',
  bottom_right: 'Qcs2',
  bottom_left: 'Qcs3',
  top: 'Qcs4',
  right: 'Qcs5',
  bottom: 'Qcs6',
  left: 'Qcs7',
  center: 'Qcsa',
};

const PROMOTE = `var L=app.activeDocument.activeLayer;var promoted=false;
if(L.isBackgroundLayer){var bn=L.name;L.isBackgroundLayer=false;L.name=bn;promoted=true;}`;

const RESULT_BOX = `var nb=L.boundsNoEffects!==undefined?L.boundsNoEffects:L.bounds;
return {bounds:{x:nb[0].as('px'),y:nb[1].as('px'),width:nb[2].as('px')-nb[0].as('px'),height:nb[3].as('px')-nb[1].as('px')},background_promoted:promoted};`;

/**
 * One Free Transform of the active layer around an anchor: scale (percent, negative mirrors),
 * rotate and skew.
 */
export function transformScript(t: {
  anchor?: string;
  width_percent?: number;
  height_percent?: number;
  angle_degrees?: number;
  horizontal_degrees?: number;
  vertical_degrees?: number;
  /** A move [dx, dy] in pixels, in the same transform. */
  offset?: [number, number];
  /** The Intp char id; default bicubic. */
  interpolation?: string;
}): string {
  const skew =
    t.horizontal_degrees !== undefined || t.vertical_degrees !== undefined
      ? `var s=new ActionDescriptor();s.putUnitDouble(c('Hrzn'),c('#Ang'),${t.horizontal_degrees ?? 0});s.putUnitDouble(c('Vrtc'),c('#Ang'),${t.vertical_degrees ?? 0});d.putObject(c('Skew'),c('Pnt '),s);`
      : '';
  return `${AM}
${PROMOTE}
var d=new ActionDescriptor();var r=new ActionReference();r.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));d.putReference(c('null'),r);
d.putEnumerated(c('FTcs'),c('QCSt'),c('${QCS[t.anchor ?? 'center'] ?? 'Qcsa'}'));
var o=new ActionDescriptor();o.putUnitDouble(c('Hrzn'),c('#Pxl'),${t.offset?.[0] ?? 0});o.putUnitDouble(c('Vrtc'),c('#Pxl'),${t.offset?.[1] ?? 0});d.putObject(c('Ofst'),c('Ofst'),o);
d.putUnitDouble(c('Wdth'),c('#Prc'),${t.width_percent ?? 100});d.putUnitDouble(c('Hght'),c('#Prc'),${t.height_percent ?? 100});
${skew}d.putUnitDouble(c('Angl'),c('#Ang'),${t.angle_degrees ?? 0});
d.putEnumerated(c('Intr'),c('Intp'),c('${t.interpolation ?? 'Bcbc'}'));
executeAction(c('Trnf'),d,DialogModes.NO);
${RESULT_BOX}`;
}

/** Cells each way in the distort's mesh: a projective map is smooth, so a few are exact enough. */
const QUAD_CELLS = 4;

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Pull the active layer's four corners onto `corners` (top-left, top-right, bottom-right,
 * bottom-left). Photoshop's Trnf takes no free corners from a script, so this is a custom warp:
 * a projective mesh from the layer's box onto the corners, which keeps straight lines straight.
 * Live type can't be warped this way, so it is refused with the way round.
 */
export function quadWarpScript(corners: number[][], interpolation = 'Bcbc'): string {
  const [tl, tr, br, bl] = corners.map(([x, y]) => ({ x, y }));
  const mesh = meshFromSurface(
    (u, v) => homographyAt({ tl, tr, br, bl }, u, v),
    QUAD_CELLS,
    QUAD_CELLS
  );
  const grid = JSON.stringify(mesh.map((p) => [r2(p.x), r2(p.y)]));
  return `${AM}
${PROMOTE}
if(__kindOf(L)===LayerKind.TEXT)throw new Error("Photoshop can't distort live text. Convert the layer with smart_object op=convert (the text stays editable inside), then distort it.");
var mb=L.boundsNoEffects!==undefined?L.boundsNoEffects:L.bounds;var X0=mb[0].as('px'),Y0=mb[1].as('px'),X1=mb[2].as('px'),Y1=mb[3].as('px');
if(X1<=X0||Y1<=Y0)throw new Error('The layer is empty: nothing to distort.');
var G=${grid};var N=${QUAD_CELLS};
var ml=new ActionList();for(var k=0;k<G.length;k++){var mp=new ActionDescriptor();mp.putUnitDouble(c('Hrzn'),c('#Pxl'),G[k][0]);mp.putUnitDouble(c('Vrtc'),c('#Pxl'),G[k][1]);ml.putObject(t('rationalPoint'),mp);}
var sx=new ActionList(),sy=new ActionList();
for(var i=0;i<=N;i++){var a=new ActionDescriptor();a.putUnitDouble(t('quiltSliceX'),c('#Pxl'),X0+(X1-X0)*i/N);sx.putObject(c('UntF'),a);
var e=new ActionDescriptor();e.putUnitDouble(t('quiltSliceY'),c('#Pxl'),Y0+(Y1-Y0)*i/N);sy.putObject(c('UntF'),e);}
var env=new ActionDescriptor();env.putList(t('quiltSliceX'),sx);env.putList(t('quiltSliceY'),sy);env.putList(t('meshPoints'),ml);
function fr(){var f=new ActionDescriptor();f.putDouble(c('Top '),Y0);f.putDouble(c('Left'),X0);f.putDouble(c('Btom'),Y1);f.putDouble(c('Rght'),X1);return f;}
function wd(style){var w=new ActionDescriptor();w.putEnumerated(t('warpStyle'),t('warpStyle'),t(style));w.putDouble(t('warpValue'),0);w.putDouble(t('warpPerspective'),0);w.putDouble(t('warpPerspectiveOther'),0);w.putEnumerated(t('warpRotate'),c('Ornt'),c('Hrzn'));w.putObject(t('bounds'),t('classFloatRect'),fr());w.putInteger(t('uOrder'),4);w.putInteger(t('vOrder'),4);return w;}
var q=wd('warpCustom');q.putInteger(t('deformNumRows'),3*N+1);q.putInteger(t('deformNumCols'),3*N+1);q.putObject(t('customEnvelopeWarp'),t('customEnvelopeWarp'),env);
var d=new ActionDescriptor();var r=new ActionReference();r.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));d.putReference(c('null'),r);
d.putEnumerated(c('FTcs'),c('QCSt'),c('Qcsa'));
var o=new ActionDescriptor();o.putUnitDouble(c('Hrzn'),c('#Pxl'),0);o.putUnitDouble(c('Vrtc'),c('#Pxl'),0);d.putObject(c('Ofst'),c('Ofst'),o);
d.putBoolean(c('Lnkd'),true);d.putObject(t('quiltWarp'),t('quiltWarp'),q);d.putObject(t('warp'),t('warp'),wd('warpNone'));
d.putEnumerated(c('Intr'),c('Intp'),c('${interpolation}'));
executeAction(c('Trnf'),d,DialogModes.NO);
${RESULT_BOX}`;
}

/** The canvas as a box, for fitting a layer to the whole document. */
const CANVAS_BOX = `var d=app.activeDocument;return {x:0,y:0,width:d.width.as('px'),height:d.height.as('px')};`;

/** Scale the active layer evenly into a box and center it there. */
export function fitScript(region: Box, cover: boolean): string {
  return `${PROMOTE}
var b=L.boundsNoEffects!==undefined?L.boundsNoEffects:L.bounds;
var lw=b[2].as('px')-b[0].as('px'),lh=b[3].as('px')-b[1].as('px');
if(lw<=0||lh<=0)throw new Error('The layer is empty: nothing to fit.');
var k=${cover ? 'Math.max' : 'Math.min'}(${region.width}/lw,${region.height}/lh);
L.resize(k*100,k*100,AnchorPosition.MIDDLECENTER);
var m=L.boundsNoEffects!==undefined?L.boundsNoEffects:L.bounds;
var cx=(m[0].as('px')+m[2].as('px'))/2,cy=(m[1].as('px')+m[3].as('px'))/2;
L.translate(new UnitValue(${region.x + region.width / 2}-cx,'px'),new UnitValue(${region.y + region.height / 2}-cy,'px'));
${RESULT_BOX}`;
}

function point(v: unknown): [number, number] {
  const [x, y] = v as number[];
  return [x, y];
}

const isCenter = (a: Args) => a.anchor === undefined || a.anchor === 'center';

const T = 'ps_transform_layer';

/** Photoshop's resampling filters by char id; nohalo and lohalo are GIMP's and are refused. */
const INTERPOLATION: Record<string, string> = { none: 'Nrst', linear: 'Blnr', cubic: 'Bcbc' };

/**
 * The char id of a filter other than the default, which runs through a transform script; cubic
 * and no filter keep the plain tool.
 */
function resampleId(a: Args): string | undefined {
  const v = a.interpolation;
  if (v === undefined || v === 'cubic') return undefined;
  const id = INTERPOLATION[String(v)];
  if (!id) {
    throw new VerbError(
      `Photoshop resamples a layer transform none, linear or cubic: leave out interpolation, or use one of them (${String(v)} is GIMP's).`,
      'unsupported_field',
      { editor: 'photoshop', fields: ['interpolation'] }
    );
  }
  return id;
}

/** A transform binding that refuses a resampling filter Photoshop doesn't have (nohalo, lohalo). */
const resampling = (run: Binding['run']): Binding =>
  bind(
    T,
    async (a, ctx) => {
      resampleId(a);
      return run(a, ctx);
    },
    { unsupportedValues: { interpolation: ['nohalo', 'lohalo'] } }
  );

/** A move's answer with the layer's box as every other verb gives it. */
function withBox(r: ToolResult): ToolResult {
  const { left, top, right, bottom } = (sc(r).new_bounds ?? {}) as Record<string, unknown>;
  const [x, y, x2, y2] = [left, top, right, bottom].map(num);
  if (x === undefined || y === undefined || x2 === undefined || y2 === undefined) return r;
  return withFields(r, { bounds: { x, y, width: x2 - x, height: y2 - y } });
}

const transformOps: Record<string, Binding> = {
  move: bind(T, async (a, ctx) =>
    withBox(
      await wholeLayer(ctx, a, async () => {
        if ((a.to === undefined) === (a.by === undefined)) {
          throw new VerbError('move takes to or by: one of them.', 'bad_input');
        }
        if (a.by !== undefined) {
          if (a.anchor !== undefined) {
            throw new VerbError('anchor goes with to, not by.', 'bad_input');
          }
          const [dx, dy] = point(a.by);
          return must(ctx, T, { op: 'move', delta_x: dx, delta_y: dy });
        }
        const [x, y] = point(a.to);
        const anchor = String(a.anchor ?? 'top_left');
        if (anchor === 'top_left')
          return must(ctx, T, { op: 'move', absolute_x: x, absolute_y: y });
        if (anchor === 'center')
          return must(ctx, T, { op: 'move', center_on_x: x, center_on_y: y });
        const b = await layerBox(ctx);
        const [fx, fy] = anchorFraction(anchor);
        return must(ctx, T, {
          op: 'move',
          delta_x: x - (b.x + fx * b.width),
          delta_y: y - (b.y + fy * b.height),
        });
      })
    )
  ),
  scale: resampling((a, ctx) =>
    wholeLayer(ctx, a, async () => {
      const { x, y } = scalePercents(a);
      const intp = resampleId(a);
      if (!intp && (isCenter(a) || a.anchor === 'top_left')) {
        const corner = a.anchor === 'top_left' ? { center_anchor: false } : {};
        return must(
          ctx,
          T,
          x === y
            ? { op: 'scale', scale_percent: x, ...corner }
            : { op: 'scale', scale_x_percent: x, scale_y_percent: y, ...corner }
        );
      }
      const r = await run(
        ctx,
        transformScript({
          anchor: String(a.anchor ?? 'center'),
          width_percent: x,
          height_percent: y,
          interpolation: intp,
        })
      );
      return ok(
        `Scaled the layer to ${x}% by ${y}% around its ${String(a.anchor ?? 'center')}.`,
        r as Args
      );
    })
  ),
  fit: resampling((a, ctx) =>
    wholeLayer(ctx, a, async () => {
      const intp = resampleId(a);
      if (a.region === undefined && !intp) {
        return must(ctx, T, { op: 'fit', mode: a.cover === true ? 'fill' : 'fit' });
      }
      if (intp) {
        // Scale by the filter's own transform, then center the layer in the region.
        const box = a.region ? (a.region as Box) : ((await run(ctx, CANVAS_BOX)) as Box);
        const b = await layerBox(ctx);
        const pick = a.cover === true ? Math.max : Math.min;
        const k = pick(box.width / b.width, box.height / b.height) * 100;
        await run(
          ctx,
          transformScript({
            anchor: 'center',
            width_percent: k,
            height_percent: k,
            interpolation: intp,
          })
        );
        await must(ctx, T, {
          op: 'move',
          center_on_x: box.x + box.width / 2,
          center_on_y: box.y + box.height / 2,
        });
        return ok(`Fitted the layer ${a.cover === true ? 'over' : 'into'} the region.`, {});
      }
      const r = await run(ctx, fitScript(a.region as Box, a.cover === true));
      return ok(`Fitted the layer ${a.cover === true ? 'over' : 'into'} the region.`, r as Args);
    })
  ),
  rotate: resampling((a, ctx) =>
    wholeLayer(ctx, a, async () => {
      const deg = Number(a.angle_degrees);
      const intp = resampleId(a);
      if (isCenter(a) && !intp) return must(ctx, T, { op: 'rotate', degrees: deg });
      const r = await run(
        ctx,
        transformScript({
          anchor: String(a.anchor ?? 'center'),
          angle_degrees: deg,
          interpolation: intp,
        })
      );
      return ok(
        `Rotated the layer ${deg} degrees around its ${String(a.anchor ?? 'center')}.`,
        r as Args
      );
    })
  ),
  flip: bind(T, (a, ctx) =>
    wholeLayer(ctx, a, async () => {
      if (isCenter(a)) return must(ctx, T, { op: 'flip', axis: a.direction });
      const h = a.direction === 'horizontal';
      const r = await run(
        ctx,
        transformScript({
          anchor: String(a.anchor),
          width_percent: h ? -100 : 100,
          height_percent: h ? 100 : -100,
        })
      );
      return ok(`Flipped the layer around its ${String(a.anchor ?? 'center')}.`, r as Args);
    })
  ),
  skew: resampling((a, ctx) =>
    wholeLayer(ctx, a, async () => {
      const h = num(a.horizontal_degrees);
      const v = num(a.vertical_degrees);
      if (h === undefined && v === undefined) {
        throw new VerbError('skew needs horizontal_degrees or vertical_degrees.', 'bad_input');
      }
      const intp = resampleId(a);
      if (isCenter(a) && !intp) {
        return must(ctx, T, {
          op: 'skew',
          ...(h !== undefined ? { skew_h_degrees: h } : {}),
          ...(v !== undefined ? { skew_v_degrees: v } : {}),
        });
      }
      const r = await run(
        ctx,
        transformScript({
          anchor: String(a.anchor ?? 'center'),
          horizontal_degrees: h ?? 0,
          vertical_degrees: v ?? 0,
          interpolation: intp,
        })
      );
      return ok(`Skewed the layer around its ${String(a.anchor ?? 'center')}.`, r as Args);
    })
  ),
  distort: resampling(async (a, ctx) => {
    const fromSelection = a.from_selection === true;
    if (fromSelection === (a.corners !== undefined)) {
      throw new VerbError(
        'distort takes corners, or from_selection true: one of them.',
        'bad_input'
      );
    }
    let corners = a.corners as number[][];
    let ignored = 0;
    if (fromSelection) {
      try {
        ({ corners, ignored } = selectionCorners(
          (await run(ctx, READ_SELECTION_OUTLINE)) as OutlineRead
        ));
      } catch (e) {
        throw new VerbError(
          `Couldn’t take corners from the selection: ${(e as Error).message.replace(/\.$/, '')}.`,
          'edit_failed'
        );
      }
    }
    return wholeLayer(ctx, a, async () => {
      const r = await run(ctx, quadWarpScript(corners, resampleId(a)));
      if (!fromSelection) return ok('Moved the layer’s corners.', r as Args);
      const note = ignored
        ? ` The selection had ${ignored + 1} parts; only the largest was used.`
        : '';
      return ok(`Moved the layer’s corners onto the selection’s.${note}`, {
        ...(r as Args),
        corners,
      });
    });
  }),
  free: resampling((a, ctx) =>
    wholeLayer(ctx, a, async () => {
      const f = freeParts(a);
      const anchor = String(a.anchor ?? 'center');
      const r = await run(
        ctx,
        transformScript({
          anchor,
          width_percent: f.x,
          height_percent: f.y,
          angle_degrees: f.angle,
          offset: [f.dx, f.dy],
          interpolation: resampleId(a),
        })
      );
      return ok(
        `Transformed the layer in one step: ${f.x}% by ${f.y}%, ${f.angle} degrees, moved by [${f.dx}, ${f.dy}], around its ${anchor}.`,
        r as Args
      );
    })
  ),
};

// ── place_image ─────────────────────────────────────────────────────────────

/** Find a group layer by name, anywhere in the layer tree, as `g`; throws when there is none. */
const FIND_GROUP = (name: string) => `var d=app.activeDocument;
function find(list,n){for(var i=0;i<list.length;i++){var L=list[i];if(L.typename==='LayerSet'){if(L.name===n)return L;var r=find(L.layers,n);if(r)return r;}}return null;}
var g=find(d.layers,${JSON.stringify(name)});if(!g)throw new Error(${JSON.stringify(`No group named "${name}".`)});`;

const placeImage = bind(
  'ps_place_image',
  async (a, ctx) => {
    if ((a.width_px !== undefined || a.height_px !== undefined) && a.scale_percent !== undefined) {
      throw new VerbError('Give width_px and height_px, or scale_percent, not both.', 'bad_input');
    }
    const s = num(a.scale_percent);
    // Checked first, so a wrong group name changes nothing.
    if (typeof a.group === 'string') await run(ctx, `${FIND_GROUP(a.group)}return {found:true};`);
    const r = await must(ctx, 'ps_place_image', {
      file_path: a.file_path,
      x: 0,
      y: 0,
      ...(s !== undefined ? { width_percent: s, height_percent: s } : {}),
    });
    const placed = sc(r);
    let layer = typeof placed.layerName === 'string' ? placed.layerName : undefined;
    // Named before it is fitted, so a caller can find it by its name when a later step fails.
    if (typeof a.name === 'string') {
      await must(ctx, 'ps_set_layer', { property: 'name', name: a.name });
      layer = a.name;
    }
    if (a.width_px !== undefined || a.height_px !== undefined) {
      const bounds = placed.layerBounds as { width?: unknown; height?: unknown } | undefined;
      const w = num(bounds?.width);
      const h = num(bounds?.height);
      if ((a.width_px !== undefined && !w) || (a.height_px !== undefined && !h)) {
        throw new VerbError("Couldn't read the placed image's size.", 'edit_failed');
      }
      const px = a.width_px !== undefined ? (Number(a.width_px) / Number(w)) * 100 : undefined;
      const py = a.height_px !== undefined ? (Number(a.height_px) / Number(h)) * 100 : undefined;
      // One side alone scales evenly; both stretch to the box.
      await must(
        ctx,
        'ps_transform_layer',
        px !== undefined && py !== undefined
          ? { op: 'scale', scale_x_percent: px, scale_y_percent: py }
          : { op: 'scale', scale_percent: px ?? py }
      );
    }
    // Photoshop places at the center of the view, which isn't always the canvas: move it.
    const [x, y] = a.at === undefined ? [0, 0] : point(a.at);
    await must(ctx, 'ps_transform_layer', { op: 'move', absolute_x: x, absolute_y: y });
    if (typeof a.group === 'string') {
      await run(
        ctx,
        `${FIND_GROUP(a.group)}d.activeLayer.move(g,ElementPlacement.INSIDE);return {moved:true};`
      );
    }
    return ok(`Placed ${String(a.file_path)} as "${layer ?? 'a new layer'}" at [${x}, ${y}].`, {
      ...(layer !== undefined ? { layer } : {}),
      at: [x, y],
    });
  },
  { needs: ['ps_transform_layer', 'ps_set_layer'] }
);

const cutOut: Binding = {
  // The tool behind each mode of select; without them there is nothing to cut with.
  needs: ['ps_select'],
  run: (a, ctx) => placeCutOut(a, ctx, photoshopCutOut),
};

// ── apply_image ─────────────────────────────────────────────────────────────

/** One channel of a source, in Photoshop's Apply Image and Calculations terms. */
export function channelSource(
  channel: unknown,
  savedName: unknown,
  field: string
): { channel: string; alpha?: string } {
  const c = String(channel);
  if (c === 'saved') {
    if (typeof savedName !== 'string') {
      throw new VerbError(`${field} saved needs the saved selection's name.`, 'bad_input');
    }
    return { channel: 'alpha', alpha: savedName };
  }
  if (savedName !== undefined) {
    throw new VerbError(`A saved selection's name goes with ${field} saved.`, 'bad_input');
  }
  return { channel: c };
}

const blendOf = (m: unknown) => (m === 'linear_dodge' ? 'add' : String(m));

const applyOps: Record<string, Binding> = {
  apply: bind('ps_apply_image', async (a, ctx) => {
    await targetLayer(ctx, a);
    const src = channelSource(a.channel ?? 'rgb', a.selection_name, 'channel');
    const r = await ctx.invoke('ps_apply_image', {
      ...(a.source !== undefined ? { source_layer: a.source } : {}),
      source_channel: src.channel,
      ...(src.alpha !== undefined ? { source_alpha_name: src.alpha } : {}),
      blend: blendOf(a.blend_mode),
      ...(a.opacity !== undefined ? { opacity: Math.round(Number(a.opacity)) } : {}),
      ...(a.in_place !== undefined ? { apply_to_active_layer: a.in_place } : {}),
    });
    const layer = sc(r).target_layer_name;
    return typeof layer === 'string' && !r.isError ? withFields(r, { layer }) : r;
  }),
  calculations: bind('ps_calculations', async (a, ctx) => {
    if (a.channel === 'rgb') {
      throw new VerbError(
        'calculations reads one channel of each source: red, green, blue or saved.',
        'bad_input'
      );
    }
    const one = channelSource(a.channel ?? 'red', a.selection_name, 'channel');
    const two = channelSource(a.channel2 ?? 'red', a.selection_name2, 'channel2');
    const r = await must(ctx, 'ps_calculations', {
      ...(a.source !== undefined ? { source1_layer: a.source } : {}),
      source1_channel: one.channel,
      ...(one.alpha !== undefined ? { source1_alpha_name: one.alpha } : {}),
      ...(a.source2 !== undefined ? { source2_layer: a.source2 } : {}),
      source2_channel: two.channel,
      ...(two.alpha !== undefined ? { source2_alpha_name: two.alpha } : {}),
      blend: blendOf(a.blend_mode),
      ...(a.opacity !== undefined ? { opacity: Math.round(Number(a.opacity)) } : {}),
    });
    let saved = sc(r).new_channel_name;
    if (typeof a.name === 'string') {
      if (typeof saved !== 'string') {
        throw new VerbError(
          "Made the channel, but couldn't read its name to rename it.",
          'edit_failed'
        );
      }
      await run(
        ctx,
        `app.activeDocument.channels.getByName(${JSON.stringify(saved)}).name=${JSON.stringify(a.name)};return {renamed:true};`
      );
      saved = a.name;
    }
    return withFields(r, typeof saved === 'string' ? { saved_selection: saved } : {});
  }),
};

export const photoshopLayers: AdapterBindings = {
  layer_style: styleOps,
  smart_object: {
    convert: bind('ps_convert_to_smart_object', async (a, ctx) => {
      await targetLayer(ctx, a);
      await refuseAdjustment(ctx, 'and would become an empty smart object', { together: true });
      const r = await ctx.invoke('ps_convert_to_smart_object', { mode: 'convert' });
      const layer = sc(r).layer_name;
      return typeof layer === 'string' && !r.isError ? withFields(r, { layer }) : r;
    }),
    copy: bind('ps_convert_to_smart_object', async (a, ctx) => {
      await targetLayer(ctx, a);
      const r = await ctx.invoke('ps_convert_to_smart_object', { mode: 'new_via_copy' });
      const layer = sc(r).layer_name;
      return typeof layer === 'string' && !r.isError ? withFields(r, { layer }) : r;
    }),
  },
  transform_layer: transformOps,
  place_image: { file: placeImage, cut_out: cutOut },
  apply_image: applyOps,
};

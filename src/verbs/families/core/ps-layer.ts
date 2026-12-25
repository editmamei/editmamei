/**
 * Read one Photoshop layer whole, in the verbs' terms: kind, visibility, opacity, blend mode, its
 * adjustment's settings and its Smart Filters' settings, each in the fields `edit` takes. One
 * script finds the layer (by name, or the selected one) and reads it by id without selecting it,
 * so a read changes nothing: no history state, no selection, a hidden layer stays hidden.
 */
import {
  DESC_LIB,
  findByNameScript,
  type PsDesc,
  type PsValue,
} from '../../adapters/ps-descriptor.js';
import { BLEND_MODES } from '../fields.js';
import { codecForEntry, filterOpacity } from '../adjust/ps-filters.js';
import {
  ADJUSTMENT_CLASS_TYPE,
  PS_ADJUSTMENT_CODECS,
  colorHexOf,
  readColorLookup,
} from './ps-adjustments.js';

type Args = Record<string, unknown>;

export type PsLayerRead =
  | { kind: 'none' }
  | { kind: 'ambiguous'; count: number }
  | { kind: 'no_layer' }
  | {
      kind: 'layer';
      name: string;
      id: number;
      lk: number | null;
      visible: boolean;
      opacity: PsValue;
      mode: string;
      adj?: { cls: string; settings: PsDesc };
      filters?: { entry: PsDesc; fid: string }[];
      width: number;
      height: number;
      bounds?: { left: number; top: number; width: number; height: number };
      text?: Record<string, unknown>;
    };

/** The read, after the layer's id is in `__id`. */
const READ_LAYER = `var __lr=new ActionReference();__lr.putIdentifier(charIDToTypeID('Lyr '),__id);
var __l=executeActionGet(__lr);function __s(n){return stringIDToTypeID(n);}
var __o={kind:'layer',name:__l.getString(charIDToTypeID('Nm  ')),id:__id,
lk:__l.hasKey(__s('layerKind'))?__l.getInteger(__s('layerKind')):null,
visible:__l.getBoolean(charIDToTypeID('Vsbl')),
opacity:__rv(__l,charIDToTypeID('Opct'),__l.getType(charIDToTypeID('Opct'))),
mode:__nm(__l.getEnumerationValue(charIDToTypeID('Md  '))),
width:app.activeDocument.width.as('px'),height:app.activeDocument.height.as('px')};
function __find(l){for(var i=0;i<l.length;i++){var L=l[i];if(L.id===__id)return L;if(L.typename==='LayerSet'){var r=__find(L.layers);if(r)return r;}}return null;}
try{var __L=__find(app.activeDocument.layers);if(__L){var __b=__L.boundsNoEffects!==undefined?__L.boundsNoEffects:__L.bounds;
var __x=__b[0].as('px'),__y=__b[1].as('px');__o.bounds={left:__x,top:__y,width:__b[2].as('px')-__x,height:__b[3].as('px')-__y};}}catch(__be){}
try{if(__L&&__kindOf(__L)===LayerKind.TEXT){var __ti=__L.textItem,__ppi=app.activeDocument.resolution/72,__t={};
try{__t.text=__ti.contents;}catch(__e1){}try{__t.font=__ti.font;}catch(__e2){}
try{__t.size_px=__ti.size.as('pt')*__ppi;}catch(__e3){}try{__t.color='#'+__ti.color.rgb.hexValue;}catch(__e4){}
try{__t.align=String(__ti.justification);}catch(__e5){}
try{__t.leading_px=__ti.useAutoLeading?'auto':__ti.leading.as('pt')*__ppi;}catch(__e6){__t.leading_px='auto';}
try{__t.tracking=__ti.tracking;}catch(__e7){}__o.text=__t;}}catch(__te2){}
if(__l.hasKey(__s('adjustment'))){var __a=__l.getList(__s('adjustment'));
if(__a.count>0&&__a.getType(0)==DescValueType.OBJECTTYPE)__o.adj={cls:__nm(__a.getObjectType(0)),settings:__dd(__a.getObjectValue(0))};}
if(__l.hasKey(__s('smartObject'))){var __so=__l.getObjectValue(__s('smartObject'));__o.filters=[];
if(__so.hasKey(__s('filterFX'))){var __fl=__so.getList(__s('filterFX'));
for(var __f=0;__f<__fl.count;__f++){var __fe=__fl.getObjectValue(__f);var __fid='';
try{__fid=typeIDToCharID(__fe.getInteger(__s('filterID')));}catch(__fx){}
__o.filters.push({entry:__dd(__fe),fid:__fid});}}}
return __o;`;

/** Read layer `name` (exactly, anywhere in the stack), or the selected layer without one. */
export function readLayerScript(name?: string): string {
  const find =
    name === undefined
      ? `var __id;try{var __tr=new ActionReference();__tr.putProperty(charIDToTypeID('Prpr'),stringIDToTypeID('layerID'));
__tr.putEnumerated(charIDToTypeID('Lyr '),charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));
__id=executeActionGet(__tr).getInteger(stringIDToTypeID('layerID'));}catch(__te){return {kind:'no_layer'};}`
      : `${findByNameScript(name)}
var __id=__ids[0];`;
  return `${DESC_LIB}
${find}
${READ_LAYER}`;
}

/** Photoshop's `layerKind` numbers. */
const LAYER_KIND: Record<number, string> = {
  1: 'pixel',
  2: 'adjustment',
  3: 'text',
  4: 'shape',
  5: 'smart_object',
  6: 'video',
  7: 'group',
  8: '3d',
  9: 'fill',
  10: 'fill',
  11: 'fill',
  12: 'background',
};

const BLEND_SPECIAL: Record<string, string> = {
  blendSubtraction: 'subtract',
  blendDivide: 'divide',
  passThrough: 'pass_through',
};

/** A blend mode as Photoshop names it (`colorBurn`, `blendDivide`) in the verbs' names. */
export function psBlendName(mode: string): string {
  const name = BLEND_SPECIAL[mode] ?? mode.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  return (BLEND_MODES as readonly string[]).includes(name) ? name : mode;
}

/** An opacity as the layer descriptor holds it (0-255 integer, or a percent) as 0-100. */
function percentOf(v: PsValue): number {
  if (v.t === 'i') return Math.round((v.v / 255) * 1000) / 10;
  if (v.t === 'd' || v.t === 'u') return Math.round(v.v * 10) / 10;
  return 100;
}

/**
 * Numbers to six significant digits, deep: Photoshop keeps many settings as single-precision
 * floats, so 0.4 reads back as 0.40000000596.
 */
function tidy<T>(v: T): T {
  if (typeof v === 'number') return (Number.isFinite(v) ? Number(v.toPrecision(6)) : v) as T;
  if (Array.isArray(v)) return v.map(tidy) as T;
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x)])) as T;
  }
  return v;
}

/** One Smart Filter, as manage_filters and add_effect name it. */
export function describeFilter(
  entry: PsDesc,
  fid: string,
  index: number,
  size: { width: number; height: number }
): Args {
  const codec = codecForEntry(entry, fid);
  const filter = entry.filter?.t === 'o' ? entry.filter : undefined;
  const settings = codec && filter ? codec.read(filter.v, size) : codec ? {} : undefined;
  const style = codec?.style ?? (settings?.style as string | undefined);
  if (settings && 'style' in settings) delete settings.style;
  const blend = entry.blendOptions?.t === 'o' ? entry.blendOptions.v : undefined;
  const mode = blend?.mode?.t === 'e' ? psBlendName(blend.mode.v) : 'normal';
  return {
    filter_id: index,
    name: entry.name?.t === 's' ? entry.name.v : undefined,
    ...(codec ? { type: codec.type } : {}),
    ...(style ? { style } : {}),
    enabled: entry.enabled?.t === 'b' ? entry.enabled.v : true,
    opacity: Math.round(filterOpacity(entry) * 10) / 10,
    blend_mode: mode,
    ...(settings
      ? { settings: tidy(settings) }
      : { note: "Not one add_effect makes: its settings aren't read here." }),
  };
}

/** The layer in the verbs' terms. */
export function describePsLayer(got: Extract<PsLayerRead, { kind: 'layer' }>): Args {
  const size = { width: got.width, height: got.height };
  const out: Args = {
    layer: got.name,
    kind: (got.lk !== null && LAYER_KIND[got.lk]) || 'pixel',
    visible: got.visible,
    opacity: percentOf(got.opacity),
    blend_mode: psBlendName(got.mode),
    ...(got.bounds ? { bounds: got.bounds } : {}),
  };
  if (got.adj && out.kind === 'adjustment') {
    const { cls, settings } = got.adj;
    const type = ADJUSTMENT_CLASS_TYPE[cls] ?? cls;
    const codec = PS_ADJUSTMENT_CODECS[cls];
    const read =
      cls === 'colorLookup' ? readColorLookup(settings) : codec ? codec.read(settings) : undefined;
    out.adjustment = {
      verb: type === 'grain' ? 'add_effect' : 'add_adjustment',
      type,
      ...(read
        ? { settings: tidy(read) }
        : { note: "Photoshop's settings for it aren't read here yet." }),
    };
  }
  // A fill or shape layer's fill: a color as text and shape take it, or what kind it is.
  if (got.adj && (out.kind === 'fill' || out.kind === 'shape')) {
    const { cls, settings } = got.adj;
    if (cls === 'solidColorLayer') out.fill = colorHexOf(settings, 'color') ?? 'solid';
    else if (cls === 'gradientLayer') out.fill = 'gradient';
    else if (cls === 'patternLayer') out.fill = 'pattern';
  }
  if (got.text) out.text = describeText(got.text);
  if (got.filters) {
    out.filters = got.filters.map((f, i) => describeFilter(f.entry, f.fid, i + 1, size));
  }
  return out;
}

const JUSTIFICATION: Record<string, string> = {
  'Justification.LEFT': 'left',
  'Justification.CENTER': 'center',
  'Justification.RIGHT': 'right',
};

/** A text layer's type, in the fields `text` takes; sizes rounded to a tenth of a pixel. */
function describeText(t: Record<string, unknown>): Args {
  const px = (v: unknown) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v);
  const out: Args = { ...t };
  if (t.size_px !== undefined) out.size_px = px(t.size_px);
  if (t.leading_px !== undefined) out.leading_px = px(t.leading_px);
  if (typeof t.color === 'string') out.color = t.color.toLowerCase();
  if (typeof t.align === 'string') out.align = JUSTIFICATION[t.align] ?? t.align;
  return out;
}

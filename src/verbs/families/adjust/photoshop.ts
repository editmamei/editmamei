/**
 * The verbs of adjust/spec.ts in Photoshop. Effects run through ps_filter, applied to the layer itself: as a
 * Smart Filter by default (the layer made a Smart Object first when it isn't one), or baked when
 * smart is false. Photoshop confines a filter to the live selection itself, as a baked edit or as
 * the Smart Filter's mask.
 */
import type { ToolResult } from '../../../core/tool-registry.js';
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import {
  requireGroup,
  AM,
  BLEND,
  INVERT_MASK,
  movedNote,
  script,
  targetEffectLayer,
  targetLayer,
  SELECTION_NOW,
  HAS_SELECTION,
} from '../../adapters/photoshop-lib.js';
import { hexToRgb, must, ok, pick, refuseFields, sc, withFields } from '../../adapters/util.js';
import { sameSettings } from '../../adapters/ps-descriptor.js';
import {
  editAdjustment,
  openRaw,
  rawDocumentOf,
  rawFilePath,
  readPsLayer,
  rememberedRaw,
  samePath,
} from '../core/photoshop.js';
import { developAndOpen, givenSettings } from '../../raw-develop.js';
import { RAW_DEVELOP_CALL_BUDGET_MS } from '../../../utils/operation-timeouts.js';
import { js } from '../text/photoshop.js';
import { describeFilter } from '../core/ps-layer.js';
import { runAside } from '../core/ps-history.js';
import { photoshopMatch } from './ps-match.js';
import { EFFECT_STYLES } from './spec.js';
import {
  filterCodec,
  filterOpacity,
  pickFilterScript,
  withOpacity,
  writeFilterScript,
  type FilterRead,
} from './ps-filters.js';

const E = 'photoshop' as const;

type Args = Record<string, unknown>;

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

const num = (v: unknown) => Number(v);
const int = (v: unknown) => Math.round(Number(v));
/** `{[to]: value}` when the call sets `from`, else nothing. */
const opt = (a: Args, from: string, to: string, f: (v: unknown) => unknown = (v) => v): Args =>
  a[from] !== undefined ? { [to]: f(a[from]) } : {};

function unsupported(message: string, fields: string[]): VerbError {
  return new VerbError(message, 'unsupported_field', { editor: E, fields });
}

/** Refuse fields Photoshop's `what` has no control for. */
function refuseUnavailable(a: Args, what: string, fields: string[]): void {
  const no = fields.filter((k) => a[k] !== undefined);
  if (no.length) {
    throw unsupported(
      `Photoshop's ${what} has no ${no.join(' or ')}: it isn't available through Editmamei yet.`,
      no
    );
  }
}

/** Refuse a field the effect's chosen style doesn't use, never drop it. */
function onlyWith(a: Args, field: string, styles: string[]): void {
  if (a[field] !== undefined && !styles.includes(String(a.style))) {
    throw new VerbError(
      `${field} is for style ${styles.join(' or ')}, not ${String(a.style)}.`,
      'bad_input',
      { fields: [field] }
    );
  }
}

function style(a: Args, fallback?: string): string {
  const s = a.style === undefined ? fallback : String(a.style);
  const allowed = EFFECT_STYLES[String(a.type)] ?? [];
  if (!s || !allowed.includes(s)) {
    throw new VerbError(
      `${String(a.type)} takes style ${allowed.join(', ')}; not ${String(a.style)}.`,
      'bad_input',
      { fields: ['style'] }
    );
  }
  return s;
}

function inRange(a: Args, field: string, lo: number, hi: number, what: string): void {
  const v = a[field];
  if (v !== undefined && !(Number(v) >= lo && Number(v) <= hi)) {
    throw new VerbError(`${field} for ${what} runs from ${lo} to ${hi}.`, 'bad_input', {
      fields: [field],
    });
  }
}

const REMOVE: Record<string, string> = {
  gaussian: 'gaussianBlur',
  lens: 'lensBlur',
  motion: 'motionBlur',
};

const WAVE_FIELDS = [
  'wave_generators',
  'wavelength_min',
  'wavelength_max',
  'amplitude_min',
  'amplitude_max',
];

/** Each minimum stays at or under its maximum, counting the defaults for the one left out. */
function checkWave(a: Args): void {
  for (const [lo, hi, dlo, dhi] of [
    ['wavelength_min', 'wavelength_max', 10, 120],
    ['amplitude_min', 'amplitude_max', 5, 35],
  ] as const) {
    if (a[lo] === undefined && a[hi] === undefined) continue;
    if (Number(a[lo] ?? dlo) > Number(a[hi] ?? dhi)) {
      throw new VerbError(`${lo} must not be above ${hi}.`, 'bad_input', { fields: [lo, hi] });
    }
  }
}

/** radial_blur's center_percent as ps_filter's 0-1 center_x and center_y. */
function percentCenter(a: Args): Args {
  if (a.center !== undefined) {
    throw new VerbError('Give center or center_percent, not both.', 'bad_input', {
      fields: ['center_percent'],
    });
  }
  const [x, y] = a.center_percent as number[];
  return { center_x: x / 100, center_y: y / 100 };
}

/** add_effect onto ps_filter's own type and fields, for the effects it runs. */
export function filterArgs(a: Args): Args {
  switch (a.type) {
    case 'gaussian_blur':
      return { type: 'gaussian_blur', radius: num(a.radius_px) };
    case 'motion_blur':
      inRange(a, 'angle_degrees', -360, 360, 'motion_blur');
      return { type: 'motion_blur', radius: num(a.length_px), angle: num(a.angle_degrees ?? 0) };
    case 'lens_blur':
      if (a.depth_source === 'layer_mask') {
        throw unsupported(
          "Lens blur with the layer mask as its depth map isn't available through Editmamei yet: use none or transparency.",
          ['depth_source']
        );
      }
      return {
        type: 'lens_blur',
        radius: num(a.radius_px),
        ...opt(a, 'iris_shape', 'iris_shape'),
        ...opt(a, 'iris_curvature', 'iris_blade_curvature'),
        ...opt(a, 'iris_rotation_degrees', 'iris_rotation'),
        ...pick(a, 'specular_brightness', 'specular_threshold', 'focal_distance', 'invert_depth'),
        ...opt(a, 'amount', 'noise_amount'),
        ...opt(a, 'distribution', 'noise_distribution'),
        ...opt(a, 'monochrome', 'noise_monochromatic'),
        ...opt(a, 'depth_source', 'depth_source'),
      };
    case 'radial_blur':
      inRange(a, 'amount', 1, 100, 'radial_blur');
      return {
        type: 'radial_blur',
        method: style(a, 'spin'),
        ...opt(a, 'amount', 'amount', int),
        ...opt(a, 'render_quality', 'quality'),
        ...(a.center_percent !== undefined ? percentCenter(a) : {}),
      };
    case 'surface_blur':
      return {
        type: 'blur',
        mode: 'surface_blur',
        ...opt(a, 'radius_px', 'radius', num),
        ...opt(a, 'threshold', 'threshold', int),
      };
    case 'box_blur':
      return { type: 'blur', mode: 'box_blur', radius: num(a.radius_px) };
    case 'average':
      return { type: 'blur', mode: 'average' };
    case 'sharpen':
      return {
        type: 'sharpen',
        amount: num(a.amount),
        radius: num(a.radius_px),
        ...opt(a, 'threshold', 'threshold', int),
      };
    case 'smart_sharpen': {
      if (a.angle_degrees !== undefined && a.remove_blur !== 'motion') {
        throw new VerbError('angle_degrees is for remove_blur motion.', 'bad_input', {
          fields: ['angle_degrees'],
        });
      }
      inRange(a, 'angle_degrees', -360, 360, 'smart_sharpen');
      inRange(a, 'shadow_radius_px', 1, 100, 'smart_sharpen');
      inRange(a, 'highlight_radius_px', 1, 100, 'smart_sharpen');
      return {
        type: 'smart_sharpen',
        ...opt(a, 'amount', 'amount', num),
        ...opt(a, 'radius_px', 'radius', num),
        ...opt(a, 'remove_blur', 'remove_mode', (v) => REMOVE[String(v)]),
        ...opt(a, 'angle_degrees', 'motion_angle', num),
        ...pick(a, 'shadow_fade', 'highlight_fade'),
        ...opt(a, 'shadow_width', 'shadow_tonal_width'),
        ...opt(a, 'highlight_width', 'highlight_tonal_width'),
        ...opt(a, 'shadow_radius_px', 'shadow_radius'),
        ...opt(a, 'highlight_radius_px', 'highlight_radius'),
      };
    }
    case 'high_pass':
      return { type: 'high_pass', radius: num(a.radius_px) };
    case 'add_noise':
      refuseUnavailable(a, 'add_noise', ['alpha_noise', 'seed']);
      return {
        type: 'noise',
        amount: num(a.amount),
        ...opt(a, 'distribution', 'distribution', (v) => String(v).toUpperCase()),
        ...opt(a, 'monochrome', 'monochromatic'),
      };
    case 'noise_reduction':
      return {
        type: 'reduce_noise',
        ...pick(
          a,
          'strength',
          'preserve_details',
          'color_noise',
          'sharpen_details',
          'remove_jpeg_artifact',
          'per_channel'
        ),
      };
    case 'median':
      return { type: 'denoise', mode: 'median', radius: num(a.radius_px) };
    case 'dust_and_scratches':
      return {
        type: 'denoise',
        mode: 'dust_and_scratches',
        radius: num(a.radius_px),
        ...opt(a, 'threshold', 'threshold', int),
      };
    case 'despeckle':
      return { type: 'denoise', mode: 'despeckle' };
    case 'pixelate': {
      const s = style(a);
      onlyWith(a, 'cell_size_px', ['color_halftone', 'mosaic', 'crystallize', 'pointillize']);
      onlyWith(a, 'screen_angles_degrees', ['color_halftone']);
      const angles = (a.screen_angles_degrees as number[] | undefined) ?? [];
      return {
        type: 'pixelate',
        mode: s,
        ...opt(a, 'cell_size_px', s === 'color_halftone' ? 'max_radius' : 'cell_size', int),
        ...Object.fromEntries(angles.map((v, i) => [`angle_${i + 1}`, int(v)])),
      };
    }
    case 'distort': {
      const s = style(a);
      onlyWith(a, 'angle_degrees', ['twirl']);
      onlyWith(a, 'amount', ['ripple', 'pinch', 'spherize', 'zigzag']);
      onlyWith(a, 'ripple_size', ['ripple']);
      onlyWith(a, 'undefined_areas', ['wave']);
      onlyWith(a, 'polar_conversion', ['polar']);
      onlyWith(a, 'ridges', ['zigzag']);
      onlyWith(a, 'horizontal_scale', ['wave']);
      onlyWith(a, 'vertical_scale', ['wave']);
      onlyWith(a, 'seed', ['wave']);
      inRange(a, 'horizontal_scale', 1, 100, 'wave');
      inRange(a, 'vertical_scale', 1, 100, 'wave');
      for (const f of WAVE_FIELDS) onlyWith(a, f, ['wave']);
      if (s === 'wave') checkWave(a);
      if (s !== 'ripple') inRange(a, 'amount', -100, 100, s);
      return {
        type: 'distort',
        mode: s,
        ...opt(a, 'angle_degrees', 'angle', int),
        ...opt(a, 'amount', 'amount', int),
        ...opt(a, 'ripple_size', 'size'),
        ...opt(a, 'undefined_areas', 'undefined_areas'),
        ...opt(a, 'polar_conversion', 'conversion'),
        ...opt(a, 'wave_generators', 'generators', int),
        ...opt(a, 'wavelength_min', 'wavelength_min', int),
        ...opt(a, 'wavelength_max', 'wavelength_max', int),
        ...opt(a, 'amplitude_min', 'amplitude_min', int),
        ...opt(a, 'amplitude_max', 'amplitude_max', int),
        ...opt(a, 'ridges', 'ridges', int),
        ...opt(a, 'horizontal_scale', 'scale_horizontal', int),
        ...opt(a, 'vertical_scale', 'scale_vertical', int),
        ...opt(a, 'seed', 'random_seed', int),
      };
    }
    case 'stylize': {
      const s = style(a);
      onlyWith(a, 'angle_degrees', ['emboss']);
      onlyWith(a, 'amount', ['emboss']);
      onlyWith(a, 'wind_method', ['wind']);
      onlyWith(a, 'wind_direction', ['wind']);
      onlyWith(a, 'contour_edge', ['trace_contour']);
      onlyWith(a, 'tile_offset_percent', ['tiles']);
      onlyWith(a, 'tile_count', ['tiles']);
      onlyWith(a, 'contour_level', ['trace_contour']);
      onlyWith(a, 'relief_height_px', ['emboss']);
      inRange(a, 'angle_degrees', -360, 360, 'emboss');
      return {
        type: 'stylize',
        mode: s,
        ...opt(a, 'angle_degrees', 'angle', int),
        ...opt(a, 'amount', 'amount', int),
        ...pick(a, 'wind_method', 'wind_direction'),
        ...opt(a, 'contour_edge', 'edge'),
        ...opt(a, 'tile_offset_percent', 'offset', int),
        ...opt(a, 'tile_count', 'number', int),
        ...opt(a, 'contour_level', 'level', int),
        ...opt(a, 'relief_height_px', 'height', int),
      };
    }
    case 'render': {
      const s = style(a);
      for (const f of ['variance', 'fiber_strength', 'seed']) onlyWith(a, f, ['fibers']);
      return {
        type: 'render',
        mode: s,
        ...pick(a, 'variance', 'fiber_strength', 'seed'),
      };
    }
    case 'maximum':
    case 'minimum':
      return {
        type: 'other',
        mode: a.type,
        radius: num(a.radius_px),
        ...opt(a, 'preserve_shape', 'preserve'),
      };
    case 'offset': {
      const [x, y] = a.shift_px as number[];
      return { type: 'other', mode: 'offset', horizontal: int(x), vertical: int(y) };
    }
    case 'displace':
      return {
        type: 'displace',
        map_path: a.file_path,
        ...opt(a, 'horizontal_scale', 'horizontal_scale', int),
        ...opt(a, 'vertical_scale', 'vertical_scale', int),
        ...opt(a, 'map_fit', 'displacement_map'),
        ...opt(a, 'undefined_areas', 'undefined_areas'),
      };
    case 'oil_paint':
      return {
        type: 'oil_paint',
        ...pick(a, 'stylization', 'cleanliness', 'brush_scale', 'bristle_detail', 'shine'),
        ...opt(a, 'light_direction_degrees', 'light_direction', int),
        ...opt(a, 'lighting', 'lighting_on'),
      };
  }
  throw new VerbError(`Photoshop can't add ${String(a.type)} here.`, 'unsupported_op', {
    editor: E,
  });
}

/** The effects ps_filter runs; the rest have a binding of their own below. */
export const PS_FILTER_EFFECTS = [
  'gaussian_blur',
  'motion_blur',
  'lens_blur',
  'radial_blur',
  'surface_blur',
  'box_blur',
  'average',
  'sharpen',
  'smart_sharpen',
  'high_pass',
  'add_noise',
  'noise_reduction',
  'median',
  'dust_and_scratches',
  'despeckle',
  'pixelate',
  'distort',
  'stylize',
  'render',
  'maximum',
  'minimum',
  'offset',
  'displace',
  'oil_paint',
] as const;

const IS_SMART_OBJECT = `return {smart:__kindOf(app.activeDocument.activeLayer)===LayerKind.SMARTOBJECT};`;

/** The selected layer's live effects, whether they have a mask, and whether something is selected. */
const EFFECTS_THERE = `${AM}
var n=0,m=true;try{var r=new ActionReference();r.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));var l=executeActionGet(r);
if(l.hasKey(t('hasFilterMask')))m=l.getBoolean(t('hasFilterMask'));
var o=l.getObjectValue(t('smartObject'));if(o.hasKey(t('filterFX')))n=o.getList(t('filterFX')).count;}catch(e){}
return {name:app.activeDocument.activeLayer.name,effects:n,mask:m,selected:${HAS_SELECTION}};`;

/**
 * Whether the live effects' mask on the selected layer leaves part of it out: taken as a selection
 * and inverted, a mask that covers everything leaves nothing. Photoshop reports the mask even when
 * it is all white, and gives no histogram of it. `unread`: it could not be taken.
 */
export const EFFECTS_MASKED = `${AM}
var d=app.activeDocument,at=d.activeHistoryState,part=false,unread=false;
try{var a=new ActionDescriptor(),x=new ActionReference(),y=new ActionReference();
x.putProperty(t('channel'),t('selection'));a.putReference(t('null'),x);
y.putEnumerated(t('channel'),t('channel'),t('filterMask'));a.putReference(t('to'),y);
executeAction(t('set'),a,DialogModes.NO);
part=!${HAS_SELECTION};
if(!part){executeAction(t('inverse'),undefined,DialogModes.NO);part=${HAS_SELECTION};}
}catch(e){unread=true;}finally{d.activeHistoryState=at;}
return {part:part,unread:unread};`;

/**
 * Refuses a live effect that would not land where the call says: a layer's Smart Filters share one
 * mask, made for the first of them. `what` names the effect, `instead` another way than baking.
 */
async function assertOwnMask(
  ctx: BindContext,
  what: string,
  { instead = '', unmasked = '' }: { instead?: string; unmasked?: string } = {}
): Promise<void> {
  const on = (await script(ctx, EFFECTS_THERE)) as
    { name?: unknown; effects?: unknown; mask?: unknown; selected?: unknown } | undefined;
  if (!on?.effects) return;
  const masked = on.selected !== true;
  if (masked) {
    // Every effect there covers the whole layer when no mask was ever made, or it was deleted.
    if (on.mask === false) return;
    const r = (await runAside(ctx, EFFECTS_MASKED)) as
      { part?: unknown; unread?: unknown } | undefined;
    if (r?.unread === true) {
      throw new VerbError(
        `"${String(on.name)}" has live effects with a mask that could not be read, so ${what} might not land on the whole layer. Bake them first (bake op=in_place)${instead}. Nothing was changed.`,
        'edit_failed'
      );
    }
    if (r?.part !== true) return;
  }
  const have = masked ? 'live effects kept to an earlier selection' : 'live effects';
  const so = masked ? 'would be kept to that one too' : "can't be kept to the selection there";
  throw new VerbError(
    `"${String(on.name)}" has ${have}, and Photoshop gives all of a layer's live effects one mask, so ${what} ${so}. Bake them first (bake op=in_place)${instead}${masked ? '' : unmasked}. Nothing was changed.`,
    'bad_input'
  );
}

/** The way out for an effect meant for the whole layer, with a selection left from before. */
const WHOLE_LAYER = { unmasked: ', or clear the selection first (select op=none)' };

const DOC_SIZE = `return {width:app.activeDocument.width.as('px'),height:app.activeDocument.height.as('px')};`;

/** The selected layer's id, to select it again after a read that had to target another. */
const ACTIVE_LAYER_ID = `${AM}
var r=new ActionReference();r.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));
return {id:executeActionGet(r).getInteger(t('layerID'))};`;

export function selectLayerByIdScript(id: number): string {
  return `${AM}
var r=new ActionReference();r.putIdentifier(c('Lyr '),${Math.trunc(id)});
var d=new ActionDescriptor();d.putReference(c('null'),r);d.putBoolean(c('MkVs'),false);
executeAction(c('slct'),d,DialogModes.NO);return {selected:true};`;
}

/** Run a read on `layer`, then select the layer that was selected before: reads change nothing. */
async function keepActiveLayer<T>(ctx: BindContext, a: Args, run: () => Promise<T>): Promise<T> {
  if (typeof a.layer !== 'string' || !a.layer) return run();
  const before = (await script(ctx, ACTIVE_LAYER_ID)) as { id?: unknown } | undefined;
  await targetLayer(ctx, a);
  try {
    return await run();
  } finally {
    if (typeof before?.id === 'number') await script(ctx, selectLayerByIdScript(before.id));
  }
}

/** Make the selected layer a Smart Object when it isn't one. True when it converted it. */
async function ensureSmartObject(ctx: BindContext): Promise<boolean> {
  const r = (await script(ctx, IS_SMART_OBJECT)) as { smart?: boolean } | undefined;
  if (r?.smart === true) return false;
  await must(ctx, 'ps_convert_to_smart_object', { mode: 'convert' });
  return true;
}

/** The newest Smart Filter on the selected layer is the top of ps_filter's list. */
async function newestFilterIndex(ctx: BindContext): Promise<number> {
  const list = sc(await must(ctx, 'ps_filter', { op: 'list' }));
  const count =
    typeof list.count === 'number'
      ? list.count
      : Array.isArray(list.filters)
        ? list.filters.length
        : 0;
  if (!count) {
    throw new VerbError(
      'The effect was added, but its Smart Filter could not be found to set its opacity.',
      'edit_failed'
    );
  }
  return count;
}

async function setNewestOpacity(ctx: BindContext, opacity: unknown): Promise<void> {
  const index = await newestFilterIndex(ctx);
  await must(ctx, 'ps_filter', { op: 'set_blend', index, opacity });
}

const layerOf = (r: { structuredContent?: unknown }): string | undefined => {
  const s = (r.structuredContent ?? {}) as Args;
  for (const k of [
    'target_layer_name',
    'baked_layer_name',
    'result_layer_name',
    'layer_name',
    'layerName',
    'layer',
    'name',
  ]) {
    if (typeof s[k] === 'string') return s[k] as string;
  }
  return undefined;
};

// ── add_effect edit ─────────────────────────────────────────────────────────

/** The fields every re-tune may carry besides the filter's own. */
const EDIT_FIELDS = ['type', 'edit', 'layer', 'opacity', 'smart', 'style', 'document'];

const describe = (type: string, style?: string) => (style ? `${type} ${style}` : type);

/**
 * Re-tune Smart Filter `edit` (1 = the first applied, as manage_filters list numbers them) on
 * `layer` in place: read its whole settings, change the fields the call gave, write them back
 * whole. One script finds the layer and reads the filter; a second, only when something changed,
 * writes and reads back.
 */
async function editEffect(a: Args, ctx: BindContext) {
  if (a.type === 'lens_blur') throw bakedOnly('lens_blur');
  const index = Number(a.edit);
  if (!Number.isInteger(index) || index < 1) {
    throw new VerbError(
      "In Photoshop, edit is the effect's filter_id on its layer, as manage_filters list gives it (grain: its layer name).",
      'bad_input'
    );
  }
  if (a.smart === false) {
    throw new VerbError('edit re-tunes an editable effect; leave out smart.', 'bad_input', {
      fields: ['smart'],
    });
  }
  const named = typeof a.layer === 'string' ? a.layer : undefined;
  const got = (await script(ctx, pickFilterScript(named, index))) as FilterRead;
  if (got.kind === 'none') {
    throw new VerbError(
      `No layer is named "${named}". inspect what=layers lists them.`,
      'bad_input'
    );
  }
  if (got.kind === 'ambiguous') {
    throw new VerbError(
      `${got.count} layers are named "${named}", so the name can't say which to re-tune. ` +
        'Rename one with layer op=set, then call again.',
      'bad_input'
    );
  }
  if (got.kind === 'not_smart') {
    throw new VerbError(
      `"${got.layer}" is not a Smart Object, so it has no editable effects to re-tune.`,
      'bad_input'
    );
  }
  if (got.kind === 'no_filter') {
    throw new VerbError(
      got.count
        ? `"${got.layer}" has ${got.count} Smart Filter${got.count > 1 ? 's' : ''}: filter_id runs from 1 to ${got.count}. manage_filters list shows them.`
        : `"${got.layer}" has no Smart Filters to re-tune.`,
      'bad_input'
    );
  }
  const codec = filterCodec(got);
  const label = String((got.entry.name?.t === 's' && got.entry.name.v) || 'this filter');
  if (!codec) {
    throw new VerbError(
      `Filter ${index} on "${got.layer}" (${label}) wasn't made by add_effect, and Photoshop can't re-tune it here.`,
      'unsupported_op',
      { editor: E }
    );
  }
  if (codec.type !== a.type) {
    throw new VerbError(
      `Filter ${index} on "${got.layer}" is ${describe(codec.type, codec.style)}: re-tune it with type ${codec.type}${codec.style ? ` and style ${codec.style}` : ''}.`,
      'bad_input'
    );
  }
  if (codec.style && a.style !== undefined && a.style !== codec.style) {
    throw new VerbError(
      `A ${codec.type} filter's style can't change in place: this one is ${codec.style}. Add a new effect, then manage_filters op=remove this one.`,
      'bad_input',
      { fields: ['style'] }
    );
  }
  const extra = Object.keys(a).filter(
    (k) => a[k] !== undefined && !EDIT_FIELDS.includes(k) && !codec.fields.includes(k)
  );
  if (extra.length) {
    throw unsupported(
      `Photoshop's ${describe(codec.type, codec.style)} filter has no ${extra.join(' or ')} to re-tune.`,
      extra
    );
  }
  const size = { width: got.width, height: got.height };
  const filter = got.entry.filter?.t === 'o' ? got.entry.filter : undefined;
  const before = filter ? codec.read(filter.v, size) : {};
  const change = Object.fromEntries(
    codec.fields.filter((f) => a[f] !== undefined).map((f) => [f, a[f]])
  );
  // The add path's checks, on the settings as they will be.
  if (codec.type === 'vignette') inRange(a, 'amount', 0, 100, 'vignette');
  else
    filterArgs({
      ...before,
      ...change,
      type: codec.type,
      style: codec.style ?? before.style ?? a.style,
    });
  const next = filter ? codec.apply(filter.v, change, size) : undefined;
  const settings =
    filter && next && !sameSettings(next, filter.v) ? { cls: filter.c, v: next } : undefined;
  const opacity = filterOpacity(got.entry);
  const blend =
    a.opacity !== undefined && Math.abs(Number(a.opacity) - opacity) > 0.01
      ? withOpacity(got.entry, Number(a.opacity))
      : undefined;
  let now = got;
  if (settings || blend) {
    const after = (await script(ctx, writeFilterScript(index, settings, blend))) as FilterRead;
    if (after.kind !== 'filter') {
      throw new VerbError(
        `Filter ${index} on "${got.layer}" could not be read back after the change.`,
        'edit_failed'
      );
    }
    now = after;
  }
  const nowFilter = now.entry.filter?.t === 'o' ? now.entry.filter : undefined;
  return ok(
    `Re-tuned the ${describe(codec.type, codec.style)} effect (filter ${index}) on "${now.layer}".`,
    {
      type: codec.type,
      ...(codec.style ? { style: codec.style } : {}),
      layer: now.layer,
      filter_id: index,
      edited: true,
      settings: nowFilter ? codec.read(nowFilter.v, size) : {},
      opacity: filterOpacity(now.entry),
    }
  );
}

/** Photoshop's grain is an adjustment layer: re-tuned by its name, as add_adjustment does. */
async function editGrain(a: Args, ctx: BindContext) {
  if (a.smart === false) {
    throw new VerbError('edit re-tunes an editable effect; leave out smart.', 'bad_input', {
      fields: ['smart'],
    });
  }
  inRange(a, 'amount', 0, 100, 'grain');
  const r = await editAdjustment('grain', { ...a, opacity: undefined, smart: undefined }, ctx);
  if (a.opacity === undefined) return r;
  // The grain layer is still the selected one.
  await must(ctx, 'ps_set_layer', { property: 'opacity', opacity: a.opacity });
  return withFields(r, { opacity: a.opacity });
}

/** A re-tune of an effect Photoshop bakes into the pixels. */
const bakedOnly = (type: string) =>
  new VerbError(
    `Photoshop bakes ${type} into the pixels, so there is nothing to re-tune: history op=undo takes it back, then add it again.`,
    'unsupported_op',
    { editor: E }
  );

/** on_copy filters a duplicate of the layer, so what comes out is baked and has no filter to edit. */
function checkOnCopy(a: Args): void {
  if (a.on_copy !== true) return;
  for (const f of ['smart', 'opacity', 'edit']) {
    if (a[f] === true || (f !== 'smart' && a[f] !== undefined)) {
      throw new VerbError(`on_copy applies to a baked duplicate: leave out ${f}.`, 'bad_input', {
        fields: [f],
      });
    }
  }
}

/** Photoshop names its Smart Filters, and the layers an effect adds, itself. */
function refuseName(a: Args): void {
  if (a.name !== undefined) {
    throw unsupported('Photoshop names an effect itself: leave out name.', ['name']);
  }
}

const filterEffect = bind(
  'ps_filter',
  async (a, ctx) => {
    refuseName(a);
    checkOnCopy(a);
    if (a.edit !== undefined) return editEffect(a, ctx);
    // Every field is mapped (and refused if wrong) before anything changes.
    const args = filterArgs(a);
    // Photoshop's Lens Blur won't run as a Smart Filter: it is always baked.
    if (a.type === 'lens_blur' && a.smart === true) {
      throw unsupported(
        "Photoshop's Lens Blur can't be a Smart Filter: it bakes into the pixels. Leave smart out, or blur a copy of the layer.",
        ['smart']
      );
    }
    const copy = a.on_copy === true;
    const smart = !copy && a.type !== 'lens_blur' && a.smart !== false;
    if (!smart && a.opacity !== undefined) {
      throw unsupported(
        'opacity needs smart true in Photoshop: a baked effect has no opacity of its own.',
        ['opacity']
      );
    }
    // A targeted layer mask would take the filter instead of the pixels, and report success.
    const moved = await targetEffectLayer(ctx, a);
    if (a.type === 'radial_blur' && a.center !== undefined) {
      const size = (await script(ctx, DOC_SIZE)) as { width?: number; height?: number };
      if (!size?.width || !size.height) {
        throw new VerbError("Couldn't read the document size for center.", 'edit_failed');
      }
      const [x, y] = a.center as number[];
      args.center_x = Math.min(1, Math.max(0, x / size.width));
      args.center_y = Math.min(1, Math.max(0, y / size.height));
    }
    const converted = smart ? await ensureSmartObject(ctx) : false;
    if (smart && !converted)
      await assertOwnMask(ctx, String(a.type), { instead: ', or pass on_copy=true' });
    const r = await ctx.invoke('ps_filter', {
      op: 'apply',
      ...args,
      apply_to_active_layer: !copy,
      as_smart_filter: smart,
    });
    if (r.isError) return r;
    if (smart && a.opacity !== undefined) await setNewestOpacity(ctx, a.opacity);
    return withFields(r, {
      layer: layerOf(r),
      smart,
      ...movedNote(moved, layerOf(r), copy),
      ...(converted ? { converted_to_smart_object: true } : {}),
    });
  },
  { needs: ['ps_convert_to_smart_object'] }
);

function refuseOnCopy(a: Args, why: string): void {
  if (a.on_copy === true) {
    throw unsupported(`on_copy has no copy to make here: ${why}.`, ['on_copy']);
  }
}

const grain = bind(
  'ps_add_adjustment_layer',
  async (a, ctx) => {
    refuseName(a);
    refuseOnCopy(a, 'grain is an adjustment layer');
    if (a.edit !== undefined) return editGrain(a, ctx);
    if (a.smart === false) {
      throw unsupported(
        "Photoshop's grain is an adjustment layer, always editable: leave smart out.",
        ['smart']
      );
    }
    inRange(a, 'amount', 0, 100, 'grain');
    await targetLayer(ctx, a);
    const r = await ctx.invoke('ps_add_adjustment_layer', {
      type: 'grain',
      ...opt(a, 'amount', 'grain_amount'),
      ...opt(a, 'grain_size', 'grain_size'),
      ...opt(a, 'roughness', 'grain_roughness'),
    });
    if (r.isError) return r;
    if (a.opacity !== undefined) {
      await must(ctx, 'ps_set_layer', { property: 'opacity', opacity: a.opacity });
    }
    return withFields(r, { layer: layerOf(r), smart: true });
  },
  { needs: ['ps_set_layer'] }
);

const vignette = bind(
  'ps_apply_camera_raw',
  async (a, ctx) => {
    refuseName(a);
    refuseUnavailable(a, 'vignette', ['center_percent']);
    refuseOnCopy(a, 'the vignette is a Camera Raw Smart Filter');
    if (a.edit !== undefined) return editEffect(a, ctx);
    if (a.smart === false) {
      throw unsupported(
        "Photoshop's vignette is a Camera Raw Smart Filter, always editable: leave smart out.",
        ['smart']
      );
    }
    inRange(a, 'amount', 0, 100, 'vignette');
    const moved = await targetEffectLayer(ctx, a);
    await assertOwnMask(ctx, 'the vignette', WHOLE_LAYER);
    const r = await ctx.invoke('ps_apply_camera_raw', {
      mode: 'apply',
      post_crop_vignette: { amount: -num(a.amount ?? 25), ...pick(a, 'feather', 'midpoint') },
    });
    if (r.isError) return r;
    if (a.opacity !== undefined) await setNewestOpacity(ctx, a.opacity);
    return withFields(r, {
      layer: layerOf(r),
      smart: true,
      ...movedNote(moved, layerOf(r)),
      ...(sc(r).target_was_converted_to_smart_object === true
        ? { converted_to_smart_object: true }
        : {}),
    });
  },
  { needs: ['ps_filter'] }
);

/** shadows_highlights and equalize: Photoshop bakes them; it has no editable form here. */
const baked = bind('ps_apply_adjustment', async (a, ctx) => {
  refuseName(a);
  checkOnCopy(a);
  const noPs = ['highlight_color_correction', 'white_point_shift'].filter(
    (k) => a[k] !== undefined
  );
  if (noPs.length) {
    throw unsupported(
      `Photoshop's Shadows/Highlights has no ${noPs.join(' or ')}: it isn't available through Editmamei yet.`,
      noPs
    );
  }
  if (a.edit !== undefined) throw bakedOnly(String(a.type));
  if (a.smart === true) {
    throw unsupported(
      `Photoshop bakes ${String(a.type)} into the pixels: leave smart out, or use add_adjustment for an editable tone change.`,
      ['smart']
    );
  }
  if (a.opacity !== undefined) {
    throw unsupported(`A baked ${String(a.type)} has no opacity of its own.`, ['opacity']);
  }
  const moved = await targetEffectLayer(ctx, a);
  const r = await ctx.invoke('ps_apply_adjustment', {
    type: a.type,
    apply_to_active_layer: a.on_copy !== true,
    ...opt(a, 'shadows', 'shadow_amount'),
    ...opt(a, 'highlights', 'highlight_amount'),
    ...opt(a, 'radius_px', 'shadow_radius'),
    ...opt(a, 'radius_px', 'highlight_radius'),
    ...opt(a, 'shadow_radius_px', 'shadow_radius'),
    ...opt(a, 'highlight_radius_px', 'highlight_radius'),
    ...pick(a, 'shadow_width', 'highlight_width', 'color_correction', 'midtone_contrast'),
    ...opt(a, 'black_clip_percent', 'black_clip'),
    ...opt(a, 'white_clip_percent', 'white_clip'),
  });
  if (r.isError) return r;
  return withFields(r, {
    layer: layerOf(r),
    smart: false,
    ...movedNote(moved, layerOf(r), a.on_copy === true),
  });
});

/** color_lookup: the LUT loaded as an adjustment layer by its name or path, then merged down. */
const bakedLut = bind(
  'ps_add_adjustment_layer',
  async (a, ctx) => {
    refuseName(a);
    if (a.edit !== undefined) throw bakedOnly('color_lookup');
    if (a.smart === true) {
      throw unsupported(
        'Photoshop bakes color_lookup into the pixels: leave smart out, or use add_adjustment color_lookup for an editable one.',
        ['smart']
      );
    }
    if (a.opacity !== undefined) {
      throw unsupported('A baked color_lookup has no opacity of its own.', ['opacity']);
    }
    const moved = await targetEffectLayer(ctx, a);
    // Photoshop cannot merge an adjustment layer into a Smart Object: refuse before adding one
    // that would be left on top.
    const target = (await script(ctx, IS_SMART_OBJECT)) as { smart?: boolean } | undefined;
    if (target?.smart === true) {
      throw unsupported(
        'Photoshop cannot bake color_lookup into a Smart Object: rasterize the layer first (layer op=rasterize), or use add_adjustment color_lookup for an editable one.',
        ['layer']
      );
    }
    if (a.on_copy === true) await must(ctx, 'ps_duplicate_layer', {});
    await must(ctx, 'ps_add_adjustment_layer', { type: 'color_lookup', cl_lut_name: a.lut });
    const r = await ctx.invoke('ps_merge', { mode: 'down' });
    if (r.isError) return r;
    return withFields(r, {
      layer: layerOf(r),
      smart: false,
      ...movedNote(moved, layerOf(r), a.on_copy === true),
    });
  },
  { needs: ['ps_merge'], alsoTools: ['ps_duplicate_layer'] }
);

// ── manage_filters ──────────────────────────────────────────────────────────

/** A shared blend mode in Photoshop's name; GIMP's own modes and pass_through are refused. */
function blend(mode: unknown): string {
  const m = BLEND[String(mode)];
  if (!m) {
    throw unsupported(`Photoshop has no ${String(mode)} blend mode here.`, ['blend_mode']);
  }
  return m;
}

const manageOps: Record<string, Binding> = {
  // One read, by id, that selects nothing: each filter's type, style and settings in add_effect's
  // terms, and filter_id its place in the stack, which every other op and add_effect edit take.
  list: bind('ps_filter', async (a, ctx) => {
    const got = await readPsLayer(ctx, a.layer);
    const size = { width: got.width, height: got.height };
    const all = (got.filters ?? []).map((f, i) => describeFilter(f.entry, f.fid, i + 1, size));
    const filters =
      a.filter_id === undefined ? all : all.filter((f) => f.filter_id === a.filter_id);
    if (a.filter_id !== undefined && got.filters !== undefined && !filters.length) {
      throw new VerbError(
        `"${got.name}" has ${all.length} Smart Filter${all.length === 1 ? '' : 's'}: filter_id runs from 1 to ${all.length}.`,
        'bad_input',
        { fields: ['filter_id'] }
      );
    }
    return ok(
      got.filters === undefined
        ? `"${got.name}" is not a Smart Object, so it has no Smart Filters.`
        : `${filters.length} Smart Filter${filters.length === 1 ? '' : 's'} on "${got.name}".`,
      { layer: got.name, smart_object: got.filters !== undefined, count: filters.length, filters }
    );
  }),
  show: bind('ps_filter', async (a, ctx) => {
    await targetLayer(ctx, a);
    return ctx.invoke('ps_filter', { op: 'set_visibility', index: a.filter_id, enabled: true });
  }),
  hide: bind('ps_filter', async (a, ctx) => {
    await targetLayer(ctx, a);
    return ctx.invoke('ps_filter', { op: 'set_visibility', index: a.filter_id, enabled: false });
  }),
  remove: bind('ps_filter', async (a, ctx) => {
    if ((a.filter_id === undefined) === (a.filter_ids === undefined)) {
      throw new VerbError('Give filter_id or filter_ids, one of them.', 'bad_input', {
        fields: ['filter_id', 'filter_ids'],
      });
    }
    await targetLayer(ctx, a);
    if (a.filter_ids === undefined) {
      return ctx.invoke('ps_filter', { op: 'remove', index: a.filter_id });
    }
    // From the top down, so the ones still to go keep their places.
    const ids = [...new Set(a.filter_ids as number[])].sort((x, y) => y - x);
    let last;
    for (const index of ids) last = await must(ctx, 'ps_filter', { op: 'remove', index });
    return withFields(last!, { removed: ids.length });
  }),
  set_blend: bind('ps_filter', async (a, ctx) => {
    if (a.opacity === undefined && a.blend_mode === undefined) {
      throw new VerbError('set_blend needs opacity, blend_mode or both.', 'bad_input');
    }
    const mode = a.blend_mode !== undefined ? { blend_mode: blend(a.blend_mode) } : {};
    await targetLayer(ctx, a);
    return ctx.invoke('ps_filter', {
      op: 'set_blend',
      index: a.filter_id,
      ...pick(a, 'opacity'),
      ...mode,
    });
  }),
};

// ── fill ────────────────────────────────────────────────────────────────────

/** Name, blend and opacity on the fill layer just made (Photoshop selects the new layer). */
async function setNewLayer(ctx: BindContext, a: Args): Promise<void> {
  if (a.opacity !== undefined) {
    await must(ctx, 'ps_set_layer', { property: 'opacity', opacity: a.opacity });
  }
  if (a.blend_mode !== undefined) {
    await must(ctx, 'ps_set_layer', { property: 'blend_mode', blend_mode: blend(a.blend_mode) });
  }
  if (a.name !== undefined) await must(ctx, 'ps_set_layer', { property: 'name', name: a.name });
}

export type Stop = { color: string; at: number; opacity?: number };

/** Stops in the order they run, refused unless rising. */
export function checkStops(value: unknown): Stop[] {
  const stops = value as Stop[];
  for (let i = 1; i < stops.length; i++) {
    if (stops[i].at < stops[i - 1].at) {
      throw new VerbError('stops must rise: each at no lower than the one before.', 'bad_input', {
        fields: ['stops'],
      });
    }
  }
  for (const s of stops) hexToRgb(s.color);
  return stops;
}

function gradientArgs(a: Args): Args {
  const absolute = ['start', 'end', 'center', 'radius_px'].filter((k) => a[k] !== undefined);
  if (absolute.length) {
    throw new VerbError(
      `Placing a gradient by ${absolute.join(', ')} isn’t available through Editmamei yet in Photoshop: use angle_degrees, scale_percent and offset_percent, or GIMP.`,
      'unsupported_field',
      { editor: 'photoshop', fields: absolute }
    );
  }
  const stops = checkStops(a.stops);
  const own = a.opacity_stops as { at: number; opacity: number }[] | undefined;
  if (own !== undefined) {
    if (stops.some((s) => s.opacity !== undefined)) {
      throw new VerbError('Give opacity on the stops or opacity_stops, not both.', 'bad_input', {
        fields: ['opacity_stops'],
      });
    }
    for (let i = 1; i < own.length; i++) {
      if (own[i].at < own[i - 1].at) {
        throw new VerbError(
          'opacity_stops must rise: each at no lower than the one before.',
          'bad_input',
          {
            fields: ['opacity_stops'],
          }
        );
      }
    }
  }
  return {
    fill_type: 'gradient',
    gradient_type: String(a.style ?? 'linear'),
    angle: num(a.angle_degrees ?? 90),
    ...opt(a, 'scale_percent', 'scale', num),
    ...pick(a, 'reverse', 'dither'),
    ...(a.offset_percent !== undefined
      ? {
          offset_x: (a.offset_percent as number[])[0],
          offset_y: (a.offset_percent as number[])[1],
        }
      : {}),
    ...(own ? { opacity_stops: own.map((s) => ({ opacity: s.opacity, location: s.at })) } : {}),
    stops: stops.map((s) => {
      const [red, green, blue] = hexToRgb(s.color);
      return { red, green, blue, location: s.at };
    }),
    ...(stops.some((s) => s.opacity !== undefined)
      ? {
          opacity_stops: stops.map((s) => ({ opacity: s.opacity ?? 100, location: s.at })),
        }
      : {}),
  };
}

const ACTIVE_LAYER_NAME = `return {name:app.activeDocument.activeLayer.name};`;

const fillLayer =
  (build: (a: Args) => Args): Binding['run'] =>
  async (a, ctx) => {
    const args = build(a);
    if (a.blend_mode !== undefined) blend(a.blend_mode);
    if (a.invert_mask === true && a.mask_from_selection === false) {
      throw new VerbError(
        'invert_mask works on the selection mask: leave out mask_from_selection false.',
        'bad_input'
      );
    }
    await targetLayer(ctx, a);
    if (a.group !== undefined) await requireGroup(ctx, a.group);
    let selected = false;
    if (a.invert_mask === true) {
      selected = Boolean(
        ((await script(ctx, SELECTION_NOW)) as { selected?: boolean } | undefined)?.selected
      );
      if (!selected) {
        throw new VerbError('invert_mask needs a selection.', 'bad_input', {
          fields: ['invert_mask'],
        });
      }
    }
    if (a.mask_from_selection === false) await must(ctx, 'ps_select', { mode: 'none' });
    const r = await ctx.invoke('ps_add_fill_layer', args);
    if (r.isError) return r;
    if (selected) await script(ctx, INVERT_MASK);
    await setNewLayer(ctx, a);
    // The new layer is the selected one: its name, then into the group at the group's top.
    if (a.group !== undefined) {
      const now = (await script(ctx, ACTIVE_LAYER_NAME)) as { name?: string } | undefined;
      if (!now?.name) throw new VerbError("Couldn't read the new layer's name.", 'edit_failed');
      await must(ctx, 'ps_group', { op: 'add_layer', layer_name: now.name, group_name: a.group });
    }
    return withFields(r, { layer: typeof a.name === 'string' ? a.name : layerOf(r) });
  };

/**
 * On a solid color fill or shape layer, set the layer's own color in place and return
 * {recolored:true}; on a gradient or pattern fill, {fill:<kind>}; on any other layer, {}.
 */
export function recolorFillScript(red: number, green: number, blue: number): string {
  return `${AM}
var r=new ActionReference();r.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));
var l=executeActionGet(r);if(!l.hasKey(t('adjustment')))return {};
var adj=l.getList(t('adjustment'));if(adj.count<1)return {};
var k=typeIDToStringID(adj.getObjectType(0));
if(k==='gradientLayer'||k==='patternLayer')return {fill:k};if(k!=='solidColorLayer')return {};
var d=new ActionDescriptor();var r2=new ActionReference();
r2.putEnumerated(t('contentLayer'),c('Ordn'),c('Trgt'));d.putReference(c('null'),r2);
var rgb=new ActionDescriptor();rgb.putDouble(c('Rd  '),${red});rgb.putDouble(c('Grn '),${green});rgb.putDouble(c('Bl  '),${blue});
var s=new ActionDescriptor();s.putObject(c('Clr '),c('RGBC'),rgb);
d.putObject(c('T   '),t('solidColorLayer'),s);
executeAction(c('setd'),d,DialogModes.NO);
return {recolored:true,layer:app.activeDocument.activeLayer.name};`;
}

const fillOps: Record<string, Binding> = {
  color: bind('ps_fill_layer', async (a, ctx) => {
    const [red, green, blue] = hexToRgb(a.color);
    await targetLayer(ctx, a);
    const own = (await script(ctx, recolorFillScript(red, green, blue))) as
      { recolored?: boolean; fill?: string; layer?: string } | undefined;
    if (own?.recolored) {
      return ok(`Set ${own.layer ?? 'the layer'}’s color to ${String(a.color)}, in place.`, {
        layer: own.layer,
        color: a.color,
        recolored: true,
      });
    }
    if (own?.fill) {
      throw new VerbError(
        `That layer is a ${own.fill === 'gradientLayer' ? 'gradient' : 'pattern'} fill: color recolors a solid color fill or shape layer, or paints a pixel layer.`,
        'bad_input',
        { fields: ['layer'] }
      );
    }
    return ctx.invoke('ps_fill_layer', { red, green, blue });
  }),
  color_layer: bind(
    'ps_add_fill_layer',
    fillLayer((a) => {
      const [red, green, blue] = hexToRgb(a.color);
      return { fill_type: 'solid_color', red, green, blue };
    }),
    { needs: ['ps_set_layer'], alsoTools: ['ps_group', 'ps_select'] }
  ),
  gradient_layer: bind('ps_add_fill_layer', fillLayer(gradientArgs), {
    needs: ['ps_set_layer'],
    alsoTools: ['ps_group', 'ps_select'],
  }),
};

// ── develop ─────────────────────────────────────────────────────────────────

const UPRIGHT: Record<string, number> = {
  off: 0,
  auto: 1,
  level: 2,
  vertical: 3,
  full: 4,
  guided: 5,
};

/** develop's perspective keys on a raw file, by Camera Raw's own names. */
const PERSPECTIVE: [string, string][] = [
  ['vertical', 'perspective_vertical'],
  ['horizontal', 'perspective_horizontal'],
  ['rotate_degrees', 'rotate'],
  ['scale', 'perspective_scale'],
  ['aspect', 'perspective_aspect'],
  ['offset_x', 'perspective_x'],
  ['offset_y', 'perspective_y'],
];

const CROP: [string, string][] = [
  ['left', 'crop_left'],
  ['top', 'crop_top'],
  ['right', 'crop_right'],
  ['bottom', 'crop_bottom'],
  ['angle_degrees', 'crop_angle'],
  ['enabled', 'has_crop'],
];

const CURVES: [string, string][] = [
  ['rgb', 'curve'],
  ['red', 'curve_red'],
  ['green', 'curve_green'],
  ['blue', 'curve_blue'],
];

/** Each key of a nested setting the raw file can't take, refused rather than dropped. */
function layerOnly(a: Args, field: string, keys: string[]): void {
  const bad = keys.filter((k) => sub(a, field)[k] !== undefined);
  if (bad.length) {
    throw unsupported(
      `A raw file has no ${bad.map((k) => `${field}.${k}`).join(', ')}: it is for a layer.`,
      [field]
    );
  }
}

/** The nested keys of `field` renamed by `pairs`, only those set. */
function renameKeys(a: Args, field: string, pairs: [string, string][]): Args {
  const v = sub(a, field);
  return Object.fromEntries(pairs.filter(([k]) => v[k] !== undefined).map(([k, to]) => [to, v[k]]));
}

const WHITE_BALANCE: Record<string, string> = {
  as_shot: 'As Shot',
  auto: 'Auto',
  daylight: 'Daylight',
  cloudy: 'Cloudy',
  shade: 'Shade',
  tungsten: 'Tungsten',
  fluorescent: 'Fluorescent',
  flash: 'Flash',
};

const BASIC = [
  'exposure',
  'contrast',
  'highlights',
  'shadows',
  'whites',
  'blacks',
  'texture',
  'clarity',
  'dehaze',
  'vibrance',
] as const;

/** Drop empty groups, so a call only sends what it sets. */
function groups(g: Record<string, Args>): Args {
  return Object.fromEntries(Object.entries(g).filter(([, v]) => Object.keys(v).length));
}

const sub = (a: Args, k: string): Args => (a[k] ?? {}) as Args;

/** develop's settings onto ps_develop_raw's groups. */
export function developFileArgs(a: Args): Args {
  if (sub(a, 'vignette').midpoint !== undefined) {
    throw unsupported('A raw file’s vignette takes amount only; midpoint is for a layer.', [
      'vignette',
    ]);
  }
  if (a.white_balance !== undefined && a.temperature_kelvin !== undefined) {
    throw new VerbError(
      'Give white_balance or temperature_kelvin, not both: temperature_kelvin is your own white balance.',
      'bad_input',
      { fields: ['white_balance', 'temperature_kelvin'] }
    );
  }
  layerOnly(a, 'noise_reduction', [
    'luminance_detail',
    'luminance_contrast',
    'color_detail',
    'color_smoothness',
  ]);
  layerOnly(a, 'color_grade', ['blending', 'global_hue', 'global_saturation', 'global_luminance']);
  layerOnly(a, 'grain', ['frequency']);
  layerOnly(a, 'vignette', ['feather', 'roundness']);
  layerOnly(a, 'lens', [
    'vignette_amount',
    'vignette_midpoint',
    'defringe_purple_hue_low',
    'defringe_purple_hue_high',
    'defringe_green_hue_low',
    'defringe_green_hue_high',
  ]);
  const sh = sub(a, 'sharpening');
  const nr = sub(a, 'noise_reduction');
  const cg = sub(a, 'color_grade');
  const hsl = sub(a, 'hsl');
  const flatHsl: Args = {};
  for (const part of ['hue', 'saturation', 'luminance']) {
    for (const [color, v] of Object.entries(sub(hsl, part))) flatHsl[`${part}_${color}`] = v;
  }
  return {
    mode: 'adjust',
    file_path: a.file_path,
    ...pick(a, 'preset', 'open_after', 'bit_depth'),
    ...opt(a, 'reopen', 'force_reopen'),
    ...groups({
      basic: {
        ...pick(a, ...BASIC, 'saturation', 'tint', 'shadow_tint'),
        ...opt(a, 'white_balance', 'white_balance', (v) => WHITE_BALANCE[String(v)]),
        ...(a.temperature_kelvin !== undefined
          ? { temperature: a.temperature_kelvin, white_balance: 'Custom' }
          : {}),
      },
      auto: opt(a, 'auto_tone', 'auto_tone'),
      geometry: {
        ...opt(a, 'upright', 'upright', (v) => UPRIGHT[String(v)]),
        ...renameKeys(a, 'perspective', PERSPECTIVE),
      },
      crop: renameKeys(a, 'crop', CROP),
      lens: {
        ...opt(a, 'lens_profile', 'lens_profile_enable', (v) => (v ? 1 : 0)),
        ...renameKeys(a, 'lens', [
          ['distortion', 'manual_distortion'],
          ['defringe_purple', 'defringe_purple'],
          ['defringe_green', 'defringe_green'],
        ]),
      },
      bw: opt(a, 'black_and_white', 'convert_to_grayscale'),
      profile: opt(a, 'camera_profile', 'camera_profile'),
      detail: {
        ...opt(sh, 'amount', 'sharpness'),
        ...opt(sh, 'radius_px', 'sharpen_radius'),
        ...opt(sh, 'detail', 'sharpen_detail'),
        ...opt(sh, 'masking', 'sharpen_masking'),
        ...opt(nr, 'luminance', 'luminance_noise_reduction'),
        ...opt(nr, 'color', 'color_noise_reduction'),
      },
      hsl: flatHsl,
      split_tone: {
        ...opt(cg, 'shadow_hue', 'split_shadow_hue'),
        ...opt(cg, 'shadow_saturation', 'split_shadow_saturation'),
        ...opt(cg, 'highlight_hue', 'split_highlight_hue'),
        ...opt(cg, 'highlight_saturation', 'split_highlight_saturation'),
        ...opt(cg, 'balance', 'split_balance'),
      },
      effects: {
        ...opt(sub(a, 'vignette'), 'amount', 'post_crop_vignette'),
        ...opt(sub(a, 'grain'), 'amount', 'grain_amount'),
        ...opt(sub(a, 'grain'), 'size', 'grain_size'),
      },
    }),
    ...(a.tone_curve !== undefined ? { curve: renameKeys(a, 'tone_curve', CURVES) } : {}),
  };
}

/** develop's settings onto ps_apply_camera_raw's fields. */
export function developLayerArgs(a: Args): Args {
  if (sub(a, 'lens').distortion !== undefined) {
    throw unsupported('A layer has no lens distortion: it is for a raw file.', ['lens']);
  }
  const sh = sub(a, 'sharpening');
  return {
    ...pick(a, ...BASIC, 'tint'),
    ...opt(a, 'temperature_shift', 'temperature'),
    ...groups({
      sharpening: { ...pick(sh, 'amount', 'detail', 'masking'), ...opt(sh, 'radius_px', 'radius') },
      noise_reduction: sub(a, 'noise_reduction'),
      parametric_curve: sub(a, 'parametric_curve'),
      color_grade: sub(a, 'color_grade'),
      hsl: sub(a, 'hsl'),
      grain: sub(a, 'grain'),
      post_crop_vignette: sub(a, 'vignette'),
      lens: {
        ...pick(sub(a, 'lens'), 'vignette_amount', 'vignette_midpoint'),
        ...pick(
          sub(a, 'lens'),
          'defringe_purple_hue_low',
          'defringe_purple_hue_high',
          'defringe_green_hue_low',
          'defringe_green_hue_high'
        ),
        ...opt(sub(a, 'lens'), 'defringe_purple', 'defringe_purple_amount'),
        ...opt(sub(a, 'lens'), 'defringe_green', 'defringe_green_amount'),
      },
    }),
  };
}

const isCameraRaw = (f: Args) => /camera raw/i.test(String(f.name ?? f.type ?? ''));

/**
 * Where a layer's Camera Raw settings go: a new filter when it has none, the existing one when it
 * is the first Smart Filter. ps_apply_camera_raw re-tunes only the first one, so a Camera Raw filter
 * further up the stack is refused rather than the wrong filter changed.
 */
async function cameraRawMode(ctx: BindContext): Promise<'apply' | 'adjust_existing'> {
  const list = sc(await must(ctx, 'ps_filter', { op: 'list' }));
  const filters = (Array.isArray(list.filters) ? list.filters : []) as Args[];
  const raw = filters.filter(isCameraRaw);
  if (!raw.length) return 'apply';
  if (raw.some((f) => Number(f.index) === 1)) return 'adjust_existing';
  throw new VerbError(
    "This layer's Camera Raw filter isn't its first Smart Filter, and only the first can be re-tuned here. manage_filters op=remove it and adjust again, or bake op=new_layer first.",
    'edit_failed'
  );
}

/** A raw file's name, lowercased: how its smart object layer refers to it. */
const rawName = (rawPath: string): string =>
  (rawPath.split(/[/\\]/).pop() ?? rawPath).toLowerCase();

/**
 * Find, without selecting or showing anything, the raw smart object layer of rawPath in document
 * docId, in groups too: {found, layer_id, filters} or {found:false, reason}.
 */
export function findRawLayerScript(docId: number, rawPath: string): string {
  return `${AM}
var doc=null;for(var i=0;i<app.documents.length;i++)if(app.documents[i].id===${docId})doc=app.documents[i];
if(!doc)return {found:false,reason:'closed'};
app.activeDocument=doc;var want=${js(rawName(rawPath))};var hit=null,filters=false,count=0;
function scan(set){for(var j=0;j<set.layers.length;j++){var L=set.layers[j];
if(L.typename==='LayerSet'){scan(L);continue;}
if(__kindOf(L)!==LayerKind.SMARTOBJECT)continue;
var r=new ActionReference();r.putIdentifier(c('Lyr '),L.id);var d=executeActionGet(r);
if(!d.hasKey(t('smartObject')))continue;var so=d.getObjectValue(t('smartObject'));
if(!so.hasKey(t('fileReference'))||String(so.getString(t('fileReference'))).toLowerCase()!==want)continue;
count++;if(hit===null){hit=L.id;filters=so.hasKey(t('filterFX'));}}}
scan(doc);
if(hit===null)return {found:false,reason:'missing'};
return {found:true,layer_id:hit,filters:filters,copies:count};`;
}

/**
 * Develop the raw again in document docId: place the raw (its sidecar just written) directly
 * above layer layerId, the raw smart object holding it, give the new layer the old one's bounds,
 * name, opacity, blend mode, visibility and mask, then remove the old one. Layers are selected
 * without being shown; on a failure after the place, the new layer is removed again.
 */
export function redevelopScript(docId: number, layerId: number, rawPath: string): string {
  return `${AM}
var doc=null;for(var i=0;i<app.documents.length;i++)if(app.documents[i].id===${docId})doc=app.documents[i];
if(!doc)throw new Error('The raw file’s document was closed.');
app.activeDocument=doc;
function ref(id){var r=new ActionReference();r.putIdentifier(c('Lyr '),id);return r;}
function sel(id){var d=new ActionDescriptor();d.putReference(c('null'),ref(id));d.putBoolean(c('MkVs'),false);executeAction(c('slct'),d,DialogModes.NO);}
function bx(d){var k=d.hasKey(t('boundsNoMask'))?t('boundsNoMask'):t('bounds');var b=d.getObjectValue(k);return [b.getUnitDoubleValue(t('left')),b.getUnitDoubleValue(t('top')),b.getUnitDoubleValue(t('right')),b.getUnitDoubleValue(t('bottom'))];}
var od=executeActionGet(ref(${layerId}));
var shown=od.getBoolean(c('Vsbl'));
var hasMask=od.hasKey(t('hasUserMask'))&&od.getBoolean(t('hasUserMask'));
var ob=bx(od);
sel(${layerId});var old=doc.activeLayer;
var keep={name:old.name,opacity:old.opacity,blend:old.blendMode};
var pd=new ActionDescriptor();pd.putPath(c('null'),new File(${js(rawPath)}));
pd.putEnumerated(c('FTcs'),c('QCSt'),c('Qcsa'));
executeAction(c('Plc '),pd,DialogModes.NO);
var nl=doc.activeLayer,reframed=false;
try{
var nb=bx(executeActionGet(ref(nl.id)));
var ow=ob[2]-ob[0],oh=ob[3]-ob[1],nw=nb[2]-nb[0],nh=nb[3]-nb[1];
if(Math.abs(ow/oh-nw/nh)<0.005){if(Math.abs(ow-nw)>0.5)nl.resize(ow/nw*100,oh/nh*100,AnchorPosition.TOPLEFT);
nb=bx(executeActionGet(ref(nl.id)));nl.translate(ob[0]-nb[0],ob[1]-nb[1]);}
else{reframed=true;nl.translate((ob[0]+ob[2])/2-(nb[0]+nb[2])/2,(ob[1]+ob[3])/2-(nb[1]+nb[3])/2);}
if(hasMask){sel(${layerId});var sd=new ActionDescriptor();var sr=new ActionReference();sr.putProperty(c('Chnl'),c('fsel'));sd.putReference(c('null'),sr);
var mr=new ActionReference();mr.putEnumerated(c('Chnl'),c('Chnl'),c('Msk '));sd.putReference(c('T   '),mr);executeAction(c('setd'),sd,DialogModes.NO);
sel(nl.id);var md=new ActionDescriptor();md.putClass(c('Nw  '),c('Chnl'));var at=new ActionReference();at.putEnumerated(c('Chnl'),c('Chnl'),c('Msk '));
md.putReference(c('At  '),at);md.putEnumerated(c('Usng'),c('UsrM'),c('RvlS'));executeAction(c('Mk  '),md,DialogModes.NO);doc.selection.deselect();}
old.remove();
}catch(e){try{nl.remove();}catch(e2){}throw e;}
sel(nl.id);
nl.name=keep.name;nl.opacity=keep.opacity;nl.blendMode=keep.blend;nl.visible=shown;
return {layer:nl.name,reframed:reframed,mask:hasMask};`;
}

const AUTO_TONE_SLIDERS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'];

/**
 * With Camera Raw Auto on, a tone slider written into the sidecar replaces Auto's own value for
 * that slider rather than adding to it: say so, so a small change isn't read as a nudge.
 */
export function autoToneNote(a: Args, written: ToolResult): string | undefined {
  const s = sc(written).settings_written as Args | undefined;
  const set = AUTO_TONE_SLIDERS.filter((k) => a[k] !== undefined);
  if (s?.auto_tone !== true || !set.length || a.auto_tone !== undefined) return undefined;
  return `Camera Raw Auto is on: ${set.join(', ')} replaced Auto’s own value rather than adding to it. Check it in a preview; auto_tone false keeps only your values.`;
}

/**
 * adjust_file on a raw open_photo opened that is still open: find its raw layer first, then write
 * the sidecar, then develop the layer again. Undefined when the layer is gone (the caller develops
 * the file the usual way); refused before anything is written when the layer has Smart Filters.
 */
async function redevelopOpenRaw(
  a: Args,
  path: string,
  docId: number,
  ctx: BindContext
): Promise<ToolResult | undefined> {
  const found = (await script(ctx, findRawLayerScript(docId, path))) as
    { found?: boolean; layer_id?: number; filters?: boolean } | undefined;
  if (!found?.found || typeof found.layer_id !== 'number') return undefined;
  if (found.filters) {
    throw new VerbError(
      'The raw layer has Smart Filters, which developing it again would lose. Nothing was written: use adjust_layer to change its Camera Raw filter.',
      'edit_failed',
      { fields: ['file_path'] }
    );
  }
  const w = await ctx.invoke('ps_develop_raw', { ...developFileArgs(a), open_after: false });
  if (w.isError) return w;
  const note = autoToneNote(a, w);
  const got = (await script(ctx, redevelopScript(docId, found.layer_id, path))) as {
    layer: string;
    reframed: boolean;
    mask: boolean;
  };
  return withFields(
    {
      ...w,
      content: [
        {
          type: 'text',
          text:
            `Developed ${path.split('/').pop()} again: a new raw layer, ${got.layer}, replaced the old one in its open document.` +
            (got.reframed
              ? ' Its crop or geometry changed its shape, so it is centered where the old layer was: check the framing.'
              : '') +
            (note ? ` ${note}` : ''),
        },
      ],
    },
    { document: `ps:${docId}`, layer: got.layer, redeveloped: true, reframed: got.reframed }
  );
}

/**
 * develop open_raw with Camera Raw: opens the raw as open_photo does (its sidecar, or a starting
 * pass in a new one), with the call's settings merged into the sidecar on top.
 */
async function cameraRawOpen(a: Args, ctx: BindContext): Promise<ToolResult> {
  const given = givenSettings(a).length > 0;
  const settings = given
    ? developFileArgs(pick(a, 'file_path', 'white_balance', 'exposure', 'lens_profile'))
    : undefined;
  const r = await openRaw(pick(a, 'file_path', 'bit_depth'), ctx, settings);
  if (r.isError || !given) return r;
  if (sc(r).already_open === true) {
    return withFields(r, {
      note: 'It was already open, so nothing was changed. develop op=adjust_file develops the open document again with these settings.',
    });
  }
  const pass = (sc(r).raw as Args | undefined)?.starting_pass as Args | undefined;
  const set = AUTO_TONE_SLIDERS.filter((k) => a[k] !== undefined);
  if (pass?.auto_tone !== true || !set.length) return r;
  const note = `Camera Raw Auto is on: ${set.join(', ')} replaced Auto’s own value rather than adding to it. Check it in a preview; develop op=adjust_file with auto_tone false keeps only your values.`;
  return {
    ...withFields(r, { note }),
    content: [...(r.content ?? []), { type: 'text', text: note }],
  };
}

/** Open a developed TIFF and find its document id by its path. */
async function openDevelopedTiff(
  ctx: BindContext,
  tiff: string,
  bits: 8 | 16
): Promise<ToolResult> {
  const r = await ctx.invoke('ps_open_document', { file_path: tiff, bit_depth: bits });
  if (r.isError) return r;
  const list = sc(await must(ctx, 'ps_document', { op: 'list' }));
  const docs =
    (list.documents as { id: number; name: string; path?: string; active?: boolean }[]) ?? [];
  const opened =
    docs.find((d) => d.path && samePath(d.path, tiff)) ??
    docs.find((d) => d.active && d.name === sc(r).document_name);
  if (!opened) {
    return withFields(r, {
      document_note: 'Opened, but its document id is unclear. inspect what=documents lists them.',
    });
  }
  return withFields(r, { document: `ps:${opened.id}` });
}

const developOps: Record<string, Binding> = {
  open_raw: bind(
    'ps_open_document',
    async (a, ctx) => {
      if (a.bit_depth === 32) {
        throw new VerbError(
          'A developed raw opens at 8 or 16 bits: use bit_depth 8 or 16.',
          'unsupported_field',
          {
            editor: E,
            fields: ['bit_depth'],
          }
        );
      }
      const bits = a.bit_depth === 8 ? 8 : 16;
      return developAndOpen(a, E, {
        ...(ctx.has('ps_develop_raw') ? { cameraRaw: (x: Args) => cameraRawOpen(x, ctx) } : {}),
        openTiff: (tiff) => openDevelopedTiff(ctx, tiff, bits),
      });
    },
    { needs: ['ps_document'], budgetMs: RAW_DEVELOP_CALL_BUDGET_MS }
  ),
  read_file: bind('ps_develop_raw', (a, ctx) =>
    ctx.invoke('ps_develop_raw', { mode: 'read', file_path: a.file_path })
  ),
  list_presets: bind('ps_develop_raw', (_a, ctx) =>
    ctx.invoke('ps_develop_raw', { mode: 'list_presets' })
  ),
  adjust_file: bind(
    'ps_develop_raw',
    async (a, ctx) => {
      let path: string | undefined;
      try {
        path = rawFilePath(a.file_path);
      } catch {
        path = undefined; // ps_develop_raw names the path's problem below.
      }
      if (path && a.open_after !== false && rememberedRaw(path)) {
        const list = sc(await must(ctx, 'ps_document', { op: 'list' }));
        const docs = (list.documents as Parameters<typeof rawDocumentOf>[1] | undefined) ?? [];
        const docId = rawDocumentOf(path, docs);
        if (docId !== undefined) {
          const done = await redevelopOpenRaw(a, path, docId, ctx);
          if (done) return done;
        }
      }
      const written = await ctx.invoke('ps_develop_raw', developFileArgs(a));
      const note = written.isError ? undefined : autoToneNote(a, written);
      const r = note ? withFields(written, { note }) : written;
      if (r.isError || a.open_after === false) return r;
      // ps_develop_raw opens the file but gives no document id: find it by its path.
      const list = sc(await must(ctx, 'ps_document', { op: 'list' }));
      const docs = (list.documents as { id: number; path?: string }[] | undefined) ?? [];
      const opened = docs.find((d) => d.path && samePath(d.path, String(a.file_path)));
      return opened ? withFields(r, { document: `ps:${opened.id}` }) : r;
    },
    { needs: ['ps_document'] }
  ),
  read_layer: bind('ps_apply_camera_raw', (a, ctx) =>
    keepActiveLayer(ctx, a, () => ctx.invoke('ps_apply_camera_raw', { mode: 'read' }))
  ),
  adjust_layer: bind(
    'ps_apply_camera_raw',
    async (a, ctx) => {
      const args = developLayerArgs(a);
      const moved = await targetEffectLayer(ctx, a);
      const mode = await cameraRawMode(ctx);
      if (mode === 'apply') await assertOwnMask(ctx, 'develop', WHOLE_LAYER);
      const r = await ctx.invoke('ps_apply_camera_raw', { mode, ...args });
      if (r.isError) return r;
      return withFields(r, { layer: layerOf(r), ...movedNote(moved, layerOf(r)) });
    },
    { needs: ['ps_filter'] }
  ),
};

export const photoshopAdjust: AdapterBindings = {
  add_effect: {
    ...Object.fromEntries(PS_FILTER_EFFECTS.map((t) => [t, filterEffect])),
    grain,
    vignette,
    shadows_highlights: baked,
    equalize: baked,
    color_lookup: bakedLut,
  },
  manage_filters: manageOps,
  bake: {
    in_place: bind('ps_rasterize_layer', async (a, ctx) => {
      refuseFields(E, 'bake in_place', a, ['op', 'layer']);
      await targetLayer(ctx, a);
      return ctx.invoke('ps_rasterize_layer', {});
    }),
    new_layer: bind('ps_bake_layer', async (a, ctx) => {
      await targetLayer(ctx, a);
      const r = await ctx.invoke('ps_bake_layer', {});
      return r.isError ? r : withFields(r, { layer: layerOf(r) });
    }),
  },
  fill: fillOps,
  match_layer: { default: photoshopMatch },
  develop: developOps,
};

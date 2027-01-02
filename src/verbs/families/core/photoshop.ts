/**
 * The verbs of core/spec.ts in Photoshop. Photoshop's own tools act on the active document (the adapter's
 * `focus` makes the target active first). Custom curves, full levels, Object
 * Selection by box and explicit masks run small Action Manager scripts, because no ps_* tool
 * covers them.
 */
import { copyFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { ToolResult } from '../../../core/tool-registry.js';
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import {
  requireGroup,
  BLEND,
  COMBINE,
  INVERT_MASK,
  curvesScript,
  levelsScript,
  restoreScript,
  deleteSnapshotScript,
  retryOnHiddenLayer,
  script,
  snapshotScript,
  targetLayer,
  temperatureCurves,
  temperatureFilter,
  temperatureOfFilter,
  saturationSlider,
  WARMING_FILTER,
  AM,
  TARGET_PIXELS,
  TARGET_PIXELS_BODY,
  HAS_SELECTION,
  SELECTION_NOW,
} from '../../adapters/photoshop-lib.js';
import { PS_CURVE_POINTS } from '../../../editors/curve-points.js';
import {
  ANOTHER_SINCE,
  allThereWas,
  curvePoints,
  extOf,
  hexToRgb,
  must,
  ok,
  pick,
  refuseFields,
  restated,
  sc,
  withFields,
} from '../../adapters/util.js';
import {
  forgetTrackedHistory,
  readHistory,
  runAside,
  sameHistory,
  setTrackedHistory,
  trackedHistory,
} from './ps-history.js';
import { BW_DEFAULTS } from '../fields.js';
import { ADJUSTMENT_TYPES } from './spec.js';
import {
  ADJUSTMENT_CLASS_TYPE,
  colorLookupLoadScript,
  PS_ADJUSTMENT_CODECS,
  readColorLookup,
} from './ps-adjustments.js';
import {
  pickAdjustmentScript,
  sameSettings,
  writeAdjustmentScript,
  type AdjustmentRead,
  type PsDesc,
} from '../../adapters/ps-descriptor.js';
import { selectNamedObject } from './named-object.js';
import { cutObject, CutObjectError, NO_SKY } from '../../../detection/cut-object.js';
import { decodeJpegBuffer, ModelMissingError } from '../../../detection/runtime.js';
import { OnnxSamSegmenter } from '../../../detection/sam-segmenter.js';
import { loadMaskWith, type MaskSelectionType } from '../../../perception/sky-mask-transfer.js';
import { SIDECAR_DEVELOPABLE_EXTENSIONS } from '../../../utils/xmp-crs.js';
import { requireLocalPath } from '../../../utils/local-path.js';
import { readRawIso } from '../../../utils/exif-reader.js';
import { removeOldTempDirs, TempDir } from '../../../utils/temp.js';
import { isScriptTimeoutMessage } from '../../../utils/operation-timeouts.js';
import { isRemote } from '../../../core/remote-guard.js';
import { remoteDocuments } from '../../../core/remote-documents.js';
import { resolveSidecarPath } from '../../../raw/sidecar-path.js';
import { js } from '../text/photoshop.js';
import { getSelectionInfo } from '../../../api/extendscript/_helpers.js';
import { selectionInfoResult } from '../../../tools/selection-tools.js';
import { withCameraRawReport } from '../../raw-develop.js';
import { describePsLayer, readLayerScript, type PsLayerRead } from './ps-layer.js';

const E = 'photoshop' as const;

type Args = Record<string, unknown>;
type Region = { x: number; y: number; width: number; height: number };

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

/** A shared region as Photoshop's left/top/right/bottom. */
export function ltrb(r: unknown): { left: number; top: number; right: number; bottom: number } {
  const { x, y, width, height } = r as Region;
  return { left: x, top: y, right: x + width, bottom: y + height };
}

const selectionType = (a: Args) =>
  a.combine !== undefined ? { selection_type: COMBINE[String(a.combine)] } : {};

/** Feather the selection afterwards, for the selections whose own tool can't. */
async function featherAfter(ctx: BindContext, a: Args): Promise<void> {
  const px = Number(a.feather_px ?? 0);
  if (px > 0) await must(ctx, 'ps_modify_selection', { op: 'feather', radius_px: px });
}

// ── select ──────────────────────────────────────────────────────────────────

function selectArgs(a: Args): Args {
  const shape = { ...selectionType(a), ...pick(a, 'feather_px') };
  switch (a.mode) {
    case 'all':
    case 'none':
      return { mode: a.mode };
    case 'invert':
      return { mode: 'inverse' };
    case 'rectangle':
    case 'ellipse':
      return { mode: a.mode, ...ltrb(a.region), ...pick(a, 'anti_alias'), ...shape };
    case 'polygon':
      return {
        mode: 'polygon',
        points: (a.points as number[][]).map(([x, y]) => ({ x, y })),
        ...pick(a, 'anti_alias'),
        ...shape,
      };
    case 'color_range': {
      const [red, green, blue] = hexToRgb(a.color);
      return {
        mode: 'color_range',
        red,
        green,
        blue,
        fuzziness: Math.round(Number(a.fuzziness ?? 40)),
        ...shape,
      };
    }
    case 'luminance_range':
      return {
        mode: 'luminance_range',
        luminance: a.range,
        ...pick(a, 'lower_limit', 'upper_limit'),
        ...shape,
      };
    case 'magic_wand': {
      const [x, y] = (a.point as number[]).map((v) => Math.max(0, Math.round(v)));
      return {
        mode: 'magic_wand',
        x,
        y,
        tolerance: Math.round(Number(a.tolerance ?? 32)),
        ...pick(a, 'contiguous', 'sample_all_layers', 'anti_alias'),
        ...shape,
      };
    }
    case 'skin_tones':
      return {
        mode: 'skin_tones',
        ...(a.fuzziness !== undefined ? { fuzziness: Math.round(Number(a.fuzziness)) } : {}),
        ...(a.faces !== undefined ? { use_faces: a.faces } : {}),
        ...shape,
      };
    case 'focus_area':
      return {
        mode: 'focus_area',
        ...(a.in_focus_px !== undefined ? { in_focus_radius: a.in_focus_px } : {}),
        ...(a.soft_edge !== undefined ? { soft_mask: a.soft_edge } : {}),
        ...shape,
      };
    case 'out_of_gamut':
      return { mode: 'out_of_gamut', ...shape };
  }
  throw new VerbError(`Photoshop can't select mode ${String(a.mode)} here.`, 'unsupported_op');
}

/** The luminance result's text names the limits the call gave, not the unused fuzziness. */
function sayLimits(r: ToolResult, a: Args): ToolResult {
  const given = ['lower_limit', 'upper_limit'].filter((k) => a[k] !== undefined);
  if (r.isError || !given.length) return r;
  const said = given.map((k) => `${k} ${String(a[k])}`).join(', ');
  return {
    ...r,
    content: (r.content ?? []).map((c) =>
      c.type === 'text' && 'text' in c ? { ...c, text: c.text.replace(/ ±\d+/, `, ${said}`) } : c
    ),
    structuredContent: { ...sc(r), ...pick(a, 'lower_limit', 'upper_limit') },
  };
}

/**
 * invert: Photoshop has no invert on a shape alone, so the new shape is made and then the whole
 * selection inverted; that is the same only when the shape replaces the selection.
 */
function withInvert(b: Binding): Binding {
  return {
    ...b,
    alsoTools: [...(b.alsoTools ?? []), 'ps_select'],
    async run(a, ctx) {
      if (a.invert !== true) return b.run(a, ctx);
      if (a.combine !== undefined && a.combine !== 'replace') {
        throw new VerbError(
          'Photoshop inverts the whole selection, not the new shape alone: use invert with combine replace, or select mode=invert afterwards.',
          'unsupported_field',
          { editor: E, fields: ['invert'] }
        );
      }
      const r = await b.run(a, ctx);
      if (r.isError) return r;
      await must(ctx, 'ps_select', { mode: 'inverse' });
      return withFields(r, { inverted: true });
    },
  };
}

/** What to widen when a range mode matched nothing. */
const WIDEN: Record<string, string> = {
  color_range: 'raise fuzziness, or pick the color from a preview',
  luminance_range: 'widen lower_limit and upper_limit, or pick another range',
  magic_wand: 'raise tolerance, or click a point inside the area',
};

const selectBasic = bind('ps_select', async (a, ctx) => {
  const r = await ctx.invoke('ps_select', selectArgs(a));
  const s = sc(r);
  const empty =
    s.selected === false ||
    (s.selection_info as { has_selection?: boolean } | undefined)?.has_selection === false;
  // An empty result reads like success and the next step then fails on nothing selected.
  if (!r.isError && empty && WIDEN[String(a.mode)]) {
    throw new VerbError(
      `mode=${String(a.mode)} matched nothing, so nothing is selected now: ${WIDEN[String(a.mode)]}.`,
      'edit_failed',
      { editor: E }
    );
  }
  return a.mode === 'luminance_range' ? sayLimits(r, a) : r;
});

const selectAi = (tool: string) =>
  bind(tool, async (a, ctx) => {
    const r = await ctx.invoke(tool, { ...selectionType(a), ...pick(a, 'sample_all_layers') });
    if (r.isError) return r;
    await featherAfter(ctx, a);
    return r;
  });

/**
 * What is selected, measured on a temporary channel; the history steps back over that channel.
 * Photoshop set to keep very few history states can't: the channel is gone by then all the same.
 */
export const READ_SELECTION_INFO = `if(!app.documents.length)return {has_selection:false};
${getSelectionInfo}
var dh=app.activeDocument;var h0=dh.activeHistoryState;
try{return getSelectionInfo();}finally{try{if(dh.activeHistoryState!==h0)dh.activeHistoryState=h0;}catch(e){}}`;

async function readSelection(ctx: BindContext): Promise<ToolResult> {
  const info = await runAside(ctx, READ_SELECTION_INFO);
  if (!info) throw new VerbError('Photoshop did not say what is selected.', 'edit_failed');
  return selectionInfoResult(info);
}

/** The Action Manager event for each way a new selection meets the old one. */
const COMBINE_EVENT: Record<string, string> = {
  replace: 'setd',
  add: 'AddT',
  subtract: 'SbtF',
  intersect: 'IntW',
};

/**
 * Defines __count(): the selected pixels, summed from the composite histogram of the selection, or
 * -1 where Photoshop keeps no histogram (Grayscale, Lab and 32-bit documents).
 */
const HISTOGRAM_COUNT = `function __count(){try{var h=app.activeDocument.histogram,n=0;for(var i=0;i<256;i++)n+=h[i];return n;}catch(e){return -1;}}`;

/**
 * Photoshop's Object Selection, given a box: it finds the object inside and cuts it out. It sees
 * only the active layer, so unless that is a picture covering the canvas (the photo, or a
 * retouched copy of it) it looks at the bottom visible picture layer instead, then makes the
 * active layer active again with both layers' visibility as it was: text, a logo or an adjustment
 * on top would hide the object. With combine=add, `grew` says whether the box added anything.
 */
export function objectSelectionScript(r: Region, combine: string): string {
  const { left, top, right, bottom } = ltrb(r);
  return `${AM}
var d=new ActionDescriptor();var r=new ActionReference();r.putProperty(c('Chnl'),c('fsel'));d.putReference(c('null'),r);
var b=new ActionDescriptor();b.putUnitDouble(c('Top '),c('#Pxl'),${top});b.putUnitDouble(c('Left'),c('#Pxl'),${left});
b.putUnitDouble(c('Btom'),c('#Pxl'),${bottom});b.putUnitDouble(c('Rght'),c('#Pxl'),${right});
d.putObject(c('T   '),c('Rctn'),b);d.putBoolean(t('deepSelect'),true);
var __doc=app.activeDocument;var __al=__doc.activeLayer;var __to=null,__alVis=__al.visible,__toVis=true;
${HISTOGRAM_COUNT}
var __n0=${combine === 'add' ? `(${HAS_SELECTION})?__count():0` : '0'};
try{
function __px(l){if(l.typename!='ArtLayer')return false;var k=__kindOf(l);return k===LayerKind.NORMAL||k===LayerKind.SMARTOBJECT;}
function __whole(l){var b=l.bounds;return (b[2].as('px')-b[0].as('px'))*(b[3].as('px')-b[1].as('px'))>=0.98*__doc.width.as('px')*__doc.height.as('px');}
if(!(__px(__al)&&__whole(__al))){var __ls=__doc.layers;for(var __i=__ls.length-1;__i>=0;__i--){if(__px(__ls[__i])&&__ls[__i].visible){__to=__ls[__i];__toVis=__to.visible;__doc.activeLayer=__to;break;}}}
executeAction(c('${COMBINE_EVENT[combine] ?? 'setd'}'),d,DialogModes.NO);}
catch(e){var m=String(e.message||e);if(/model/i.test(m))throw new Error("Photoshop's Object Selection model isn't loaded. Use the Object Selection tool once in Photoshop, then try again.");throw e;}
finally{if(__to){__doc.activeLayer=__al;__al.visible=__alVis;__to.visible=__toVis;}}
if(!${HAS_SELECTION})return {selected:false};
var __grew=${combine === 'add' ? '(function(){var n1=__count();return __n0<0||n1<0||n1>__n0;})()' : 'true'};
try{var bd=app.activeDocument.selection.bounds;return {selected:true,grew:__grew,bounds:{x:bd[0].as('px'),y:bd[1].as('px'),width:bd[2].as('px')-bd[0].as('px'),height:bd[3].as('px')-bd[1].as('px')}};}
catch(e2){return {selected:false};}`;
}

/** Our own object cut-out, where it is installed: for a Photoshop without its selection model. */
export const OWN_CUT_TOOL = 'ps_select_object';

/** What objectSelectionScript throws when Photoshop's own model is missing. */
const NO_MODEL = /Object Selection model isn.t loaded/;

export interface BoxCut {
  selected?: boolean;
  bounds?: Region;
  /** With combine=add: whether the box added anything. */
  grew?: boolean;
  /** Our own model did it, as Photoshop's wasn't loaded. */
  ours?: boolean;
}

/** The object inside the box, selected: by Photoshop, or by our own model when its own is missing. */
export async function cutInBox(ctx: BindContext, region: Region, combine: string): Promise<BoxCut> {
  try {
    return ((await script(ctx, objectSelectionScript(region, combine))) ?? {}) as BoxCut;
  } catch (e) {
    if (!(e instanceof Error) || !NO_MODEL.test(e.message) || !ctx.has(OWN_CUT_TOOL)) throw e;
  }
  const { left, top, right, bottom } = ltrb(region);
  await must(ctx, OWN_CUT_TOOL, { box: [left, top, right, bottom], selection_type: combine });
  const now = (await script(ctx, SELECTION_BOUNDS)) as BoxCut | undefined;
  return { ...now, grew: true, ours: true };
}

const SELECTION_BOUNDS = `if(!${HAS_SELECTION})return {selected:false};
var bd=app.activeDocument.selection.bounds;return {selected:true,bounds:{x:bd[0].as('px'),y:bd[1].as('px'),width:bd[2].as('px')-bd[0].as('px'),height:bd[3].as('px')-bd[1].as('px')}};`;

/** Said when our own model did the cutting: its edge is a little less exact than Photoshop's. */
export const OURS_NOTE =
  ' Photoshop’s own model isn’t loaded, so Editmamei’s was used: check the edge in the picture.';

/** What Photoshop says when it has no sky model, or can't tell that from a photo without a sky. */
const NO_SKY_MODEL = /no sky model|does not distinguish between/;

/** The picture the sky is cut from: its edge is taken from the picture's own pixels. */
const SKY_LOOK_PX = 2048;

/** One for Photoshop: it remembers the last picture, so a second look at the same photo is quick. */
let skyFinder: OnnxSamSegmenter | undefined;

/** The sky of the photo as it looks, selected by our own model. */
export async function cutSky(ctx: BindContext, combine: MaskSelectionType): Promise<BoxCut> {
  const shown = await must(ctx, 'ps_get_preview', { max_dimension: SKY_LOOK_PX });
  const picture = shown.content?.find((c) => c.type === 'image');
  const { document_width: w, document_height: h } = sc(shown) as Record<string, number>;
  if (picture?.type !== 'image' || !w || !h) {
    throw new VerbError(
      'Photoshop gave no picture of the photo to find the sky in.',
      'edit_failed'
    );
  }
  const img = decodeJpegBuffer(Buffer.from(picture.data, 'base64'));
  skyFinder ??= new OnnxSamSegmenter();
  const sky = await cutObject(skyFinder, img, img, { sky: true }).catch((e: unknown) => {
    if (!(e instanceof CutObjectError || e instanceof ModelMissingError)) throw e;
    throw new VerbError(e.message, 'edit_failed');
  });
  await loadMaskWith(
    (body) => script(ctx, body),
    { data: sky.gray, width: sky.width, height: sky.height, soft: true },
    w,
    h,
    combine
  );
  const now = (await script(ctx, SELECTION_BOUNDS)) as BoxCut | undefined;
  return { ...now, ours: true };
}

const skyByPhotoshop = selectAi('ps_select_sky');

const selectSky = bind('ps_select_sky', async (a, ctx) => {
  const r = await skyByPhotoshop.run(a, ctx);
  const said = r.content?.find((c) => c.type === 'text');
  if (!r.isError || said?.type !== 'text' || !NO_SKY_MODEL.test(said.text)) return r;
  if (!ctx.has(OWN_CUT_TOOL)) return r;
  const cut = await cutSky(ctx, (a.combine as MaskSelectionType) ?? 'replace');
  if (!cut.selected) throw new VerbError(NO_SKY, 'edit_failed');
  await featherAfter(ctx, a);
  return ok(`Selected the sky.${OURS_NOTE}`, {
    selected: true,
    bounds: cut.bounds,
    cut_by: 'editmamei',
  });
});

const selectObject = bind('ps_select', async (a, ctx) => {
  const r = await cutInBox(ctx, a.region as Region, String(a.combine ?? 'replace'));
  if (!r?.selected) {
    throw new VerbError(
      'Object Selection found nothing in that box. Look at a preview and draw the box around the whole thing.',
      'edit_failed'
    );
  }
  await featherAfter(ctx, a);
  return ok(`Selected the object in the box.${r.ours ? OURS_NOTE : ''}`, {
    selected: true,
    bounds: r.bounds,
    ...(r.ours ? { cut_by: 'editmamei' } : {}),
  });
});

/** A layer's transparency can only replace a selection: to join one, both go by way of channels. */
const LOAD_AS: Record<string, string> = {
  add: 'EXTEND',
  subtract: 'DIMINISH',
  intersect: 'INTERSECT',
};

/**
 * The layer's transparency as the selection (Ctrl-click on its thumbnail).
 */
export function layerPixelsScript(layer: string, combine: string): string {
  const ch = `var ch=new ActionReference();ch.putEnumerated(c('Chnl'),c('Chnl'),c('Trsp'));ch.putName(c('Lyr '),${JSON.stringify(layer)});`;
  const sel = `var fs=new ActionReference();fs.putProperty(c('Chnl'),c('fsel'));`;
  const load = `var d=new ActionDescriptor();d.putReference(c('null'),fs);d.putReference(c('T   '),ch);executeAction(c('setd'),d,DialogModes.NO);`;
  const how = LOAD_AS[combine];
  return `${AM}
${ch}${sel}
${
  how
    ? `var __d=app.activeDocument;
if(!${HAS_SELECTION}){${combine === 'add' ? load : 'return {selected:false};'}}
else{var had=__d.channels.add(),got=null;try{__d.selection.store(had);__d.activeChannels=__d.componentChannels;
${load}
got=__d.channels.add();__d.selection.store(got);__d.activeChannels=__d.componentChannels;
}finally{__d.selection.load(had);had.remove();}
try{__d.selection.load(got,SelectionType.${how});}finally{got.remove();__d.activeChannels=__d.componentChannels;}}`
    : load
}
if(!${HAS_SELECTION})return {selected:false};
try{var bd=app.activeDocument.selection.bounds;return {selected:true,bounds:{x:bd[0].as('px'),y:bd[1].as('px'),width:bd[2].as('px')-bd[0].as('px'),height:bd[3].as('px')-bd[1].as('px')}};}
catch(e){return {selected:false};}`;
}

const selectLayerPixels = bind('ps_select', async (a, ctx) => {
  const r = (await script(
    ctx,
    layerPixelsScript(String(a.layer), String(a.combine ?? 'replace'))
  )) as {
    selected?: boolean;
    bounds?: Region;
  };
  if (!r?.selected) {
    throw new VerbError(
      `Layer "${String(a.layer)}" has no visible pixels to select.`,
      'edit_failed'
    );
  }
  await featherAfter(ctx, a);
  return ok(`Selected the shape of "${String(a.layer)}".`, { selected: true, bounds: r.bounds });
});

// ── add_adjustment ──────────────────────────────────────────────────────────

/** add_adjustment onto ps_add_adjustment_layer's own fields, for the types that tool covers. */
function adjustmentArgs(a: Args): Args {
  const base = pick(a, 'name');
  switch (a.type) {
    case 'exposure':
      return {
        ...base,
        type: 'exposure',
        exp_exposure: a.exposure ?? 0,
        ...(a.offset !== undefined ? { exp_offset: a.offset } : {}),
        ...(a.gamma !== undefined ? { exp_gamma: a.gamma } : {}),
      };
    case 'brightness_contrast':
      return { ...base, type: 'brightness_contrast', ...pick(a, 'brightness', 'contrast') };
    case 'hue_saturation':
      return { ...base, type: 'hue_saturation', ...pick(a, 'hue', 'saturation', 'lightness') };
    case 'color_balance': {
      const range = String(a.range ?? 'midtones');
      const out: Args = { ...base, type: 'color_balance' };
      for (const k of ['cyan_red', 'magenta_green', 'yellow_blue']) {
        if (a[k] !== undefined) out[`cb_${range}_${k}`] = a[k];
      }
      if (a.preserve_luminosity !== undefined) out.cb_preserve_luminosity = a.preserve_luminosity;
      return out;
    }
    case 'vibrance':
      return {
        ...base,
        type: 'vibrance',
        vib_vibrance: a.vibrance ?? 0,
        ...(a.saturation !== undefined ? { vib_saturation: a.saturation } : {}),
      };
    case 'saturation':
      return {
        name: a.name ?? 'Saturation',
        type: 'hue_saturation',
        saturation: saturationSlider(Number(a.scale)),
      };
    case 'clarity':
      return {
        ...base,
        type: 'clarity_dehaze',
        cd_clarity: a.clarity ?? 0,
        ...(a.dehaze !== undefined ? { cd_dehaze: a.dehaze } : {}),
      };
    case 'black_and_white': {
      // The tint, a color, is written afterwards in `run`: the tool takes it only as hue and saturation.
      const w = (a.weights ?? {}) as Record<string, number | undefined>;
      return {
        ...base,
        type: 'black_and_white',
        ...Object.fromEntries(Object.entries(BW_DEFAULTS).map(([f, d]) => [`bw_${f}`, w[f] ?? d])),
      };
    }
    case 'photo_filter':
      hexToRgb(a.color ?? '#ec8a00');
      return {
        ...base,
        type: 'photo_filter',
        pf_color_hex: a.color ?? '#ec8a00',
        pf_density: a.density ?? 25,
        pf_preserve_luminosity: a.preserve_luminosity ?? true,
      };
    case 'invert':
      return { ...base, type: 'invert' };
    case 'posterize':
      return { ...base, type: 'posterize', pos_levels: a.levels_count };
    case 'threshold':
      return { ...base, type: 'threshold', thr_level: a.level };
    case 'channel_mixer': {
      const mix = (k: string) => (a[k] ?? {}) as Record<string, number | undefined>;
      if (a.monochrome === true) {
        if (a.red !== undefined || a.green !== undefined || a.blue !== undefined) {
          throw new VerbError(
            'monochrome takes gray only; leave out red, green and blue.',
            'bad_input'
          );
        }
        const g = mix('gray');
        if (a.preserve_luminosity === true) {
          // The weights as they will be sent, scaled to total 100 percent.
          const w = { red: g.red ?? 40, green: g.green ?? 40, blue: g.blue ?? 20 };
          const sum = w.red + w.green + w.blue;
          if (Math.abs(sum) < 1e-6) {
            throw new VerbError(
              'preserve_luminosity scales the gray weights to total 100 percent; these total 0.',
              'bad_input',
              { fields: ['gray'] }
            );
          }
          const to100 = (v: number) => Math.round((v * 10000) / sum) / 100;
          g.red = to100(w.red);
          g.green = to100(w.green);
          g.blue = to100(w.blue);
        }
        return {
          ...base,
          type: 'channel_mixer',
          cm_monochrome: true,
          ...(g.red !== undefined ? { cm_gray_from_r: g.red } : {}),
          ...(g.green !== undefined ? { cm_gray_from_g: g.green } : {}),
          ...(g.blue !== undefined ? { cm_gray_from_b: g.blue } : {}),
          ...(g.constant !== undefined ? { cm_gray_constant: g.constant } : {}),
        };
      }
      if (a.gray !== undefined) {
        throw new VerbError('gray needs monochrome true.', 'bad_input');
      }
      if (a.preserve_luminosity !== undefined) {
        throw new VerbError('preserve_luminosity needs monochrome true here.', 'bad_input', {
          fields: ['preserve_luminosity'],
        });
      }
      const out: Args = { ...base, type: 'channel_mixer', cm_monochrome: false };
      for (const [ch, k] of [
        ['r', 'red'],
        ['g', 'green'],
        ['b', 'blue'],
      ] as const) {
        const m = mix(k);
        if (m.red !== undefined) out[`cm_${ch}_from_r`] = m.red;
        if (m.green !== undefined) out[`cm_${ch}_from_g`] = m.green;
        if (m.blue !== undefined) out[`cm_${ch}_from_b`] = m.blue;
        if (m.constant !== undefined) out[`cm_${ch}_constant`] = m.constant;
      }
      return out;
    }
    case 'selective_color':
      return {
        ...base,
        type: 'selective_color',
        sc_colors: a.colors,
        ...(a.method !== undefined ? { sc_method: a.method } : {}),
      };
    case 'color_lookup':
      return { ...base, type: 'color_lookup', cl_lut_name: a.lut };
    case 'gradient_map':
      return {
        ...base,
        type: 'gradient_map',
        ...(a.reverse !== undefined ? { gm_reverse: a.reverse } : {}),
        ...(a.dither !== undefined ? { gm_dither: a.dither } : {}),
        gm_stops: (a.stops as { color: string; at: number }[]).map((s) => {
          const [red, green, blue] = hexToRgb(s.color);
          return { red, green, blue, location: s.at };
        }),
      };
  }
  throw new VerbError(`Photoshop can't add ${String(a.type)} here.`, 'unsupported_op', {
    editor: E,
  });
}

/**
 * Re-tune the adjustment layer `edit` in place: read its whole settings, change the fields the
 * call gave, write them back whole. Photoshop resets or refuses settings written in part.
 * One script finds, selects and reads; a second, only when something changed, writes and reads.
 */
/** Read a layer by name, or the selected one, without selecting anything; refuse what isn't one. */
export async function readPsLayer(
  ctx: BindContext,
  layer: unknown
): Promise<Extract<PsLayerRead, { kind: 'layer' }>> {
  const name = typeof layer === 'string' ? layer : undefined;
  const got = (await script(ctx, readLayerScript(name))) as PsLayerRead;
  if (got.kind === 'none') {
    throw new VerbError(
      `No layer is named "${name}". inspect what=layers lists them.`,
      'bad_input'
    );
  }
  if (got.kind === 'ambiguous') {
    throw new VerbError(
      `${got.count} layers are named "${name}", so the name can't say which to read. ` +
        'Rename one with layer op=set, then call again.',
      'bad_input'
    );
  }
  if (got.kind === 'no_layer') {
    throw new VerbError('No layer is selected: name one with layer.', 'bad_input', {
      fields: ['layer'],
    });
  }
  if (got.kind !== 'layer') {
    throw new VerbError('Photoshop gave back no reading of the layer.', 'edit_failed');
  }
  return got;
}

export async function editAdjustment(type: string, a: Args, ctx: BindContext) {
  const target = String(a.edit);
  if (a.layer !== undefined) {
    throw new VerbError('edit names the adjustment layer itself; leave out layer.', 'bad_input');
  }
  const got = (await script(ctx, pickAdjustmentScript(target))) as AdjustmentRead;
  if (got.kind === 'none') {
    throw new VerbError(
      `No layer is named "${target}". inspect what=layers lists them.`,
      'bad_input'
    );
  }
  if (got.kind === 'ambiguous') {
    throw new VerbError(
      `${got.count} layers are named "${target}", so the name can't say which to re-tune. ` +
        'Rename one with layer op=set, then call again.',
      'bad_input'
    );
  }
  if (got.kind !== 'adjustment') {
    throw new VerbError(`"${target}" is not an adjustment layer.`, 'bad_input');
  }
  const isType = ADJUSTMENT_CLASS_TYPE[got.cls] ?? got.cls;
  if (type === 'color_temperature' && isType === 'curves') return retuneTemperature(got, a, ctx);
  if (type === 'color_temperature' && isType === 'photo_filter') {
    return retuneTemperatureFilter(got, a, ctx);
  }
  if (type === 'saturation' && isType === 'hue_saturation') {
    if (a.scale === undefined) {
      throw new VerbError('Re-tuning a saturation layer needs scale.', 'bad_input', {
        fields: ['scale'],
      });
    }
    return editAdjustment(
      'hue_saturation',
      { ...a, type: 'hue_saturation', saturation: saturationSlider(Number(a.scale)) },
      ctx
    );
  }
  if (isType !== type) {
    throw new VerbError(
      `"${target}" is a ${isType} adjustment: re-tune it with type ${isType}.`,
      'bad_input'
    );
  }
  if (got.cls === 'colorLookup') return retuneColorLookup(got, a, ctx);
  const codec = PS_ADJUSTMENT_CODECS[got.cls];
  if (!codec) {
    throw new VerbError(
      `Photoshop can't re-tune a ${type} adjustment yet: add a new one.`,
      'unsupported_op',
      { editor: E }
    );
  }
  const next = codec.apply(got.settings, a);
  let now: PsDesc = got.settings;
  if (!sameSettings(next, got.settings)) {
    const after = (await script(ctx, writeAdjustmentScript(got.cls, next))) as AdjustmentRead;
    if (after.kind !== 'adjustment') {
      throw new VerbError(`"${target}" could not be read back after the change.`, 'edit_failed');
    }
    now = after.settings;
  }
  let layer = got.layer;
  if (typeof a.name === 'string' && a.name !== got.layer) {
    await must(ctx, 'ps_set_layer', { property: 'name', name: a.name });
    layer = a.name;
  }
  return ok(`Re-tuned the ${type} layer "${layer}".`, {
    type,
    layer,
    edited: true,
    settings: codec.read(now),
  });
}

/**
 * Re-tune a color_temperature layer, a Curves layer in Photoshop (already picked and selected):
 * its red, green and blue curves are recomputed from the Kelvin pair and written in place, so the
 * layer keeps its mask, opacity and place in the stack.
 */
async function retuneTemperature(
  got: Extract<AdjustmentRead, { kind: 'adjustment' }>,
  a: Args,
  ctx: BindContext
) {
  if (a.to_kelvin === undefined) {
    throw new VerbError('Re-tuning a color_temperature layer needs to_kelvin.', 'bad_input', {
      fields: ['to_kelvin'],
    });
  }
  const from = Number(a.from_kelvin ?? 6500);
  const to = Number(a.to_kelvin);
  const codec = PS_ADJUSTMENT_CODECS.curves;
  const next = temperatureCurves(from, to).reduce(
    (s, { channel, points }) => codec.apply(s, { channel, points }),
    got.settings
  );
  const after = (await script(ctx, writeAdjustmentScript(got.cls, next))) as AdjustmentRead;
  if (after.kind !== 'adjustment') {
    throw new VerbError(`"${got.layer}" could not be read back after the change.`, 'edit_failed');
  }
  let layer = got.layer;
  if (typeof a.name === 'string' && a.name !== got.layer) {
    await must(ctx, 'ps_set_layer', { property: 'name', name: a.name });
    layer = a.name;
  }
  return ok(`Re-tuned the color_temperature layer "${layer}".`, {
    type: 'color_temperature',
    layer,
    edited: true,
    settings: { from_kelvin: from, to_kelvin: to },
  });
}

/**
 * Re-tune a color_temperature layer that is a Warming (85) or Cooling (82) Photo Filter (already
 * picked and selected): the filter and its density are worked out again from the Kelvin pair.
 */
async function retuneTemperatureFilter(
  got: Extract<AdjustmentRead, { kind: 'adjustment' }>,
  a: Args,
  ctx: BindContext
) {
  if (a.to_kelvin === undefined) {
    throw new VerbError('Re-tuning a color_temperature layer needs to_kelvin.', 'bad_input', {
      fields: ['to_kelvin'],
    });
  }
  const codec = PS_ADJUSTMENT_CODECS.photoFilter;
  // Only a Warming (85) or Cooling (82) filter stands for a temperature: re-tuning any other color
  // would replace it.
  const now = codec.read(got.settings) as { color?: string; density?: number };
  if (temperatureOfFilter(String(now.color ?? ''), Number(now.density ?? 0)) === undefined) {
    throw new VerbError(
      `"${got.layer}" is a Photo Filter in ${String(now.color)}, not a Warming (85) or Cooling (82) one, so re-tuning it as a color temperature would replace its color. Re-tune it with type photo_filter.`,
      'bad_input'
    );
  }
  const from = Number(a.from_kelvin ?? 6500);
  const to = Number(a.to_kelvin);
  const f = temperatureFilter(from, to);
  const next = codec.apply(got.settings, { color: f.color, density: f.density });
  const after = (await script(ctx, writeAdjustmentScript(got.cls, next))) as AdjustmentRead;
  if (after.kind !== 'adjustment') {
    throw new VerbError(`"${got.layer}" could not be read back after the change.`, 'edit_failed');
  }
  let layer = got.layer;
  if (typeof a.name === 'string' && a.name !== got.layer) {
    await must(ctx, 'ps_set_layer', { property: 'name', name: a.name });
    layer = a.name;
  }
  return ok(`Re-tuned the color_temperature layer "${layer}".`, {
    type: 'color_temperature',
    layer,
    edited: true,
    settings: { from_kelvin: from, to_kelvin: to, density: f.density },
    ...(f.clipped ? { note: 'The filter at full density is as far as it goes.' } : {}),
  });
}

/** Re-tune a Color Lookup layer (already picked and selected): load the new LUT by path. */
async function retuneColorLookup(
  got: Extract<AdjustmentRead, { kind: 'adjustment' }>,
  a: Args,
  ctx: BindContext
) {
  let now = got.settings;
  if (typeof a.lut === 'string' && a.lut !== readColorLookup(now).lut) {
    const after = (await script(ctx, colorLookupLoadScript(a.lut))) as AdjustmentRead;
    if (after.kind !== 'adjustment') {
      throw new VerbError(`"${got.layer}" could not be read back after the change.`, 'edit_failed');
    }
    now = after.settings;
  }
  let layer = got.layer;
  if (typeof a.name === 'string' && a.name !== got.layer) {
    await must(ctx, 'ps_set_layer', { property: 'name', name: a.name });
    layer = a.name;
  }
  return ok(`Re-tuned the color_lookup layer "${layer}".`, {
    type: 'color_lookup',
    layer,
    edited: true,
    settings: readColorLookup(now),
  });
}

const ADJUST_KEEP = 'editmamei-adjust-keep';

/**
 * Keep a copy of the selection: Photoshop drops it when an adjustment layer takes it as its mask,
 * and select promises it lasts until it changes.
 */
export const KEEP_SELECTION_FOR_ADJUSTMENT = `var doc=app.activeDocument;
try{doc.channels.getByName('${ADJUST_KEEP}').remove();}catch(e){}
if(!${HAS_SELECTION})return {kept:false};
var ch=doc.channels.add();ch.name='${ADJUST_KEEP}';doc.selection.store(ch);
doc.activeChannels=doc.componentChannels;return {kept:true};`;

export const RESTORE_SELECTION_AFTER_ADJUSTMENT = `var doc=app.activeDocument;var ch=null;
try{ch=doc.channels.getByName('${ADJUST_KEEP}');}catch(e){return {restored:false};}
doc.selection.load(ch);ch.remove();doc.activeChannels=doc.componentChannels;return {restored:true};`;

const adjustmentBase = (type: string): Binding => ({
  tool: 'ps_add_adjustment_layer',
  async run(a, ctx) {
    if (a.edit !== undefined) return editAdjustment(type, a, ctx);
    const kept = (await script(ctx, KEEP_SELECTION_FOR_ADJUSTMENT)) as
      { kept?: boolean } | undefined;
    try {
      return await addAdjustment(type, a, ctx);
    } finally {
      // The adjustment is made either way: a failed restore must not turn it into an error.
      if (kept?.kept) await script(ctx, RESTORE_SELECTION_AFTER_ADJUSTMENT).catch(() => undefined);
    }
  },
});

/** A new adjustment layer of `type`, masked by the selection when there is one. */
async function addAdjustment(type: string, a: Args, ctx: BindContext): Promise<ToolResult> {
  await targetLayer(ctx, a);
  const name = typeof a.name === 'string' ? a.name : undefined;
  const layerOf = (r: unknown) => (r as { layer?: string } | undefined)?.layer;
  if (type === 'curves') {
    const pts = curvePoints(a.points, PS_CURVE_POINTS);
    const r = await script(ctx, curvesScript(pts, String(a.channel ?? 'value'), name));
    return ok(`Added a Curves layer "${layerOf(r) ?? 'Curves'}".`, { type, layer: layerOf(r) });
  }
  if (type === 'levels') {
    if (Number(a.in_low ?? 0) >= Number(a.in_high ?? 255)) {
      throw new VerbError('in_low must stay below in_high.', 'bad_input');
    }
    const r = await script(ctx, levelsScript(a, String(a.channel ?? 'value'), name));
    return ok(`Added a Levels layer "${layerOf(r) ?? 'Levels'}".`, { type, layer: layerOf(r) });
  }
  if (type === 'color_temperature') {
    const from = Number(a.from_kelvin ?? 6500);
    const f = temperatureFilter(from, Number(a.to_kelvin));
    const r = await must(ctx, 'ps_add_adjustment_layer', {
      name: name ?? 'Color Temperature',
      type: 'photo_filter',
      pf_color_hex: f.color,
      pf_density: f.density,
      pf_preserve_luminosity: true,
    });
    const filter = f.color === WARMING_FILTER ? 'Warming Filter (85)' : 'Cooling Filter (82)';
    return withFields(r, {
      type,
      filter,
      density: f.density,
      ...(f.clipped ? { note: `${filter} at full density is as far as it goes.` } : {}),
    });
  }
  if (type === 'black_and_white' && a.tint !== undefined && a.tint !== 'none') {
    const r = await must(ctx, 'ps_add_adjustment_layer', adjustmentArgs(a));
    const codec = PS_ADJUSTMENT_CODECS.blackAndWhite;
    await script(ctx, writeAdjustmentScript(codec.cls, codec.apply(BW_BASE, a)));
    return r;
  }
  return ctx.invoke('ps_add_adjustment_layer', adjustmentArgs(a));
}

const ACTIVE_NAME = `return {name:app.activeDocument.activeLayer.name};`;

/** Move the active layer into the group `group`, at its top. */
async function moveActiveIntoGroup(ctx: BindContext, group: unknown) {
  const now = (await script(ctx, ACTIVE_NAME)) as { name?: string } | undefined;
  if (!now?.name) throw new VerbError("Couldn't read the new layer's name.", 'edit_failed');
  await must(ctx, 'ps_group', { op: 'add_layer', layer_name: now.name, group_name: group });
}

/** Whether the active layer is clipped, and the groups it is in, outermost first. */
const WHERE_ACTIVE = `var l=app.activeDocument.activeLayer,up=[];
for(var p=l.parent;p&&p.typename==='LayerSet';p=p.parent)up.unshift(p.name);
return {clipped:l.grouped===true,parent_path:up};`;

/**
 * A new adjustment, then where it goes and what masks it: mask_from_selection false drops the
 * selection first; invert_mask inverts the mask the selection made; group moves it into a group
 * (checked before the layer is made, so a wrong name leaves nothing behind); clip_to_below clips
 * it to the layer under it.
 */
const adjustment = (type: string): Binding => {
  const base = adjustmentBase(type);
  return {
    ...base,
    alsoTools: ['ps_select', 'ps_group', 'ps_clipping_mask'],
    async run(a, ctx) {
      if (a.edit !== undefined) return base.run(a, ctx);
      if (a.group !== undefined) await requireGroup(ctx, a.group);
      let selected = false;
      if (a.invert_mask === true) {
        selected = Boolean(
          ((await script(ctx, SELECTION_NOW)) as { selected?: boolean })?.selected
        );
      }
      if (a.mask_from_selection === false) await must(ctx, 'ps_select', { mode: 'none' });
      const r = await base.run(a, ctx);
      if (r.isError) return r;
      const inverted = a.invert_mask === true && selected;
      if (inverted) await script(ctx, INVERT_MASK);
      if (a.group !== undefined) await moveActiveIntoGroup(ctx, a.group);
      if (a.clip_to_below === true) await must(ctx, 'ps_clipping_mask', { op: 'create' });
      if (!inverted && a.group === undefined && a.clip_to_below !== true) return r;
      const now = (await script(ctx, WHERE_ACTIVE)) as
        { clipped?: boolean; parent_path?: string[] } | undefined;
      return restated(r, {
        ...(typeof now?.clipped === 'boolean' ? { clipped: now.clipped } : {}),
        ...(Array.isArray(now?.parent_path) ? { parent_path: now.parent_path } : {}),
        ...(inverted ? { mask_inverted: true } : {}),
      });
    },
  };
};

/** A Black & White layer's settings before a call's fields: Photoshop's default preset, no tint. */
const BW_BASE: PsDesc = {
  presetKind: { t: 'e', e: 'presetKindType', v: 'presetKindCustom' },
  red: { t: 'i', v: 40 },
  yellow: { t: 'i', v: 60 },
  grain: { t: 'i', v: 40 },
  cyan: { t: 'i', v: 60 },
  blue: { t: 'i', v: 20 },
  magenta: { t: 'i', v: 80 },
  useTint: { t: 'b', v: false },
  tintColor: {
    t: 'o',
    c: 'RGBColor',
    v: { red: { t: 'd', v: 225 }, grain: { t: 'd', v: 211 }, blue: { t: 'd', v: 179 } },
  },
};

// ── layer ───────────────────────────────────────────────────────────────────

/** Fill the active layer with gray level `v`, keeping any selection the person has. */
export function fillLayerScript(v: number): string {
  return `var doc=app.activeDocument;var keep=null;
if(${HAS_SELECTION}){try{keep=doc.channels.add();keep.name='editmamei-keep';doc.selection.store(keep);}catch(e){keep=null;}}
doc.activeChannels=doc.componentChannels;
doc.selection.selectAll();var col=new SolidColor();col.rgb.red=${v};col.rgb.green=${v};col.rgb.blue=${v};
doc.selection.fill(col);doc.selection.deselect();
if(keep){doc.selection.load(keep);keep.remove();doc.activeChannels=doc.componentChannels;}
return {filled:true};`;
}

/** A shared blend mode in Photoshop's name; GIMP's own modes are refused. */
function blend(mode: unknown): string {
  const m = BLEND[String(mode)];
  if (!m) {
    throw new VerbError(
      `Photoshop has no ${String(mode)} blend mode for a layer.`,
      'unsupported_field',
      { editor: E, fields: ['blend_mode'] }
    );
  }
  return m;
}

/** Set several properties on one layer, one ps_set_layer call each. */
async function setLayer(ctx: BindContext, a: Args, target: Args) {
  const sets: Args[] = [];
  // Showing a layer first lets the other changes land on it, and keeps a layer that is shown for
  // an edit from being hidden again after this call asked for it shown.
  if (a.visible === true) sets.push({ property: 'visibility', visible: true });
  if (a.opacity !== undefined || a.fill_opacity !== undefined) {
    sets.push({
      property: 'opacity',
      ...pick(a, 'opacity'),
      ...(a.fill_opacity !== undefined ? { fill_percent: a.fill_opacity } : {}),
    });
  }
  if (a.blend_mode === 'pass_through') {
    // Groups only, and only ps_group sets it.
    if (typeof target.layer_name !== 'string') {
      throw new VerbError('pass_through is for a group: name it in layer.', 'bad_input');
    }
    await must(ctx, 'ps_group', {
      op: 'set_blend_mode',
      name: target.layer_name,
      blend_mode: 'PASSTHROUGH',
    });
  } else if (a.blend_mode !== undefined)
    sets.push({ property: 'blend_mode', blend_mode: blend(a.blend_mode) });
  if (a.visible === false) sets.push({ property: 'visibility', visible: false });
  if (a.locked !== undefined) sets.push({ property: 'locked', locked: a.locked });
  let last = ok('Nothing to change.', {});
  for (const s of sets) {
    const set = () => must(ctx, 'ps_set_layer', { ...s, ...target });
    // Photoshop refuses an opacity or blend change on a hidden layer; a visibility change is the
    // person's own, so it is never retried. A named layer is shown by name: the tool puts the
    // layer that was active back after a refused set.
    const named = typeof target.layer_name === 'string' ? target.layer_name : undefined;
    last = await (s.property === 'visibility'
      ? set()
      : retryOnHiddenLayer(
          ctx,
          set,
          named === undefined ? undefined : () => targetLayer(ctx, { layer: named })
        ));
  }
  return last;
}

const layerOps: Record<string, Binding> = {
  create: bind(
    'ps_create_layer',
    async (a, ctx) => {
      refuseFields(E, 'layer create', a, ['op', 'name', 'fill', 'opacity', 'blend_mode']);
      // Checked before anything is made: a refused blend mode must not leave a new layer behind.
      if (a.blend_mode === 'pass_through') {
        throw new VerbError(
          'pass_through is for groups; a new layer can\u2019t take it.',
          'bad_input'
        );
      }
      if (a.blend_mode !== undefined) blend(a.blend_mode);
      const r = await must(ctx, 'ps_create_layer', pick(a, 'name'));
      if (a.fill === 'white' || a.fill === 'black') {
        await script(ctx, fillLayerScript(a.fill === 'white' ? 255 : 0));
      }
      await setLayer(ctx, a, {});
      return r;
    },
    { needs: ['ps_set_layer'] }
  ),
  duplicate: bind('ps_duplicate_layer', async (a, ctx) => {
    await targetLayer(ctx, a);
    return ctx.invoke('ps_duplicate_layer', a.name ? { new_name: a.name } : {});
  }),
  delete: bind(
    'ps_delete_layer',
    async (a, ctx) => {
      const r = await ctx.invoke('ps_delete_layer', a.layer ? { name: a.layer } : {});
      // ps_delete_layer refuses a group: a group goes with everything in it, as in GIMP.
      const text = (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join(' ');
      if (r.isError && typeof a.layer === 'string' && /is a group/.test(text)) {
        return ctx.invoke('ps_group', { op: 'delete', name: a.layer, confirm: true });
      }
      return r;
    },
    { alsoTools: ['ps_group'] }
  ),
  set: bind(
    'ps_set_layer',
    async (a, ctx) => {
      refuseFields(E, 'layer set', a, [
        'op',
        'layer',
        'name',
        'opacity',
        'fill_opacity',
        'blend_mode',
        'visible',
        'locked',
        'clipped',
      ]);
      const target: Args = typeof a.layer === 'string' ? { layer_name: a.layer } : {};
      let last = await setLayer(ctx, a, target);
      if (a.clipped !== undefined) {
        await targetLayer(ctx, a);
        last = await must(ctx, 'ps_clipping_mask', { op: a.clipped ? 'create' : 'release' });
      }
      // Renaming last, so the other changes still find the layer by its old name.
      if (a.name !== undefined)
        last = await must(ctx, 'ps_set_layer', { property: 'name', name: a.name, ...target });
      return last;
    },
    { needs: ['ps_clipping_mask'] }
  ),
  reorder: bind(
    'ps_move_layer_to_position',
    (a, ctx) => {
      const position = String(a.position);
      if (['above', 'below', 'inside'].includes(position) && typeof a.relative_to !== 'string') {
        throw new VerbError(
          position === 'inside'
            ? 'position inside needs relative_to: the group to go into.'
            : `position ${position} needs relative_to: the layer to go ${position}.`,
          'bad_input'
        );
      }
      if (position === 'inside') {
        if (typeof a.layer !== 'string') {
          throw new VerbError(
            'position inside needs layer: the layer to move, by name.',
            'bad_input'
          );
        }
        return ctx.invoke('ps_group', {
          op: 'add_layer',
          layer_name: a.layer,
          group_name: a.relative_to,
        });
      }
      return ctx.invoke('ps_move_layer_to_position', {
        position: position.toUpperCase(),
        ...(a.relative_to ? { target_layer_name: a.relative_to } : {}),
        ...(a.layer ? { layer_to_move: a.layer } : {}),
      });
    },
    { alsoTools: ['ps_group'] }
  ),
  merge_down: bind('ps_merge', async (a, ctx) => {
    await targetLayer(ctx, a);
    return ctx.invoke('ps_merge', { mode: 'down' });
  }),
  merge_visible: bind('ps_merge', (_a, ctx) => ctx.invoke('ps_merge', { mode: 'visible' })),
  stamp_visible: bind(
    'ps_merge',
    async (a, ctx) => {
      const stamped = await must(ctx, 'ps_merge', { mode: 'stamp' });
      // The stamp is the selected layer now, so the rename needs no target.
      if (typeof a.name !== 'string') return stamped;
      return must(ctx, 'ps_set_layer', { property: 'name', name: a.name });
    },
    { needs: ['ps_set_layer'] }
  ),
  flatten: bind('ps_merge', (a, ctx) => {
    if (a.discard_hidden === false) {
      throw new VerbError(
        'Photoshop always drops hidden layers when it flattens: leave out discard_hidden, or use GIMP.',
        'unsupported_field',
        { editor: E, fields: ['discard_hidden'] }
      );
    }
    return ctx.invoke('ps_merge', { mode: 'flatten' });
  }),
  group: bind('ps_group', async (a, ctx) => {
    if (a.group === undefined) {
      return ctx.invoke('ps_group', { op: 'create', ...pick(a, 'name', 'layers') });
    }
    if (typeof a.name !== 'string') {
      throw new VerbError('group needs name: the new group to move into it.', 'bad_input');
    }
    await requireGroup(ctx, a.group);
    return ctx.invoke('ps_group', {
      op: 'create',
      ...pick(a, 'name', 'layers'),
      parent_group: a.group,
    });
  }),
  ungroup: bind('ps_group', (a, ctx) =>
    ctx.invoke('ps_group', { op: 'ungroup', name: a.layer, confirm: true })
  ),
  rasterize: bind('ps_rasterize_layer', async (a, ctx) => {
    await targetLayer(ctx, a);
    return ctx.invoke('ps_rasterize_layer', {});
  }),
  copy_selection: bind(
    'ps_copy_to_new_layer',
    async (a, ctx) => {
      await targetLayer(ctx, a);
      if (a.group !== undefined) await requireGroup(ctx, a.group);
      const r = await ctx.invoke('ps_copy_to_new_layer', {});
      if (r.isError) return r;
      // The copy is the selected layer now, so the rename needs no target.
      const last =
        typeof a.name === 'string'
          ? await must(ctx, 'ps_set_layer', { property: 'name', name: a.name })
          : r;
      if (a.group !== undefined) await moveActiveIntoGroup(ctx, a.group);
      return last;
    },
    { needs: ['ps_set_layer'], alsoTools: ['ps_group'] }
  ),
};

// ── layer_mask ──────────────────────────────────────────────────────────────

/**
 * A new mask on the active layer, replacing any it had. Photoshop's own "add mask" only loads the
 * selection into an adjustment layer's built-in mask (and does nothing without a selection), so
 * the old mask is deleted first and the new one made explicitly.
 */
export function newMaskScript(source: string): string {
  return `${AM}
var lr=new ActionReference();lr.putEnumerated(c('Lyr '),c('Ordn'),c('Trgt'));
var had=false;try{had=executeActionGet(lr).getBoolean(t('hasUserMask'));}catch(e){}
var sel=${HAS_SELECTION};
var src=${JSON.stringify(source)};
if(src==='default')src=sel?'selection':'reveal_all';
if(src==='selection'&&!sel)throw new Error('Nothing is selected to make a mask from. select first, or use source reveal_all or hide_all.');
if(had){var dr=new ActionReference();dr.putEnumerated(c('Chnl'),c('Chnl'),c('Msk '));var dd=new ActionDescriptor();dd.putReference(c('null'),dr);executeAction(c('Dlt '),dd,DialogModes.NO);}
var u={selection:'RvlS',reveal_all:'RvlA',hide_all:'HdAl'}[src];
if(!u)throw new Error('Unknown mask source '+src+'.');
var d=new ActionDescriptor();d.putClass(c('Nw  '),c('Chnl'));
var r=new ActionReference();r.putEnumerated(c('Chnl'),c('Chnl'),c('Msk '));d.putReference(c('At  '),r);
d.putEnumerated(c('Usng'),c('UsrM'),c(u));executeAction(c('Mk  '),d,DialogModes.NO);
var kept=false;
if(src==='selection'){try{var sd=new ActionDescriptor();var sr=new ActionReference();sr.putProperty(c('Chnl'),c('fsel'));sd.putReference(c('null'),sr);
var mr=new ActionReference();mr.putEnumerated(c('Chnl'),c('Chnl'),c('Msk '));sd.putReference(c('T   '),mr);
executeAction(c('setd'),sd,DialogModes.NO);kept=true;}catch(e){}}
${TARGET_PIXELS_BODY}
return {source:src,replaced:had,layer:app.activeDocument.activeLayer.name,selection_kept:kept};`;
}

const DOC_SIZE = `return {width:app.activeDocument.width.as('px'),height:app.activeDocument.height.as('px')};`;

/** A from/to gradient along one axis, as ps_layer_mask's side and fractions. */
export function gradientArgs(
  from: number[],
  to: number[],
  size: { width: number; height: number }
): Args {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  const along = horizontal ? Math.abs(dx) : Math.abs(dy);
  const across = horizontal ? Math.abs(dy) : Math.abs(dx);
  if (along === 0) throw new VerbError('from and to must differ.', 'bad_input');
  if (across > along * 0.02) {
    throw new VerbError(
      'Photoshop makes a gradient mask along one row or one column: give from and to the same y (left to right) or the same x (top to bottom).',
      'unsupported_field',
      { editor: E, fields: ['from', 'to'] }
    );
  }
  const extent = horizontal ? size.width : size.height;
  const a = horizontal ? from[0] : from[1];
  const b = horizontal ? to[0] : to[1];
  const forward = b > a;
  const fadeTo = horizontal ? (forward ? 'right' : 'left') : forward ? 'bottom' : 'top';
  const frac = (v: number) =>
    Math.min(1, Math.max(0, forward ? v / extent : (extent - v) / extent));
  return { op: 'gradient', fade_to: fadeTo, start: frac(a), end: frac(b), extent: 'canvas' };
}

async function pixelMask(a: Args, ctx: BindContext) {
  const r = (await script(ctx, newMaskScript(String(a.source ?? 'default')))) as Args;
  return ok(
    `Made a new ${String(r?.source ?? '')} mask on "${String(r?.layer ?? 'the layer')}".` +
      (r?.selection_kept === true ? ' The selection is still active.' : ''),
    r ?? {}
  );
}

const VECTOR_SOURCE: Record<string, string> = {
  path: 'from_current_path',
  reveal_all: 'reveal_all',
  hide_all: 'hide_all',
};

const maskOps: Record<string, Binding> = {
  create: bind(
    'ps_layer_mask',
    async (a, ctx) => {
      await targetLayer(ctx, a);
      if (a.kind === 'vector') {
        const source = VECTOR_SOURCE[String(a.source ?? 'path')];
        if (!source) {
          throw new VerbError(
            'A vector mask comes from source path (the current path), reveal_all or hide_all.',
            'bad_input'
          );
        }
        return ctx.invoke('ps_vector_mask', { op: 'add', source });
      }
      if (a.source === 'path') {
        throw new VerbError('source path makes a vector mask: add kind vector.', 'bad_input');
      }
      return pixelMask(a, ctx);
    },
    { alsoTools: ['ps_vector_mask'] }
  ),
  invert: bind('ps_layer_mask', async (a, ctx) => {
    await targetLayer(ctx, a);
    await script(ctx, INVERT_MASK);
    return ok('Inverted the layer mask.', { inverted: true });
  }),
  delete: bind(
    'ps_layer_mask',
    async (a, ctx) => {
      await targetLayer(ctx, a);
      if (a.kind === 'vector') return ctx.invoke('ps_vector_mask', { op: 'delete' });
      return ctx.invoke('ps_layer_mask', { op: 'delete' });
    },
    { alsoTools: ['ps_vector_mask'] }
  ),
  set: bind('ps_vector_mask', async (a, ctx) => {
    if (a.kind !== 'vector') {
      throw new VerbError(
        'Photoshop turns and links only vector masks here for now: use kind vector.',
        'unsupported_field',
        { editor: E, fields: ['kind'] }
      );
    }
    if (a.enabled === undefined && a.linked === undefined) {
      throw new VerbError('Give enabled, linked, or both.', 'bad_input');
    }
    await targetLayer(ctx, a);
    if (a.enabled !== undefined) {
      await must(ctx, 'ps_vector_mask', { op: a.enabled ? 'enable' : 'disable' });
    }
    if (a.linked !== undefined) {
      await must(ctx, 'ps_vector_mask', { op: a.linked ? 'link' : 'unlink' });
    }
    const said = [
      a.enabled === undefined ? '' : a.enabled ? 'on' : 'off',
      a.linked === undefined ? '' : a.linked ? 'linked' : 'unlinked',
    ].filter(Boolean);
    return ok(`Turned the vector mask ${said.join(' and ')}.`, {
      kind: 'vector',
      ...(a.enabled === undefined ? {} : { enabled: a.enabled }),
      ...(a.linked === undefined ? {} : { linked: a.linked }),
    });
  }),
  apply: bind('ps_layer_mask', async (a, ctx) => {
    await targetLayer(ctx, a);
    return ctx.invoke('ps_layer_mask', { op: 'apply' });
  }),
  gradient: bind('ps_layer_mask', async (a, ctx) => {
    const round = ['center', 'radius_px'].filter((k) => a[k] !== undefined);
    if (round.length) {
      throw new VerbError(
        "A round gradient mask isn't available through Editmamei in Photoshop yet: use from and to, or the fade form.",
        'unsupported_field',
        { editor: E, fields: round }
      );
    }
    await targetLayer(ctx, a);
    let r: ToolResult;
    if (a.from === undefined) {
      // The fade form is ps_layer_mask's own: a side, and fractions of the layer or the canvas.
      r = await ctx.invoke('ps_layer_mask', {
        op: 'gradient',
        ...pick(a, 'fade_to'),
        ...(a.fade_start !== undefined ? { start: a.fade_start } : {}),
        ...(a.fade_end !== undefined ? { end: a.fade_end } : {}),
        ...(a.fade_extent !== undefined ? { extent: a.fade_extent } : {}),
      });
    } else {
      const size = (await script(ctx, DOC_SIZE)) as { width: number; height: number } | undefined;
      if (!size?.width || !size.height) {
        throw new VerbError("Couldn't read the document size.", 'edit_failed');
      }
      r = await ctx.invoke(
        'ps_layer_mask',
        gradientArgs(a.from as number[], a.to as number[], size)
      );
    }
    // The gradient is drawn into the mask, which stays targeted: the next edit belongs on pixels.
    if (!r.isError) await script(ctx, TARGET_PIXELS);
    return r;
  }),
};

// ── export_photo ────────────────────────────────────────────────────────────

const exportPhoto = bind(
  'ps_export',
  async (a, ctx) => {
    const path = String(a.file_path);
    const ext = extOf(path);
    if (ext === 'psd') {
      refuseFields(E, 'export_photo .psd', a, [
        'file_path',
        'overwrite',
        'maximize_compatibility',
        'keep_scene_channels',
      ]);
      return ctx.invoke('ps_save_psd', {
        output_path: path,
        ...pick(a, 'overwrite', 'maximize_compatibility', 'keep_scene_channels'),
        // The open photo may be the person's own, and a copy of it is no reason to change it.
        ...(remoteDocuments() ? { keep_scene_channels: true } : {}),
      });
    }
    const format = ext === 'jpg' || ext === 'jpeg' ? 'jpeg' : ext;
    if (!['jpeg', 'png', 'pdf'].includes(format)) {
      throw new VerbError(
        `Photoshop writes .jpg, .png, .pdf and .psd here, not .${ext}.`,
        'unsupported_field',
        { editor: E, fields: ['file_path'] }
      );
    }
    const allowed = ['file_path', 'overwrite', 'long_edge_px', 'color_profile', 'ppi'];
    if (format !== 'png') allowed.push('quality');
    if (format === 'png') allowed.push('transparent', 'png_compression');
    refuseFields(E, `export_photo .${ext}`, a, allowed);
    return ctx.invoke('ps_export', {
      format,
      output_path: path,
      ...pick(a, 'quality', 'overwrite', 'long_edge_px', 'ppi'),
      ...(a.color_profile !== undefined ? { convert_to_srgb: a.color_profile === 'srgb' } : {}),
      ...(a.transparent !== undefined ? { transparent_background: a.transparent } : {}),
      ...(a.png_compression !== undefined ? { compression: a.png_compression } : {}),
    });
  },
  { alsoTools: ['ps_save_psd'], needs: ['ps_save_psd'] }
);

// ── history ─────────────────────────────────────────────────────────────────

const NOTHING_TO_UNDO =
  "There's no verb call of yours to undo here: nothing was done yet, or the history changed outside these calls (by hand, or through a script). inspect what=history shows Photoshop's own history; checkpoint and restore are the sure way back.";

async function stepHistory(direction: 'undo' | 'redo', a: Args, ctx: BindContext) {
  const doc = ctx.doc;
  if (!doc) throw new VerbError('No Photoshop document.', 'no_document');
  // Read first: another call's record may come in while this waits.
  const now = await readHistory(ctx);
  const h = trackedHistory(doc);
  const asked = Number(a.steps ?? 1);
  const stack = direction === 'undo' ? h?.undo : h?.redo;
  if (!h || !stack || stack.length === 0) {
    throw new VerbError(
      direction === 'undo' ? NOTHING_TO_UNDO : 'Nothing undone here to redo.',
      'bad_input'
    );
  }
  if (!sameHistory(h.last, now)) {
    forgetTrackedHistory(doc);
    throw new VerbError(NOTHING_TO_UNDO, 'bad_input');
  }
  if (ctx.undoableIs !== undefined && h.undo.length !== ctx.undoableIs) {
    throw new VerbError(ANOTHER_SINCE, 'bad_input');
  }
  const n = Math.min(asked, stack.length);
  const calls = stack.splice(stack.length - n, n);
  const states = calls.reduce((s, c) => s + c, 0);
  if (states > 0) await must(ctx, direction === 'undo' ? 'ps_undo' : 'ps_redo', { steps: states });
  (direction === 'undo' ? h.redo : h.undo).push(...calls.reverse());
  h.last = await readHistory(ctx);
  setTrackedHistory(doc, h);
  const verb = direction === 'undo' ? 'Undid' : 'Redid';
  return ok(
    `${verb} ${n} verb call${n === 1 ? '' : 's'} (${states} history state${states === 1 ? '' : 's'}).${allThereWas(asked, n)}`,
    {
      calls: n,
      history_states: states,
      can_undo: h.undo.length,
      can_redo: h.redo.length,
    }
  );
}

/** A checkpoint script that found no snapshot by that name: refuse, naming where to look. */
function noCheckpoint(result: unknown, id: unknown): void {
  if ((result as { missing?: boolean } | null)?.missing) {
    throw new VerbError(
      `No checkpoint ${String(id)} in this document. Checkpoints last while the document is open; inspect what=history lists them.`,
      'bad_input'
    );
  }
}

const historyOps: Record<string, Binding> = {
  undo: bind('ps_undo', (a, ctx) => stepHistory('undo', a, ctx)),
  redo: bind('ps_redo', (a, ctx) => stepHistory('redo', a, ctx)),
  checkpoint: bind('ps_undo', async (_a, ctx) => {
    const id = `editmamei-${Date.now().toString(36)}`;
    await script(ctx, snapshotScript(id));
    return ok(`Saved checkpoint ${id} (a History snapshot; it lasts while the document is open).`, {
      checkpoint_id: id,
    });
  }),
  restore: bind('ps_undo', async (a, ctx) => {
    noCheckpoint(await script(ctx, restoreScript(String(a.checkpoint_id))), a.checkpoint_id);
    // Back at a snapshot: the calls after it are gone from the history.
    if (ctx.doc) forgetTrackedHistory(ctx.doc);
    return ok(`Restored checkpoint ${String(a.checkpoint_id)}.`, { restored: a.checkpoint_id });
  }),
  delete: bind('ps_undo', async (a, ctx) => {
    const gone = await script(ctx, deleteSnapshotScript(String(a.checkpoint_id)));
    noCheckpoint(gone, a.checkpoint_id);
    if ((gone as { current?: boolean } | null)?.current) {
      throw new VerbError(
        `The photo stands at checkpoint ${String(a.checkpoint_id)} now, and deleting it would throw the work away. Delete it after the next edit, or leave it: it goes when the document is closed.`,
        'bad_input'
      );
    }
    return ok(`Deleted checkpoint ${String(a.checkpoint_id)}.`, { deleted: a.checkpoint_id });
  }),
};

// ── the rest ────────────────────────────────────────────────────────────────

/** Two paths name the same file. */
export function samePath(a: string, b: string): boolean {
  const n = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return n(a) === n(b);
}

/**
 * Raw files this session opened as smart object documents, by file: the document's id and name.
 * Photoshop reuses ids after a restart, so a match needs both, and a stale entry is dropped.
 */
const RAW_DOCS = new Map<string, { id: number; name: string }>();

type ListedDoc = { id: number; name: string; path?: string | null };

/** The open document open_photo made from a raw file this session, if it is still open. */
export function rawDocumentOf(path: string, docs: readonly ListedDoc[]): number | undefined {
  const entry = [...RAW_DOCS].find(([file]) => samePath(file, path));
  if (!entry) return undefined;
  const [file, known] = entry;
  const live = docs.find((d) => d.id === known.id && d.name === known.name && !d.path);
  if (!live) RAW_DOCS.delete(file);
  return live?.id;
}

/** Whether open_photo made a raw document from this file this session (it may be closed since). */
export function rememberedRaw(path: string): boolean {
  return [...RAW_DOCS.keys()].some((file) => samePath(file, path));
}

/** Opening a file that is open already gives that document: refused when it is one that is left out of Remote control. */
function refuseLeftOut(id: number): void {
  const remote = remoteDocuments();
  if (remote && !remote.all && !remote.isOurs(id)) {
    throw new VerbError(
      'That photo is already open in Photoshop on this computer, and photos that were open before are left out of Remote control.',
      'edit_failed',
      { editor: E }
    );
  }
}

/** Forget every raw document (tests). */
export function forgetRawDocuments(): void {
  RAW_DOCS.clear();
}

/**
 * A file path checked as local and absolute, with ~ expanded. A Windows path (a drive letter)
 * gets forward slashes; any other keeps its backslashes, which are part of a name there.
 */
export function rawFilePath(value: unknown): string {
  const path = requireLocalPath('file_path', value);
  return /^[A-Za-z]:[\\/]/.test(path) ? path.replace(/\\/g, '/') : path;
}

/** A camera raw file whose develop settings Camera Raw reads from an .xmp sidecar. */
export function isRawPath(path: string): boolean {
  return (SIDECAR_DEVELOPABLE_EXTENSIONS as readonly string[]).includes(extOf(path));
}

/**
 * Open a raw file as one raw smart object at bits per channel, with no dialog: Camera Raw
 * develops it from its sidecar, and the layer keeps the raw for later development.
 */
export function openRawScript(path: string, bits: 8 | 16): string {
  return `var o=new CameraRAWOpenOptions();o.bitsPerChannel=BitsPerChannelType.${bits === 16 ? 'SIXTEEN' : 'EIGHT'};
var was=app.displayDialogs;app.displayDialogs=DialogModes.NO;var d;
try{d=app.open(new File(${js(path)}),o,true);}finally{app.displayDialogs=was;}
return {id:d.id,name:d.name,layer:d.activeLayer.name,smart:__kindOf(d.activeLayer)===LayerKind.SMARTOBJECT};`;
}

/**
 * Luminance noise reduction and sharpening edge masking by ISO: none at base ISO, then 10 more
 * per stop from ISO 800. Without an ISO (CR3, RAF and other non-TIFF raws) only Camera Raw's
 * own color noise reduction applies.
 */
const NOISE_BY_ISO: readonly (readonly [number, number, number])[] = [
  [400, 0, 10],
  [800, 10, 20],
  [1600, 20, 30],
  [3200, 30, 40],
  [6400, 40, 50],
  [Infinity, 50, 60],
];

/**
 * The starting pass for a raw with no settings yet: Camera Raw's own Auto for the tone, the lens
 * profile Camera Raw finds for the lens, capture sharpening (Camera Raw's raw defaults, written
 * out), and noise reduction for the ISO.
 */
export function startingPass(iso: number | undefined): {
  groups: Args;
  summary: Args;
} {
  const [, luminance, masking] =
    iso === undefined ? [0, 0, 10] : NOISE_BY_ISO.find(([upTo]) => iso <= upTo)!;
  const detail = {
    sharpness: 40,
    sharpen_radius: 1,
    sharpen_detail: 25,
    sharpen_masking: masking,
    luminance_noise_reduction: luminance,
    color_noise_reduction: 25,
  };
  return {
    groups: { auto: { auto_tone: true }, lens: { lens_profile_enable: 1 }, detail },
    summary: {
      auto_tone: true,
      lens_profile: true,
      sharpening: { amount: 40, radius: 1, detail: 25, masking },
      noise_reduction: { luminance, color: 25 },
      ...(iso === undefined ? { iso: 'unknown' } : { iso }),
    },
  };
}

/** The open document that is this raw file. A raw smart object has no file path of its own: the session remembers its raw. */
function openRawDocument(path: string, docs: readonly ListedDoc[]): ToolResult | undefined {
  const known = rawDocumentOf(path, docs);
  const already =
    docs.find((d) => d.path && samePath(d.path, path)) ?? docs.find((d) => d.id === known);
  if (!already) return undefined;
  refuseLeftOut(already.id);
  return ok(`${already.name} is already open.`, {
    document: `ps:${already.id}`,
    document_name: already.name,
    already_open: true,
  });
}

/** The folder of a raw's copy. One that Photoshop was still reading stays, and goes when a raw is opened a day later. */
const RAW_COPY = 'editmamei-raw-';

/**
 * The raw default: keep the sidecar's settings, or write a starting pass into a new one when the
 * file has none (a new .xmp beside it, never over another file's), then open the raw as a 16-bit
 * raw smart object. A file already open returns its document.
 *
 * `settings`: ps_develop_raw adjust args (develop open_raw's own settings) merged into the sidecar
 * after the starting pass, so they sit on top of it. The merge keeps every other value.
 */
export async function openRaw(
  a: Record<string, unknown>,
  ctx: BindContext,
  settings?: Record<string, unknown>
): Promise<ToolResult> {
  const path = rawFilePath(a.file_path);
  const list = sc(await must(ctx, 'ps_document', { op: 'list' }));
  const docs = (list.documents as ListedDoc[]) ?? [];
  const already = openRawDocument(path, docs);
  if (already) return already;
  if (!isRemote()) return developRaw(a, ctx, path, path, settings);
  // Nothing is written beside a photo from another device: the settings go beside a copy. The smart object holds the raw
  // itself, so the copy is not needed once it is open.
  await removeOldTempDirs(RAW_COPY, 24 * 60 * 60 * 1000);
  const dir = await TempDir.create(RAW_COPY);
  let reading = false;
  try {
    const copy = dir.path(basename(path));
    await copyFile(path, copy);
    const settingsFile = await resolveSidecarPath(path);
    await copyFile(settingsFile, dir.path(basename(settingsFile))).catch((e: unknown) => {
      if ((e as { code?: string }).code !== 'ENOENT') throw e;
    });
    return await developRaw(a, ctx, path, rawFilePath(copy), settings);
  } catch (e) {
    // Photoshop goes on opening it after the time for the call is up.
    reading = e instanceof Error && isScriptTimeoutMessage(e.message);
    throw e;
  } finally {
    if (!reading) await dir.cleanup();
  }
}

/** `source`: the raw as the person knows it. `path`: the file that is developed and opened, the same one or a copy. */
async function developRaw(
  a: Record<string, unknown>,
  ctx: BindContext,
  source: string,
  path: string,
  settings?: Record<string, unknown>
): Promise<ToolResult> {
  const read = await ctx.invoke('ps_develop_raw', { mode: 'read', file_path: path });
  if (read.isError) return read;
  // ps_develop_raw read warns when no sidecar exists. One that exists is someone's work: kept.
  const hasSidecar = sc(read).warning === undefined;
  let used: string;
  let note: string | undefined;
  let pass: Args | undefined;
  if (hasSidecar) {
    used = 'its sidecar';
  } else {
    const start = startingPass(await readRawIso(path));
    const wrote = await ctx.invoke('ps_develop_raw', {
      mode: 'adjust',
      file_path: path,
      ...start.groups,
      open_after: false,
    });
    if (wrote.isError) {
      used = 'Camera Raw defaults';
      note = 'A sidecar could not be written beside it, so the starting pass was not applied.';
    } else {
      used =
        `a starting pass${source === path ? ' saved in a new sidecar' : ''}: Camera Raw Auto, the lens profile, capture sharpening` +
        (typeof start.summary.iso === 'number'
          ? ` and noise reduction for ISO ${start.summary.iso}`
          : ' and color noise reduction (the ISO could not be read)');
      pass = start.summary;
    }
  }
  if (settings) {
    const w = await ctx.invoke('ps_develop_raw', {
      ...settings,
      file_path: path,
      open_after: false,
    });
    if (w.isError) return w;
    used += ', with the settings asked for on top';
  }
  const bits = a.bit_depth === 8 ? 8 : 16;
  const got = (await script(ctx, openRawScript(path, bits))) as
    { id?: number; name?: string; layer?: string; smart?: boolean } | undefined;
  if (typeof got?.id !== 'number' || typeof got.name !== 'string') {
    throw new VerbError(
      "Photoshop didn't report the document it opened. inspect what=documents lists them.",
      'edit_failed'
    );
  }
  if (got.smart) RAW_DOCS.set(source, { id: got.id, name: got.name });
  return ok(
    `Opened ${got.name} as a ${bits}-bit ${got.smart ? 'raw smart object' : 'layer'}, developed with ${used}.` +
      (note ? ` ${note}` : ''),
    {
      document: `ps:${got.id}`,
      document_name: got.name,
      raw: {
        smart_object: got.smart === true,
        bit_depth: bits,
        settings: used,
        layer: got.layer,
        ...(pass ? { starting_pass: pass } : {}),
      },
      ...(note ? { note } : {}),
    }
  );
}

export const photoshopCore: AdapterBindings = {
  open_photo: {
    default: bind(
      'ps_open_document',
      async (a, ctx) => {
        if (a.bit_depth === 32) {
          throw new VerbError(
            'Photoshop opens raw files at 8 or 16 bits: use bit_depth 8 or 16.',
            'unsupported_field',
            { editor: E, fields: ['bit_depth'] }
          );
        }
        if (
          isRawPath(String(a.file_path)) &&
          a.raw_setup !== false &&
          a.suppress_dialogs !== false &&
          ctx.has('ps_develop_raw')
        ) {
          return withCameraRawReport(await openRaw(a, ctx));
        }
        if (a.raw_setup === false && rememberedRaw(String(a.file_path))) {
          const docs = sc(await must(ctx, 'ps_document', { op: 'list' })).documents;
          const already = openRawDocument(String(a.file_path), (docs as ListedDoc[]) ?? []);
          if (already) return already;
        }
        const before = remoteDocuments()
          ? ((sc(await must(ctx, 'ps_document', { op: 'list' })).documents as ListedDoc[]) ?? [])
          : undefined;
        const same = before?.find((d) => d.path && samePath(d.path, String(a.file_path)));
        if (same) refuseLeftOut(same.id);
        const r = await ctx.invoke(
          'ps_open_document',
          pick(a, 'file_path', 'bit_depth', 'suppress_dialogs')
        );
        if (r.isError) return r;
        // ps_open_document names the document but gives no id: find it by its file.
        const list = sc(await must(ctx, 'ps_document', { op: 'list' }));
        const docs =
          (list.documents as { id: number; name: string; path?: string; active: boolean }[]) ?? [];
        const added = before ? docs.filter((d) => !before.some((b) => b.id === d.id)) : [];
        const opened =
          docs.find((d) => d.path && samePath(d.path, String(a.file_path))) ??
          docs.find((d) => d.active && d.name === sc(r).document_name) ??
          (added.length === 1 ? added[0] : undefined);
        if (!opened) {
          return withFields(r, {
            document_note:
              'Opened, but its document id is unclear. inspect what=documents lists them.',
          });
        }
        // Not every way of opening says that the file was open already.
        const known =
          before && (sc(r).already_open === true || before.some((b) => b.id === opened.id));
        if (known) refuseLeftOut(opened.id);
        return withFields(r, {
          document: `ps:${opened.id}`,
          ...(known ? { already_open: true } : {}),
        });
      },
      { needs: ['ps_document'] }
    ),
  },
  close_photo: {
    default: bind('ps_close_document', async (a, ctx) => {
      const r = await ctx.invoke('ps_close_document', {
        ...(ctx.doc ? { id: Number(ctx.doc.id) } : {}),
        ...pick(a, 'save', 'overwrite'),
      });
      if (!remoteDocuments() || !r.structuredContent) return r;
      // Read after the close, so it is about whichever document is active now.
      const { context: _, ...rest } = r.structuredContent as Record<string, unknown>;
      return { ...r, structuredContent: rest };
    }),
  },
  inspect: {
    document: bind('ps_inspect', (_a, ctx) =>
      ctx.invoke('ps_inspect', { what: 'metadata', sections: ['document'] })
    ),
    layers: bind('ps_inspect', (_a, ctx) => ctx.invoke('ps_inspect', { what: 'layer_tree' })),
    history: bind('ps_inspect', (_a, ctx) => ctx.invoke('ps_inspect', { what: 'history' })),
    selection: bind('ps_inspect', (_a, ctx) =>
      ctx.executeScript ? readSelection(ctx) : ctx.invoke('ps_inspect', { what: 'selection_info' })
    ),
    metadata: bind('ps_inspect', (a, ctx) =>
      ctx.invoke('ps_inspect', { what: 'metadata', ...pick(a, 'sections') })
    ),
    smart_object: bind('ps_inspect', (_a, ctx) =>
      ctx.invoke('ps_inspect', { what: 'smart_object' })
    ),
    layer: bind('ps_inspect', async (a, ctx) => {
      const got = await readPsLayer(ctx, a.layer);
      const d = describePsLayer(got);
      return ok(`Layer "${got.name}": ${String(d.kind)}.`, d);
    }),
    fonts: bind('ps_inspect', (a, ctx) =>
      ctx.invoke('ps_inspect', { what: 'fonts', ...pick(a, 'filter') })
    ),
  },
  preview: {
    default: bind('ps_get_preview', (a, ctx) =>
      ctx.invoke('ps_get_preview', {
        ...(a.max_px !== undefined ? { max_dimension: a.max_px } : {}),
        ...(a.region !== undefined ? { region: ltrb(a.region) } : {}),
        // The verb's 1-100 onto Photoshop's own 1-12 JPEG scale.
        ...(a.quality !== undefined
          ? { quality: Math.min(12, Math.max(1, Math.round((Number(a.quality) * 12) / 100))) }
          : {}),
        ...pick(a, 'annotations'),
      })
    ),
  },
  select: Object.fromEntries(
    Object.entries<Binding>({
      all: selectBasic,
      none: selectBasic,
      invert: selectBasic,
      rectangle: selectBasic,
      ellipse: selectBasic,
      polygon: selectBasic,
      color_range: selectBasic,
      luminance_range: selectBasic,
      magic_wand: selectBasic,
      skin_tones: selectBasic,
      focus_area: selectBasic,
      out_of_gamut: selectBasic,
      subject: selectAi('ps_select_subject'),
      sky: selectSky,
      object: selectObject,
      layer_pixels: selectLayerPixels,
      // The object finder locates the thing by label; Photoshop's Object Selection cuts it.
      named_object: {
        tool: 'ps_detect',
        needs: ['ps_detect'],
        run: (a, ctx) => selectNamedObject(a, ctx),
      },
    }).map(([m, b]) => [m, withInvert(b)])
  ),
  add_adjustment: Object.fromEntries(ADJUSTMENT_TYPES.map((t) => [t, adjustment(t)])),
  layer: layerOps,
  layer_mask: maskOps,
  export_photo: { default: exportPhoto },
  history: historyOps,
};

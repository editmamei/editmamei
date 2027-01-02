/**
 * The document family in Photoshop. A new canvas, a resize with a chosen method and a canvas size
 * run small DOM scripts, because ps_create_document has no name, fill or bit depth,
 * ps_resize_image always resamples bicubic, and Photoshop had no canvas-size tool. Every result
 * gives the document's size afterwards; new_canvas gives its document id, so the next call goes
 * to the new canvas and not the photo before it.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { openNewHelper } from '../../../api/extendscript/_helpers.js';
import { HAS_SELECTION, script } from '../../adapters/photoshop-lib.js';
import { ok, sc, withFields } from '../../adapters/util.js';
import {
  aspectFrame,
  checkConvert,
  checkCropForm,
  checkCropRegion,
  checkResize,
  parseAspect,
  type Box,
} from './shared.js';
import { platformOf, platformReport, platformScale, scaleAfterCrop } from './platforms.js';

const E = 'photoshop' as const;

type Args = Record<string, unknown>;
type Region = { x: number; y: number; width: number; height: number };

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

const SIZE = `var d=app.activeDocument;return {width:d.width.as('px'),height:d.height.as('px')};`;

/** The document's size, added to a tool's result. Never fails the call. */
async function withSize(ctx: BindContext, r: Awaited<ReturnType<Binding['run']>>) {
  if (r.isError) return r;
  try {
    const s = (await script(ctx, SIZE)) as { width?: number; height?: number } | undefined;
    return withFields(r, { width: s?.width, height: s?.height });
  } catch {
    return r;
  }
}

// ── new_canvas ──────────────────────────────────────────────────────────────

const NEW_MODE: Record<string, string> = {
  rgb: 'RGB',
  grayscale: 'GRAYSCALE',
  cmyk: 'CMYK',
  lab: 'LAB',
};

const BITS: Record<number, string> = { 8: 'EIGHT', 16: 'SIXTEEN', 32: 'THIRTYTWO' };

/** A new document at ppi (default 72); a fill other than white or transparent is painted after. */
export function newCanvasScript(a: Args): string {
  const fill = String(a.fill ?? '#ffffff').toLowerCase();
  const transparent = fill === 'transparent';
  const paint = !transparent && fill !== '#ffffff' ? fill.slice(1) : undefined;
  const name = typeof a.name === 'string' ? JSON.stringify(a.name) : 'undefined';
  return `${openNewHelper}var d=__openNew(function(){return app.documents.add(UnitValue(${Number(a.width)},'px'),UnitValue(${Number(a.height)},'px'),${Number(a.ppi ?? 72)},${name},NewDocumentMode.${NEW_MODE[String(a.color_mode ?? 'rgb')]},DocumentFill.${transparent ? 'TRANSPARENT' : 'WHITE'},1,BitsPerChannelType.${BITS[Number(a.bit_depth ?? 8)]});});
${paint ? `var col=new SolidColor();col.rgb.hexValue=${JSON.stringify(paint)};d.selection.selectAll();d.selection.fill(col);d.selection.deselect();` : ''}
return {id:d.id,name:d.name,width:d.width.as('px'),height:d.height.as('px')};`;
}

const newCanvas = bind('ps_create_document', async (a, ctx) => {
  if (a.bit_depth === 32 && ['cmyk', 'lab'].includes(String(a.color_mode))) {
    throw new VerbError(
      'Photoshop takes 32 bits per channel for rgb and grayscale only.',
      'unsupported_field',
      {
        editor: E,
        fields: ['bit_depth'],
      }
    );
  }
  const r = (await script(ctx, newCanvasScript(a))) as
    { id?: number; name?: string; width?: number; height?: number } | undefined;
  if (typeof r?.id !== 'number') {
    return ok('Made a new canvas, but Photoshop gave no id. inspect what=documents lists them.', {
      document_note: 'Its document id is unclear.',
    });
  }
  return ok(`Made a new ${r.width} x ${r.height} canvas "${r.name}" (ps:${r.id}).`, {
    document: `ps:${r.id}`,
    name: r.name,
    width: r.width,
    height: r.height,
  });
});

// ── crop ────────────────────────────────────────────────────────────────────

const crop = bind('ps_crop_document', async (a, ctx) => {
  checkCropForm(a);
  const platform = a.platform !== undefined ? platformOf(a.platform) : undefined;
  const framed = a.aspect !== undefined || platform !== undefined;
  let r = a.region as Region;
  if (framed) {
    const ratio = platform ? platform.aspect : parseAspect(a.aspect);
    const size = (await script(ctx, SIZE)) as { width?: number; height?: number } | undefined;
    if (!size?.width || !size.height) {
      throw new VerbError(
        `Couldn't read the document size for ${platform ? 'platform' : 'aspect'}.`,
        'edit_failed'
      );
    }
    r = aspectFrame({ width: size.width, height: size.height }, ratio, a.keep as Box[]);
  }
  checkCropRegion(r);
  const res = await ctx.invoke('ps_crop_document', {
    left: Math.round(r.x),
    top: Math.round(r.y),
    right: Math.round(r.x + r.width),
    bottom: Math.round(r.y + r.height),
  });
  if (res.isError) return res;
  const s = sc(res);
  if (platform) {
    let final = { width: r.width, height: r.height };
    const to = platformScale(final, platform);
    if (to) {
      const got = (await scaleAfterCrop(r, to, () => script(ctx, resizeScript(to)))) as
        { width?: number; height?: number } | undefined;
      final = { width: got?.width ?? to.width, height: got?.height ?? to.height };
    }
    const report = platformReport(platform, final);
    return ok(report.text, { ...report.fields, region: r });
  }
  return withFields(res, {
    width: s.newWidth,
    height: s.newHeight,
    ...(a.aspect !== undefined ? { region: r } : {}),
  });
});

// ── resize ──────────────────────────────────────────────────────────────────

const RESAMPLE: Record<string, string> = {
  auto: 'AUTOMATIC',
  bicubic: 'BICUBIC',
  bicubic_sharper: 'BICUBICSHARPER',
  bicubic_smoother: 'BICUBICSMOOTHER',
  nearest: 'NEARESTNEIGHBOR',
};

/** Resample the document; the missing side keeps the aspect ratio. Sizes are worked out in PS. */
export function resizeScript(a: Args): string {
  const n = (k: string) => (a[k] === undefined ? 'null' : String(Number(a[k])));
  return `var d=app.activeDocument;var w=d.width.as('px'),h=d.height.as('px');
var L=${n('long_edge_px')},TW=${n('width')},TH=${n('height')};var nw,nh;
if(L!==null){var k=L/Math.max(w,h);nw=Math.max(1,Math.round(w*k));nh=Math.max(1,Math.round(h*k));}
else if(TW!==null&&TH!==null){nw=TW;nh=TH;}
else if(TW!==null){nw=TW;nh=Math.max(1,Math.round(h*TW/w));}
else{nh=TH;nw=Math.max(1,Math.round(w*TH/h));}
d.resizeImage(UnitValue(nw,'px'),UnitValue(nh,'px'),null,ResampleMethod.${RESAMPLE[String(a.resample ?? 'auto')]});
return {width:d.width.as('px'),height:d.height.as('px')};`;
}

const resize = bind('ps_resize_image', async (a, ctx) => {
  checkResize(a);
  const r = (await script(ctx, resizeScript(a))) as { width?: number; height?: number } | undefined;
  return ok(`Resized the document to ${r?.width} x ${r?.height}.`, {
    width: r?.width,
    height: r?.height,
    resample: a.resample ?? 'auto',
  });
});

// ── canvas_size ─────────────────────────────────────────────────────────────

const ANCHOR: Record<string, string> = {
  top_left: 'TOPLEFT',
  top_center: 'TOPCENTER',
  top_right: 'TOPRIGHT',
  middle_left: 'MIDDLELEFT',
  center: 'MIDDLECENTER',
  middle_right: 'MIDDLERIGHT',
  bottom_left: 'BOTTOMLEFT',
  bottom_center: 'BOTTOMCENTER',
  bottom_right: 'BOTTOMRIGHT',
};

/**
 * Photoshop's Canvas Size. A Background layer takes the fill color in the added space (white by
 * default; it is made a normal layer first for transparent). Without one, a color goes on a new
 * "Canvas Fill" layer under all the others, as GIMP does, keeping the person's selection.
 * Photoshop's background color is put back afterwards.
 */
export function canvasSizeScript(a: Args): string {
  const fill = a.fill === undefined ? null : String(a.fill).toLowerCase();
  return `var d=app.activeDocument;var fill=${JSON.stringify(fill)};
var bg=null;try{bg=d.backgroundLayer;}catch(e){bg=null;}
var unlocked=false,added=null;
if(bg&&fill==='transparent'){var bn=bg.name;bg.isBackgroundLayer=false;bg.name=bn;unlocked=true;bg=null;}
var keepBg=app.backgroundColor;
if(bg){var ext=new SolidColor();ext.rgb.hexValue=(fill&&fill!=='transparent')?fill.slice(1):'ffffff';app.backgroundColor=ext;}
try{d.resizeCanvas(UnitValue(${Number(a.width)},'px'),UnitValue(${Number(a.height)},'px'),AnchorPosition.${ANCHOR[String(a.anchor ?? 'center')]});}
finally{app.backgroundColor=keepBg;}
if(!bg&&fill&&fill!=='transparent'){
var keep=null;if(${HAS_SELECTION}){try{keep=d.channels.add();keep.name='editmamei-keep';d.selection.store(keep);}catch(e){keep=null;}}
var active=d.activeLayer;
var L=d.artLayers.add();L.name='Canvas Fill';L.move(d.layers[d.layers.length-1],ElementPlacement.PLACEAFTER);
d.activeChannels=d.componentChannels;d.selection.selectAll();
var col=new SolidColor();col.rgb.hexValue=fill.slice(1);d.selection.fill(col);d.selection.deselect();
if(keep){d.selection.load(keep);keep.remove();d.activeChannels=d.componentChannels;}
try{d.activeLayer=active;}catch(e){}
added=L.name;}
return {width:d.width.as('px'),height:d.height.as('px'),background_unlocked:unlocked,fill_layer:added};`;
}

const canvasSize = bind('ps_transform_canvas', async (a, ctx) => {
  if (a.offset !== undefined) {
    throw new VerbError(
      'Photoshop places the image by anchor only: leave out offset, or use GIMP.',
      'unsupported_field',
      { editor: E, fields: ['offset'] }
    );
  }
  const r = (await script(ctx, canvasSizeScript(a))) as
    | { width?: number; height?: number; background_unlocked?: boolean; fill_layer?: string | null }
    | undefined;
  const notes = [
    r?.background_unlocked
      ? 'The Background layer is now a normal layer, so the space stays transparent.'
      : '',
    r?.fill_layer
      ? `The added space is filled on a new layer "${r.fill_layer}" under the others.`
      : '',
  ].filter(Boolean);
  return ok(
    `Canvas is now ${r?.width} x ${r?.height}.${notes.length ? ' ' + notes.join(' ') : ''}`,
    {
      width: r?.width,
      height: r?.height,
      ...(r?.fill_layer ? { fill_layer: r.fill_layer } : {}),
      ...(r?.background_unlocked ? { background_unlocked: true } : {}),
    }
  );
});

// ── transform_image ─────────────────────────────────────────────────────────

const rotate = bind(
  'ps_transform_canvas',
  async (a, ctx) => {
    if (a.expand === false) {
      throw new VerbError(
        'Photoshop always grows the canvas to hold a turned image: leave out expand, or use GIMP.',
        'unsupported_field',
        { editor: E, fields: ['expand'] }
      );
    }
    return withSize(
      ctx,
      await ctx.invoke('ps_transform_canvas', { op: 'rotate', degrees: a.angle_degrees })
    );
  },
  { unsupportedFields: ['expand'] }
);

const flip = bind('ps_transform_canvas', async (a, ctx) =>
  withSize(ctx, await ctx.invoke('ps_transform_canvas', { op: 'flip', orientation: a.direction }))
);

// ── convert_mode ────────────────────────────────────────────────────────────

const COUNT = `var d=app.activeDocument;return {layers:d.layers.length};`;

async function layerCount(ctx: BindContext): Promise<number | undefined> {
  const r = (await script(ctx, COUNT)) as { layers?: number } | undefined;
  return typeof r?.layers === 'number' ? r.layers : undefined;
}

const convertMode = bind('ps_convert_image_mode', async (a, ctx) => {
  checkConvert(a);
  const before = await layerCount(ctx);
  if (a.color_mode !== undefined) {
    const r = await ctx.invoke('ps_convert_image_mode', {
      mode: a.color_mode,
      ...(a.screen_lpi !== undefined ? { frequency: a.screen_lpi } : {}),
      ...(a.screen_angle_degrees !== undefined ? { angle: a.screen_angle_degrees } : {}),
      ...(a.dot_shape !== undefined ? { shape: a.dot_shape } : {}),
    });
    if (r.isError) return r;
  }
  if (a.bit_depth !== undefined) {
    await script(
      ctx,
      `app.activeDocument.bitsPerChannel=BitsPerChannelType.${BITS[Number(a.bit_depth)]};return {};`
    );
  }
  const after = await layerCount(ctx);
  const flattened = before !== undefined && after !== undefined && before > 1 && after === 1;
  const what = [
    a.color_mode !== undefined ? String(a.color_mode) : '',
    a.bit_depth !== undefined ? `${String(a.bit_depth)} bits per channel` : '',
  ]
    .filter(Boolean)
    .join(', ');
  return ok(
    `Converted to ${what}. ${flattened ? `Photoshop flattened the ${before} layers into one.` : 'The layers were kept.'}`,
    {
      ...(a.color_mode !== undefined ? { color_mode: a.color_mode } : {}),
      ...(a.bit_depth !== undefined ? { bit_depth: a.bit_depth } : {}),
      flattened,
      layers_before: before,
      layers_after: after,
    }
  );
});

export const photoshopDocument: AdapterBindings = {
  new_canvas: { default: newCanvas },
  crop: { default: crop },
  resize: { default: resize },
  canvas_size: { default: canvasSize },
  transform_image: { rotate, flip },
  convert_mode: { default: convertMode },
};

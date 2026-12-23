/**
 * The document family in PhotoCraft. Each binding runs PhotoCraft directly through the typed
 * functions in src/editors/photocraft/document.ts, and gives the document's size afterwards;
 * new_canvas gives its document id, so the next call goes to the new canvas.
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import {
  canvasSize as pcCanvasSize,
  convertMode as pcConvertMode,
  crop as pcCrop,
  documentSize,
  flip as pcFlip,
  newCanvas as pcNewCanvas,
  resize as pcResize,
  rotate as pcRotate,
} from '../../../editors/photocraft/document.js';
import type { Anchor, ColorMode, Resample } from '../../../editors/photocraft/steps.js';
import { direct, docIndex, E, refuseUnsupported, result } from '../../adapters/photocraft-lib.js';
import { refuseFields } from '../../adapters/util.js';
import { VerbError, type AdapterBindings } from '../../types.js';
import { platformOf, platformReport, platformScale, scaleAfterCrop } from './platforms.js';
import {
  aspectFrame,
  checkConvert,
  checkCropForm,
  checkCropRegion,
  checkResize,
  parseAspect,
  type Box,
} from './shared.js';

const ANCHOR: Record<string, Anchor> = {
  top_left: 'topLeft',
  top_center: 'top',
  top_right: 'topRight',
  middle_left: 'left',
  center: 'center',
  middle_right: 'right',
  bottom_left: 'bottomLeft',
  bottom_center: 'bottom',
  bottom_right: 'bottomRight',
};

/** The verb's resample names onto PhotoCraft's (auto lets it pick, as Photoshop's does). */
const RESAMPLE: Record<string, Resample> = {
  auto: 'automatic',
  bicubic: 'bicubic',
  bicubic_sharper: 'bicubicSharper',
  bicubic_smoother: 'bicubicSmoother',
  nearest: 'nearest',
};

const newCanvas = direct(async (a) => {
  refuseFields(E, 'new_canvas', a, [
    'width',
    'height',
    'color_mode',
    'fill',
    'bit_depth',
    'ppi',
    'name',
  ]);
  const fill = String(a.fill ?? '#ffffff').toLowerCase();
  const d = await pcNewCanvas(photoCraft(), {
    width: Number(a.width),
    height: Number(a.height),
    ...(a.color_mode !== undefined ? { mode: a.color_mode as ColorMode } : {}),
    ...(a.bit_depth !== undefined ? { depth: Number(a.bit_depth) as 8 | 16 | 32 } : {}),
    background: fill === '#ffffff' ? 'white' : fill,
    ...(a.ppi !== undefined ? { ppi: Number(a.ppi) } : {}),
    ...(typeof a.name === 'string' ? { name: a.name } : {}),
  });
  return result(`Made a new ${d.width} x ${d.height} canvas "${d.name}" (pc:${d.index}).`, {
    document: `pc:${d.index}`,
    name: d.name,
    width: d.width,
    height: d.height,
  });
});

const crop = direct(async (a, ctx) => {
  refuseFields(E, 'crop', a, ['region', 'aspect', 'platform', 'keep']);
  checkCropForm(a);
  const platform = a.platform !== undefined ? platformOf(a.platform) : undefined;
  const index = docIndex(ctx);
  let r = a.region as Box;
  if (platform || a.aspect !== undefined) {
    const ratio = platform ? platform.aspect : parseAspect(a.aspect);
    r = aspectFrame(await documentSize(photoCraft(), index), ratio, a.keep as Box[]);
  }
  checkCropRegion(r);
  const c = await pcCrop(photoCraft(), index, r);
  if (platform) {
    const to = platformScale(c, platform);
    const final = to
      ? await scaleAfterCrop(c, to, () => pcResize(photoCraft(), index, to))
      : { width: c.width, height: c.height };
    const report = platformReport(platform, final);
    return result(report.text, { ...report.fields, region: c.region });
  }
  return result(`Cropped the document to ${c.width} x ${c.height}.`, {
    width: c.width,
    height: c.height,
    ...(a.aspect !== undefined ? { region: c.region } : {}),
  });
});

const resize = direct(async (a, ctx) => {
  refuseFields(E, 'resize', a, ['long_edge_px', 'width', 'height', 'resample']);
  checkResize(a);
  const resample = RESAMPLE[String(a.resample ?? 'auto')];
  const s = await pcResize(photoCraft(), docIndex(ctx), {
    ...(a.long_edge_px !== undefined ? { longEdge: Number(a.long_edge_px) } : {}),
    ...(a.width !== undefined ? { width: Number(a.width) } : {}),
    ...(a.height !== undefined ? { height: Number(a.height) } : {}),
    resample,
  });
  return result(`Resized the document to ${s.width} x ${s.height}.`, {
    width: s.width,
    height: s.height,
    resample: a.resample ?? 'auto',
  });
});

const canvasSize = direct(async (a, ctx) => {
  refuseFields(E, 'canvas_size', a, ['width', 'height', 'anchor', 'offset', 'fill']);
  if (a.offset !== undefined && a.anchor !== undefined) {
    throw new VerbError('Give anchor or offset, not both.', 'bad_input');
  }
  const r = await pcCanvasSize(photoCraft(), docIndex(ctx), {
    width: Number(a.width),
    height: Number(a.height),
    anchor: ANCHOR[String(a.anchor ?? 'center')],
    ...(a.offset !== undefined ? { offset: a.offset as [number, number] } : {}),
    ...(typeof a.fill === 'string' ? { fill: a.fill } : {}),
  });
  const notes = [
    r.unlocked ? 'The Background layer is now a normal layer, so the space stays transparent.' : '',
    r.fillLayer
      ? `The added space is filled on a new layer "${r.fillLayer}" under the others.`
      : '',
  ].filter(Boolean);
  return result(
    `Canvas is now ${r.width} x ${r.height}.${notes.length ? ' ' + notes.join(' ') : ''}`,
    {
      width: r.width,
      height: r.height,
      ...(r.fillLayer ? { fill_layer: r.fillLayer } : {}),
      ...(r.unlocked ? { background_unlocked: true } : {}),
    }
  );
});

const rotate = direct(async (a, ctx) => {
  if (a.expand !== true) {
    refuseUnsupported(a, ['expand'], 'always grows the canvas to hold a turned image');
  }
  refuseFields(E, 'transform_image', a, ['op', 'angle_degrees', 'expand']);
  const r = await pcRotate(photoCraft(), docIndex(ctx), Number(a.angle_degrees));
  return result(
    r.turned
      ? `Rotated the document ${Number(a.angle_degrees)} degrees; it is now ${r.width} x ${r.height}.`
      : 'A whole turn leaves the document as it is. Nothing was changed.',
    { width: r.width, height: r.height, rotated: r.turned }
  );
});

const flip = direct(async (a, ctx) => {
  refuseFields(E, 'transform_image', a, ['op', 'direction']);
  const direction = a.direction === 'vertical' ? 'vertical' : 'horizontal';
  const s = await pcFlip(photoCraft(), docIndex(ctx), direction);
  return result(`Flipped the document ${direction}ly.`, { width: s.width, height: s.height });
});

const convertMode = direct(async (a, ctx) => {
  refuseFields(E, 'convert_mode', a, [
    'color_mode',
    'bit_depth',
    'screen_lpi',
    'screen_angle_degrees',
    'dot_shape',
  ]);
  checkConvert(a);
  if (a.color_mode === 'bitmap' && a.bit_depth !== undefined) {
    throw new VerbError('bitmap is one bit per pixel: leave out bit_depth.', 'bad_input');
  }
  const r = await pcConvertMode(photoCraft(), docIndex(ctx), {
    ...(a.color_mode !== undefined ? { mode: a.color_mode as ColorMode | 'bitmap' } : {}),
    ...(a.bit_depth !== undefined ? { depth: Number(a.bit_depth) as 8 | 16 } : {}),
    halftone: {
      ...(a.screen_lpi !== undefined ? { frequency: Number(a.screen_lpi) } : {}),
      ...(a.screen_angle_degrees !== undefined ? { angle: Number(a.screen_angle_degrees) } : {}),
      ...(typeof a.dot_shape === 'string' ? { shape: a.dot_shape } : {}),
    },
  });
  const what = [
    a.color_mode !== undefined ? String(a.color_mode) : '',
    a.bit_depth !== undefined ? `${String(a.bit_depth)} bits per channel` : '',
  ]
    .filter(Boolean)
    .join(', ');
  const text = !r.changed
    ? `The document is already ${what}. Nothing was changed.`
    : `Converted to ${what}. ${r.flattened ? `PhotoCraft flattened the ${r.layersBefore} layers into one.` : 'The layers were kept.'}`;
  return result(text, {
    ...(a.color_mode !== undefined ? { color_mode: a.color_mode } : {}),
    ...(a.bit_depth !== undefined ? { bit_depth: a.bit_depth } : {}),
    changed: r.changed,
    flattened: r.flattened,
    layers_before: r.layersBefore,
    layers_after: r.layersAfter,
  });
});

export const photocraftDocument: AdapterBindings = {
  new_canvas: { default: newCanvas },
  crop: { default: crop },
  resize: { default: resize },
  canvas_size: { default: canvasSize },
  transform_image: { rotate, flip },
  convert_mode: { default: convertMode },
};

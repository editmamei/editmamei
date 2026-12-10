/**
 * Old document tools as their verb calls (convert.ts). Undefined where the verb would act
 * otherwise: a size past the verb's 30000 px, a resolution past 1-2400 ppi, a crop by placement,
 * a GIMP canvas offset other than the top-left corner, a fill color GIMP picks itself, a GIMP
 * rotation that keeps the canvas size, or halftone settings outside bitmap.
 */
import {
  ltrbRegion,
  only,
  pickDefined,
  to,
  withDocument,
  type Conversion,
} from '../../convert-util.js';

const MAX = 30000;

/** A whole number of pixels the verb takes, 1-30000. */
const px = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX;

const NAMED_FILL: Record<string, string> = {
  white: '#ffffff',
  black: '#000000',
  transparent: 'transparent',
};

/** GIMP's fill names and "#rrggbb" as the verb's fill; undefined for the colors GIMP picks. */
function gimpFill(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  if (NAMED_FILL[v]) return NAMED_FILL[v];
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v : undefined;
}

export const DOCUMENT_CONVERSIONS: Record<string, Conversion> = {
  ps_create_document(a) {
    if (!only(a, ['width', 'height', 'resolution', 'color_mode'])) return undefined;
    if (!px(a.width) || !px(a.height)) return undefined;
    const ppi = a.resolution === undefined ? 72 : Number(a.resolution);
    if (!(ppi >= 1 && ppi <= 2400)) return undefined;
    return to('new_canvas', {
      width: a.width,
      height: a.height,
      editor: 'photoshop',
      // The old tool named every new document this.
      name: 'New Document',
      ...(ppi !== 72 ? { ppi } : {}),
      ...(a.color_mode !== undefined ? { color_mode: String(a.color_mode).toLowerCase() } : {}),
    });
  },
  gimp_create_document(a) {
    // GIMP's `name` names the background layer; the verb's names the document.
    if (!only(a, ['width', 'height', 'mode', 'fill', 'precision'])) return undefined;
    if (!px(a.width) || !px(a.height)) return undefined;
    const fill = a.fill === undefined ? undefined : NAMED_FILL[String(a.fill)];
    if (a.fill !== undefined && !fill) return undefined;
    return to('new_canvas', {
      width: a.width,
      height: a.height,
      editor: 'gimp',
      ...(a.mode !== undefined ? { color_mode: a.mode } : {}),
      ...(fill ? { fill } : {}),
      ...(a.precision !== undefined ? { bit_depth: Number(a.precision) } : {}),
    });
  },
  ps_crop_document(a) {
    if (!only(a, ['left', 'top', 'right', 'bottom'])) return undefined;
    const region = ltrbRegion(a.left, a.top, a.right, a.bottom);
    return region ? to('crop', { region }) : undefined;
  },
  gimp_crop_document(a) {
    if (!only(a, ['image', 'left', 'top', 'width', 'height'])) return undefined;
    return to('crop', {
      ...withDocument('gimp', pickDefined(a, ['image'])),
      region: { x: a.left, y: a.top, width: a.width, height: a.height },
    });
  },
  ps_resize_image(a) {
    if (!only(a, ['width', 'height']) || !px(a.width) || !px(a.height)) return undefined;
    // The old tool always resampled bicubic.
    return to('resize', { width: a.width, height: a.height, resample: 'bicubic' });
  },
  gimp_resize_image(a) {
    if (!only(a, ['image', 'width', 'height', 'long_edge'])) return undefined;
    const long = a.long_edge !== undefined;
    const sides = a.width !== undefined || a.height !== undefined;
    if (long === sides) return undefined;
    return to('resize', {
      ...withDocument('gimp', pickDefined(a, ['image', 'width', 'height'])),
      ...(long ? { long_edge_px: a.long_edge } : {}),
    });
  },
  gimp_canvas(a) {
    if (!only(a, ['image', 'width', 'height', 'anchor', 'offset_x', 'offset_y', 'fill'])) {
      return undefined;
    }
    if (!px(a.width) || !px(a.height)) return undefined;
    const anchor = a.anchor;
    const offset = a.offset_x !== undefined || a.offset_y !== undefined;
    if (offset && (anchor !== undefined || a.offset_x === undefined || a.offset_y === undefined)) {
      return undefined;
    }
    const fill = a.fill === undefined ? undefined : gimpFill(a.fill);
    if (a.fill !== undefined && !fill) return undefined;
    return to('canvas_size', {
      ...withDocument('gimp', pickDefined(a, ['image', 'width', 'height'])),
      ...(anchor !== undefined ? { anchor } : {}),
      ...(offset ? { offset: [a.offset_x, a.offset_y] } : {}),
      ...(fill ? { fill } : {}),
    });
  },
  ps_transform_canvas: (a) => transform(a, ['op', 'degrees', 'orientation']),
  gimp_transform_canvas(a) {
    // The old default kept the canvas size: the verb's is to grow it.
    const { expand, ...rest } = a;
    return transform(
      withDocument('gimp', rest),
      ['document', 'op', 'degrees', 'orientation'],
      expand !== true
    );
  },
  ps_convert_image_mode(a) {
    if (!only(a, ['mode', 'frequency', 'angle', 'shape'])) return undefined;
    const halftone = a.frequency !== undefined || a.angle !== undefined || a.shape !== undefined;
    if (halftone && a.mode !== 'bitmap') return undefined;
    return to('convert_mode', {
      color_mode: a.mode,
      ...(a.frequency !== undefined ? { screen_lpi: a.frequency } : {}),
      ...(a.angle !== undefined ? { screen_angle_degrees: a.angle } : {}),
      ...(a.shape !== undefined ? { dot_shape: a.shape } : {}),
    });
  },
  gimp_convert_image_mode(a) {
    if (!only(a, ['image', 'mode'])) return undefined;
    const { mode, ...rest } = withDocument('gimp', a);
    return to('convert_mode', { ...rest, color_mode: mode });
  },
};

function transform(a: Record<string, unknown>, allowed: string[], keepsCanvas = false) {
  if (!only(a, allowed)) return undefined;
  const doc = pickDefined(a, ['document']);
  if (a.op === 'rotate') {
    const deg = Number(a.degrees);
    if (a.degrees === undefined || !Number.isFinite(deg) || Math.abs(deg) > 360) return undefined;
    return to('transform_image', {
      ...doc,
      op: 'rotate',
      angle_degrees: deg,
      ...(keepsCanvas ? { expand: false } : {}),
    });
  }
  if (a.op === 'flip' && a.orientation !== undefined) {
    return to('transform_image', { ...doc, op: 'flip', direction: a.orientation });
  }
  return undefined;
}

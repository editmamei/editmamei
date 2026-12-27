/**
 * Which calls change how the photo looks, so their answer shows it. Every op that can change a
 * photo is in SHOWS or in SAME_LOOK (a test holds this), so a new op has to choose.
 */
import type { Box } from './read.js';
import type { Args } from './work.js';

const own = <T>(of: Readonly<Record<string, T>>, k: string): T | undefined =>
  Object.hasOwn(of, k) ? of[k] : undefined;

/**
 * The calls answered with the photo, by verb and op. A verb or op a module supplies is listed by
 * name like the others.
 */
export const SHOWS: Readonly<Record<string, readonly string[]>> = {
  open_photo: ['default'],
  history: ['undo', 'redo', 'restore'],
  crop: ['default'],
  canvas_size: ['default'],
  transform_image: ['rotate', 'flip'],
  convert_mode: ['default'],
  add_adjustment: [
    'curves',
    'levels',
    'exposure',
    'brightness_contrast',
    'hue_saturation',
    'color_balance',
    'vibrance',
    'saturation',
    'color_temperature',
    'black_and_white',
    'photo_filter',
    'invert',
    'clarity',
    'posterize',
    'threshold',
    'gradient_map',
    'channel_mixer',
    'selective_color',
    'color_lookup',
  ],
  add_effect: [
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
    'grain',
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
    'vignette',
    'shadows_highlights',
    'color_lookup',
    'equalize',
  ],
  manage_filters: ['show', 'hide', 'remove', 'set_blend'],
  develop: ['adjust_layer', 'adjust_file', 'open_raw'],
  match_layer: ['default'],
  layer: ['create', 'duplicate', 'delete', 'set', 'reorder', 'merge_down', 'group', 'ungroup'],
  layer_mask: ['create', 'gradient', 'invert', 'delete', 'set'],
  layer_style: ['add', 'set', 'remove', 'clear'],
  smart_object: ['copy'],
  transform_layer: ['move', 'scale', 'fit', 'rotate', 'flip', 'skew', 'free', 'distort'],
  warp_layer: ['style', 'mesh', 'outline'],
  place_image: ['file', 'cut_out'],
  apply_image: ['apply'],
  retouch: ['fill', 'generative_remove', 'patch', 'move', 'heal', 'clone', 'spot_heal'],
  relight: ['render'],
  replace_sky: ['replace'],
  text: ['create', 'set'],
  shape: ['rectangle', 'ellipse', 'line'],
  path: ['stroke', 'fill'],
  paint: ['brush', 'pencil', 'eraser', 'dodge', 'burn', 'sponge', 'blur', 'sharpen', 'smudge'],
  fill: ['color', 'color_layer', 'gradient_layer'],
  actions: ['play'],
  mark_up: ['default'],
  apply_look: ['default'],
  remove_object: ['default'],
  recolor: ['default'],
  crop_for_platform: ['default'],
  product_shot: ['default'],
};

/**
 * Calls of SHOWS that change the look only through these fields: with none of them the photo looks
 * as it did. A new layer that is transparent adds nothing to see.
 */
const ONLY_BY: Readonly<Record<string, readonly string[]>> = {
  'layer create': ['fill'],
  'layer set': ['opacity', 'fill_opacity', 'blend_mode', 'blend_space', 'visible', 'clipped'],
  'layer_mask set': ['enabled'],
  'convert_mode default': ['color_mode'],
};

/** Whether the call changes how the photo looks. */
export function showsLook(verb: string, op: string, args: Args): boolean {
  if (!own(SHOWS, verb)?.includes(op)) return false;
  const by = own(ONLY_BY, `${verb} ${op}`);
  return !by || by.some((f) => args[f] !== undefined && args[f] !== 'transparent');
}

const SELECTION = 'changes the selection alone, which has its own picture';
const SAME_PIXELS = 'the photo looks the same after it';
const NOT_DRAWN = 'what it keeps is never drawn in the picture';

const each = (verb: string, ops: string, why: string): Record<string, string> =>
  Object.fromEntries(ops.split(' ').map((op) => [`${verb} ${op}`, why]));

/** The other calls that are not read-only, as `verb op`, and why the photo is not shown. */
export const SAME_LOOK: Readonly<Record<string, string>> = {
  ...each(
    'select',
    'all none invert rectangle ellipse polygon color_range luminance_range magic_wand subject sky ' +
      'object named_object layer_pixels skin_tones focus_area out_of_gamut',
    SELECTION
  ),
  ...each(
    'modify_selection',
    'feather expand contract border smooth harden grow similar refine_edge transform',
    SELECTION
  ),
  ...each('saved_selection', 'save load duplicate delete import list', SELECTION),
  ...each('apply_image', 'calculations', 'makes a saved selection'),
  ...each('layer', 'merge_visible stamp_visible flatten rasterize copy_selection', SAME_PIXELS),
  ...each('layer_mask', 'apply', SAME_PIXELS),
  ...each('smart_object', 'convert', SAME_PIXELS),
  ...each('bake', 'in_place new_layer', SAME_PIXELS),
  ...each('resize', 'default', 'the same picture at another size'),
  ...each('path', 'create from_selection to_selection clip delete', NOT_DRAWN),
  ...each('guides', 'add layout clear', NOT_DRAWN),
  ...each('history', 'checkpoint delete', NOT_DRAWN),
  ...each('path', 'list', 'only reads'),
  ...each('layer_style', 'list', 'only reads'),
  ...each('manage_filters', 'list', 'only reads'),
  ...each('develop', 'read_layer', 'only reads'),
  ...each('plan_edit', 'plan review', 'plans and critiques an edit, and changes nothing'),
  ...each('relight', 'preview', 'keeps nothing, and answers with its own picture'),
  ...each('new_canvas', 'default', 'a blank canvas has nothing to look at'),
  ...each('close_photo', 'default', 'the photo is gone after it'),
  ...each('export_photo', 'default', 'writes a copy, and leaves the photo as it is'),
};

/** The least of the photo, on each side, a picture of a repair shows. */
const LEAST_SHOWN = 400;

/** Where a repair worked: what the call gave, and what the editor found by name. */
export function repairedAt(op: string, args: Args, said: Args): Box[] {
  const around = (x: number, y: number, r: number): Box => ({
    x: x - r,
    y: y - r,
    width: 2 * r,
    height: 2 * r,
  });
  const out: Box[] = [...((said.boxes as Box[] | undefined) ?? [])];
  const region = args.region as Box | undefined;
  if (region) {
    out.push(region);
    if (op === 'move') {
      const [dx, dy] = args.offset_px as [number, number];
      out.push({ ...region, x: region.x + dx, y: region.y + dy });
    }
  }
  for (const s of (args.spots as { x: number; y: number; radius_px: number }[] | undefined) ?? []) {
    out.push(around(s.x, s.y, s.radius_px));
  }
  for (const [x, y] of (args.points as [number, number][] | undefined) ?? []) {
    out.push(around(x, y, Number(args.size_px ?? 0) / 2));
  }
  return out;
}

/**
 * The part of the photo that shows `places` with room around them: about twice their size, at least
 * LEAST_SHOWN, inside the photo. Undefined when that is the whole photo.
 */
export function roomAround(
  places: readonly Box[],
  photo: { width: number; height: number }
): Box | undefined {
  const side = (from: number, to: number, most: number) => {
    const length = Math.min(most, Math.ceil(Math.max(2 * (to - from), LEAST_SHOWN)));
    const start = Math.round(Math.min(Math.max((from + to - length) / 2, 0), most - length));
    return { start, length };
  };
  const across = side(
    Math.min(...places.map((p) => p.x)),
    Math.max(...places.map((p) => p.x + p.width)),
    photo.width
  );
  const down = side(
    Math.min(...places.map((p) => p.y)),
    Math.max(...places.map((p) => p.y + p.height)),
    photo.height
  );
  if (across.length === photo.width && down.length === photo.height) return undefined;
  return { x: across.start, y: down.start, width: across.length, height: down.length };
}

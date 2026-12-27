/**
 * What the verbs offer that PhotoCraft has no control for, by verb and op. Its bindings refuse
 * these; limits.ts leaves them out of the list where PhotoCraft is the only editor.
 */
import { CODECS } from '../families/adjust/photocraft-effects.js';
import { RELIT } from '../families/scene/own-sky.js';
import type { Limits } from '../limits.js';

/** GIMP's own blend modes. */
const BLENDS: Limits = { unsupportedValues: { blend_mode: ['grain_extract', 'grain_merge'] } };
const VECTOR: Limits = { unsupportedValues: { kind: ['vector'] } };
const SAMPLING: Limits = { unsupportedValues: { interpolation: ['nohalo', 'lohalo'] } };
const lacks = (...unsupportedFields: string[]): Limits => ({ unsupportedFields });

/** add_effect's fields by type, less those a PhotoCraft filter of that type takes. */
const EFFECT_FIELDS: Record<string, string[]> = {
  smart_sharpen: [
    'remove_blur',
    'angle_degrees',
    'shadow_fade',
    'shadow_width',
    'shadow_radius_px',
    'highlight_fade',
    'highlight_width',
    'highlight_radius_px',
  ],
  add_noise: ['alpha_noise'],
  noise_reduction: ['per_channel'],
  distort: ['horizontal_scale', 'vertical_scale'],
  vignette: ['center_percent'],
  shadows_highlights: ['highlight_color_correction', 'white_point_shift'],
};

/** Whether PhotoCraft's filter of this type takes the field. */
export const effectTakes = (type: string, field: string): boolean =>
  CODECS.some((k) => k.type === type && k.fields.some((f) => f.field === field));

export const PHOTOCRAFT_LIMITS: Record<string, Record<string, Limits>> = {
  inspect: { metadata: lacks('sections') },
  open_photo: { default: lacks('suppress_dialogs', 'raw_setup') },
  close_photo: { default: lacks('save', 'overwrite') },
  preview: { default: lacks('annotations') },
  select: {
    subject: lacks('sample_all_layers'),
    sky: lacks('sample_all_layers'),
    skin_tones: lacks('faces'),
    focus_area: lacks('in_focus_px', 'soft_edge'),
  },
  add_adjustment: { clarity: lacks('group') },
  transform_image: { rotate: lacks('expand') },
  // Skies of its own, and a model that relights the photo to match one.
  replace_sky: { replace: lacks('sky', ...RELIT) },
  develop: { adjust_layer: lacks('lens') },
  layer: {
    create: { ...lacks('width_px', 'height_px'), ...BLENDS },
    set: { ...lacks('blend_space'), ...BLENDS },
  },
  fill: { color_layer: BLENDS, gradient_layer: BLENDS },
  manage_filters: { set_blend: BLENDS },
  layer_mask: {
    create: { unsupportedValues: { kind: ['vector'], source: ['path'] } },
    delete: VECTOR,
    set: VECTOR,
    gradient: lacks('fade_to', 'fade_start', 'fade_end', 'fade_extent'),
  },
  export_photo: {
    default: {
      ...lacks('png_compression', 'maximize_compatibility', 'keep_scene_channels'),
      unsupportedValues: { tiff_compression: ['packbits', 'jpeg'] },
    },
  },
  retouch: {
    patch: lacks('smoothing', 'respect_transparency'),
    move: lacks('smoothing', 'respect_transparency', 'reshuffle'),
    heal: lacks('brush'),
    clone: lacks('brush'),
  },
  transform_layer: {
    scale: SAMPLING,
    fit: SAMPLING,
    rotate: SAMPLING,
    skew: SAMPLING,
    free: SAMPLING,
    distort: { ...lacks('from_selection'), ...SAMPLING },
  },
  modify_selection: { grow: lacks('anti_alias'), similar: lacks('anti_alias') },
  add_effect: Object.fromEntries(
    Object.entries(EFFECT_FIELDS).map(([type, fields]) => [type, lacks(...fields)])
  ),
  paint: {
    pencil: lacks('hardness', 'flow'),
    ...Object.fromEntries(
      ['dodge', 'burn', 'sponge', 'blur', 'sharpen', 'smudge'].map((op) => [op, lacks('brush')])
    ),
  },
  text: { create: lacks('on_object') },
};

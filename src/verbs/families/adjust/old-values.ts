/** Where each old op value of the tools the adjust verbs replace went; see ../../old-values.ts. */
import type { OldValueHome } from '../../old-values.js';

export const ADJUST_OLD_VALUES: Record<string, OldValueHome> = {
  // ── add_effect ──
  'ps_filter.type=noise': { verb: 'add_effect', op: 'add_noise' },
  'ps_filter.type=reduce_noise': { verb: 'add_effect', op: 'noise_reduction' },
  // Each of these held several filters under its mode; each is an add_effect type of its own now.
  'ps_filter.type=other': { verb: 'add_effect', op: 'maximum' },
  'ps_filter.type=denoise': { verb: 'add_effect', op: 'median' },
  'ps_filter.type=blur': { verb: 'add_effect', op: 'surface_blur' },
  // GIMP's black_white is its mono channel mixer, weights and all.
  'gimp_add_effect.type=black_white': { verb: 'add_adjustment', op: 'channel_mixer' },
  // Each is layer_style add, with style drop_shadow, stroke or outer_glow.
  'gimp_add_effect.type=drop_shadow': { verb: 'layer_style', op: 'add' },
  'gimp_add_effect.type=outline': { verb: 'layer_style', op: 'add' },
  'gimp_add_effect.type=outer_glow': { verb: 'layer_style', op: 'add' },
  'ps_apply_adjustment.type=color_lookup': { verb: 'add_effect', op: 'color_lookup' },

  // ── manage_filters ──
  'gimp_filter.op=set_visibility': { verb: 'manage_filters', op: 'show' },
  'gimp_filter.op=delete': { verb: 'manage_filters', op: 'remove' },

  // ── fill ──
  'gimp_fill.op=solid': { verb: 'fill', op: 'color_layer' },
  'gimp_fill.op=linear_gradient': { verb: 'fill', op: 'gradient_layer' },
  'gimp_fill.op=radial_gradient': { verb: 'fill', op: 'gradient_layer' },
  'gimp_fill.op=paint': { verb: 'fill', op: 'color' },
  'ps_add_fill_layer.fill_type=solid_color': { verb: 'fill', op: 'color_layer' },
  'ps_add_fill_layer.fill_type=gradient': { verb: 'fill', op: 'gradient_layer' },

  // ── develop ──
  'ps_develop_raw.mode=read': { verb: 'develop', op: 'read_file' },
  'ps_develop_raw.mode=adjust': { verb: 'develop', op: 'adjust_file' },
  // apply wrote a fresh sidecar over the old one; adjust_file merges into it instead.
  'ps_develop_raw.mode=apply': { verb: 'develop', op: 'adjust_file' },
  'ps_apply_camera_raw.mode=apply': { verb: 'develop', op: 'adjust_layer' },
  'ps_apply_camera_raw.mode=adjust_existing': { verb: 'develop', op: 'adjust_layer' },
  'ps_apply_camera_raw.mode=read': { verb: 'develop', op: 'read_layer' },
};

/** The old tools whose op field isn't their only enum among op, mode, type and the like. */
export const ADJUST_DISCRIMINATORS: Record<string, string> = {
  ps_filter: 'type',
  gimp_fill: 'op',
  ps_add_fill_layer: 'fill_type',
};

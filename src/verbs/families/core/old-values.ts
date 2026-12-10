/** Where each old op value of the tools the core verbs replace went; see ../../old-values.ts. */
import type { OldValueHome } from '../../old-values.js';

export const CORE_OLD_VALUES: Record<string, OldValueHome> = {
  // ── inspect ──
  'ps_inspect.what=layer_tree': { verb: 'inspect', op: 'layers' },
  'ps_inspect.what=selection_info': { verb: 'inspect', op: 'selection' },
  'ps_document.op=list': { verb: 'inspect', op: 'documents' },
  'ps_document.op=activate': {
    retired: 'Every verb call names its document; none acts on "the active one".',
  },
  'gimp_inspect.what=channels': { verb: 'saved_selection', op: 'list' },
  'gimp_inspect.what=filter': { verb: 'manage_filters', op: 'list' },

  // ── layer_mask (vector masks, with kind vector) ──
  'ps_vector_mask.op=add': { verb: 'layer_mask', op: 'create' },
  'ps_vector_mask.op=link': { verb: 'layer_mask', op: 'set' },
  'ps_vector_mask.op=unlink': { verb: 'layer_mask', op: 'set' },
  'ps_vector_mask.op=enable': { verb: 'layer_mask', op: 'set' },
  'ps_vector_mask.op=disable': { verb: 'layer_mask', op: 'set' },

  // ── select ──
  'ps_select.mode=inverse': { verb: 'select', op: 'invert' },
  'ps_select.mode=grow': { verb: 'modify_selection', op: 'grow' },
  'ps_select.mode=similar': { verb: 'modify_selection', op: 'similar' },
  'gimp_select.mode=alpha': { verb: 'select', op: 'layer_pixels' },
  'gimp_select.mode=channel': { verb: 'saved_selection', op: 'load' },
  'gimp_select.mode=gradient_linear': { verb: 'layer_mask', op: 'gradient' },
  'gimp_select.mode=gradient_radial': { verb: 'layer_mask', op: 'gradient' },
  'ps_select_by_reference.target=sky': {
    retired: 'select mode=sky makes it with Photoshop’s own Select Sky.',
  },
  'ps_select_by_reference.target=subject': {
    retired:
      'select mode=subject uses Photoshop’s Select Subject; for one of several, select mode=named_object with label and which.',
  },
  'ps_select_by_reference.target=skin': {
    retired: 'select mode=skin_tones selects skin with Photoshop’s skin-tone color range.',
  },
  'ps_select_by_reference.target=shadows': {
    retired: 'select mode=luminance_range with range=shadows.',
  },
  'ps_select_by_reference.target=highlights': {
    retired: 'select mode=luminance_range with range=highlights.',
  },
  'ps_select_by_reference.target=face': {
    retired:
      'find_objects kind=faces gives each face’s box; pass it as region to select mode=object.',
  },
  'ps_select_by_reference.target=above_horizon': {
    retired:
      'read_scene gives the horizon line; select mode=rectangle above it, then soften the edge with modify_selection feather.',
  },
  'ps_select_by_reference.target=ground': {
    retired:
      'select mode=color_range with the ground’s color read from a preview, or select mode=object with a box around it.',
  },
  'ps_select_by_reference.target=foliage': {
    retired: 'select mode=color_range with the foliage’s color read from a preview.',
  },
  'ps_select_by_reference.target=face_skin': {
    retired:
      'Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box.',
  },
  'ps_select_by_reference.target=face_eyes': {
    retired:
      'Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box.',
  },
  'ps_select_by_reference.target=face_brows': {
    retired:
      'Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box.',
  },
  'ps_select_by_reference.target=face_lips': {
    retired:
      'Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box.',
  },
  'ps_select_by_reference.target=face_teeth': {
    retired:
      'Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box.',
  },
  'ps_select_by_reference.target=face_nose': {
    retired:
      'Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box.',
  },
  'ps_select_by_reference.target=face_under_eye': {
    retired:
      'Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box.',
  },
  'ps_select_by_reference.target=face_cheeks': {
    retired:
      'Face parts came from the removed face mesh. For skin, select mode=skin_tones; for one face, find_objects kind=faces, then select mode=object with its box.',
  },
  'ps_select_by_reference.*': {
    retired:
      'Its named regions came from the removed classical mask recipes. select mode=sky and mode=subject use Photoshop’s own AI; for anything else, look at a preview and use select mode=object with a region.',
  },
  'ps_select_object.*': {
    retired:
      'Point and foreground prompts, and picks by confidence rank, used the removed local mask model. A label is select mode=named_object; a box is select mode=object.',
  },
  'ps_select_subject_instance.*': {
    retired:
      'save_as is gone: select mode=named_object takes label and which, and the selection can be saved afterwards.',
  },
  'ps_resolve_placement.*': {
    retired:
      'Placement by named anchors is retired. Give points or a box directly: read them from a preview, or take a box from find_objects.',
  },
  'ps_detect_landmarks.*': {
    retired:
      'Face landmarks came from the removed face mesh. find_objects gives a box around each face.',
  },
  'ps_select_face_feature.*': {
    retired: 'Face parts came from the removed face mesh model.',
  },
  'pc_select.method=object': {
    retired: 'PhotoCraft’s object selection used the removed local mask model.',
  },

  // ── add_adjustment ──
  'ps_add_adjustment_layer.type=clarity_dehaze': { verb: 'add_adjustment', op: 'clarity' },
  'ps_add_adjustment_layer.type=grain': { verb: 'add_effect', op: 'grain' },
  'gimp_add_adjustment.type=shadows_highlights': { verb: 'add_effect', op: 'shadows_highlights' },
  'gimp_add_adjustment.type=sharpen': { verb: 'add_effect', op: 'sharpen' },
  'gimp_add_adjustment.type=noise_reduction': { verb: 'add_effect', op: 'noise_reduction' },
  'gimp_add_adjustment.type=gaussian_blur': { verb: 'add_effect', op: 'gaussian_blur' },
  'pc_add_adjustment_layer.kind=brightnessContrast': {
    verb: 'add_adjustment',
    op: 'brightness_contrast',
  },
  'pc_add_adjustment_layer.kind=hueSaturation': { verb: 'add_adjustment', op: 'hue_saturation' },
  'pc_add_adjustment_layer.kind=colorBalance': { verb: 'add_adjustment', op: 'color_balance' },
  'pc_add_adjustment_layer.kind=blackWhite': { verb: 'add_adjustment', op: 'black_and_white' },
  'pc_add_adjustment_layer.kind=photoFilter': { verb: 'add_adjustment', op: 'photo_filter' },
  ...Object.fromEntries(
    [
      ['channelMixer', 'channel_mixer'],
      ['gradientMap', 'gradient_map'],
      ['selectiveColor', 'selective_color'],
      ['colorLookup', 'color_lookup'],
      ['posterize', 'posterize'],
      ['threshold', 'threshold'],
    ].map(([kind, op]) => [
      `pc_add_adjustment_layer.kind=${kind}`,
      {
        later: 'add_adjustment',
        note: `The type exists (${op}); PhotoCraft’s settings for it aren’t documented, so its binding waits for a live check.`,
      },
    ])
  ),

  // ── layer ──
  ...Object.fromEntries(
    ['opacity', 'blend_mode', 'visibility', 'locked', 'name'].map((p) => [
      `ps_set_layer.property=${p}`,
      { verb: 'layer', op: 'set' },
    ])
  ),
  'ps_merge.mode=down': { verb: 'layer', op: 'merge_down' },
  'ps_merge.mode=visible': { verb: 'layer', op: 'merge_visible' },
  'ps_merge.mode=stamp': { verb: 'layer', op: 'stamp_visible' },
  'ps_group.op=create': { verb: 'layer', op: 'group' },
  'ps_group.op=delete': { verb: 'layer', op: 'delete' },
  'ps_group.op=add_layer': { verb: 'layer', op: 'reorder' },
  'ps_group.op=set_blend_mode': { verb: 'layer', op: 'set' },
  'ps_clipping_mask.op=create': { verb: 'layer', op: 'set' },
  'ps_clipping_mask.op=release': { verb: 'layer', op: 'set' },
  'gimp_layer.op=create_group': { verb: 'layer', op: 'group' },
  'gimp_layer.op=select': {
    retired: 'Every verb call names its layer; none acts on "the selected one".',
  },

  // ── history ──
  'gimp_checkpoint.op=create': { verb: 'history', op: 'checkpoint' },
  'gimp_checkpoint.op=list': { verb: 'inspect', op: 'history' },
};

/**
 * Tiers of what runs DIRECTLY: editors and ops whose bindings run the editor through its own typed
 * functions, with no tool in between (see `Binding.tool` in src/verbs/types.ts). Registered tools
 * keep their tiers in tool-tiers.ts. This module imports nothing at run time, so the editors and the
 * router can read it without loading the verb catalog.
 */
import type { Tier } from './tool-tiers.js';

/** Whether something of `tier` may run in `edition` (an unknown tier passes, as in tool-tiers.ts). */
export function tierAllows(tier: Tier | undefined, edition: Tier): boolean {
  if (tier === 'none') return false;
  if (tier === 'dev') return edition === 'dev';
  if (edition === 'community') return tier !== 'pro';
  // edition is 'pro' or 'dev' → community + pro tools both pass.
  return true;
}

/**
 * Editors whose ops run directly (no tool of their own in between, see `Binding.tool` in
 * src/verbs/types.ts), by edition. An editor missing here, or not allowed in this edition, never
 * shows as connected: a session with it switched on behaves as if it were off.
 */
export const EDITOR_TIERS: Readonly<Record<string, Tier>> = {
  photocraft: 'community',
  photoshop: 'community',
};

/**
 * Tiers of ops that run directly, keyed `<verb>_<op>_<editor>` (`<verb>_<editor>` for a verb
 * with no op field). Unlike TOOL_TIERS, a missing row FAILS CLOSED: the op is `'dev'`. So a new op
 * reaches a shipped build only when a row here promotes it, in the commit that records it working.
 */
export const OP_TIERS: Readonly<Record<string, Tier>> = {
  // open_photo
  open_photo_photocraft: 'community',
  // close_photo
  close_photo_photocraft: 'community',
  // inspect
  inspect_document_photocraft: 'community',
  inspect_layers_photocraft: 'community',
  inspect_history_photocraft: 'community',
  inspect_selection_photocraft: 'community',
  inspect_layer_photocraft: 'community',
  inspect_metadata_photocraft: 'community',
  inspect_smart_object_photocraft: 'community',
  inspect_fonts_photocraft: 'community',
  // preview
  preview_photocraft: 'community',
  // select
  select_all_photocraft: 'community',
  select_none_photocraft: 'community',
  select_invert_photocraft: 'community',
  select_subject_photocraft: 'community',
  select_sky_photocraft: 'community',
  select_rectangle_photocraft: 'community',
  select_ellipse_photocraft: 'community',
  select_polygon_photocraft: 'community',
  select_color_range_photocraft: 'community',
  select_luminance_range_photocraft: 'community',
  select_magic_wand_photocraft: 'community',
  select_layer_pixels_photocraft: 'community',
  select_skin_tones_photocraft: 'community',
  select_focus_area_photocraft: 'community',
  select_out_of_gamut_photocraft: 'community',
  select_object_photocraft: 'community',
  select_named_object_photocraft: 'community',
  // add_adjustment
  add_adjustment_saturation_photocraft: 'community',
  add_adjustment_color_temperature_photocraft: 'community',
  add_adjustment_curves_photocraft: 'community',
  add_adjustment_levels_photocraft: 'community',
  add_adjustment_exposure_photocraft: 'community',
  add_adjustment_brightness_contrast_photocraft: 'community',
  add_adjustment_hue_saturation_photocraft: 'community',
  add_adjustment_color_balance_photocraft: 'community',
  add_adjustment_vibrance_photocraft: 'community',
  add_adjustment_black_and_white_photocraft: 'community',
  add_adjustment_photo_filter_photocraft: 'community',
  add_adjustment_invert_photocraft: 'community',
  add_adjustment_posterize_photocraft: 'community',
  add_adjustment_threshold_photocraft: 'community',
  add_adjustment_gradient_map_photocraft: 'community',
  add_adjustment_channel_mixer_photocraft: 'community',
  add_adjustment_selective_color_photocraft: 'community',
  add_adjustment_color_lookup_photocraft: 'community',
  add_adjustment_clarity_photocraft: 'community',
  // layer
  layer_create_photocraft: 'community',
  layer_duplicate_photocraft: 'community',
  layer_delete_photocraft: 'community',
  layer_set_photocraft: 'community',
  layer_reorder_photocraft: 'community',
  layer_merge_down_photocraft: 'community',
  layer_merge_visible_photocraft: 'community',
  layer_stamp_visible_photocraft: 'community',
  layer_flatten_photocraft: 'community',
  layer_group_photocraft: 'community',
  layer_ungroup_photocraft: 'community',
  layer_rasterize_photocraft: 'community',
  layer_copy_selection_photocraft: 'community',
  // layer_mask
  layer_mask_create_photocraft: 'community',
  layer_mask_invert_photocraft: 'community',
  layer_mask_delete_photocraft: 'community',
  layer_mask_apply_photocraft: 'community',
  layer_mask_gradient_photocraft: 'community',
  layer_mask_set_photocraft: 'community',
  // history
  history_undo_photocraft: 'community',
  history_redo_photocraft: 'community',
  history_checkpoint_photocraft: 'community',
  history_restore_photocraft: 'community',
  history_delete_photocraft: 'community',
  // export_photo
  export_photo_photocraft: 'community',
  // actions
  actions_list_photocraft: 'community',
  actions_play_photocraft: 'community',
  // find_objects
  find_objects_photocraft: 'community',
  // retouch
  retouch_fill_photocraft: 'community',
  retouch_patch_photocraft: 'community',
  retouch_move_photocraft: 'community',
  retouch_heal_photocraft: 'community',
  retouch_clone_photocraft: 'community',
  retouch_spot_heal_photocraft: 'community',
  retouch_spot_heal_photoshop: 'dev',
  // read_scene
  read_scene_photocraft: 'community',
  // replace_sky
  replace_sky_replace_gimp: 'dev',
  replace_sky_replace_photocraft: 'dev',
  // relight
  relight_preview_photocraft: 'community',
  relight_render_photocraft: 'community',
  // paint
  paint_brush_photocraft: 'community',
  paint_pencil_photocraft: 'community',
  paint_eraser_photocraft: 'community',
  paint_dodge_photocraft: 'community',
  paint_burn_photocraft: 'community',
  paint_sponge_photocraft: 'community',
  paint_blur_photocraft: 'community',
  paint_sharpen_photocraft: 'community',
  paint_smudge_photocraft: 'community',
  // text
  text_create_photocraft: 'community',
  text_set_photocraft: 'community',
  // shape
  shape_rectangle_photocraft: 'community',
  shape_ellipse_photocraft: 'community',
  shape_line_photocraft: 'community',
  // path
  path_create_photocraft: 'community',
  path_from_selection_photocraft: 'community',
  path_to_selection_photocraft: 'community',
  path_stroke_photocraft: 'community',
  path_fill_photocraft: 'community',
  path_clip_photocraft: 'community',
  path_list_photocraft: 'community',
  path_delete_photocraft: 'community',
  // guides
  guides_add_photocraft: 'community',
  guides_layout_photocraft: 'community',
  guides_clear_photocraft: 'community',
  // layer_style
  layer_style_add_photocraft: 'community',
  layer_style_set_photocraft: 'community',
  layer_style_remove_photocraft: 'community',
  layer_style_clear_photocraft: 'community',
  layer_style_list_photocraft: 'community',
  // smart_object
  smart_object_convert_photocraft: 'community',
  smart_object_copy_photocraft: 'community',
  // transform_layer
  transform_layer_move_photocraft: 'community',
  transform_layer_scale_photocraft: 'community',
  transform_layer_fit_photocraft: 'community',
  transform_layer_rotate_photocraft: 'community',
  transform_layer_flip_photocraft: 'community',
  transform_layer_skew_photocraft: 'community',
  transform_layer_free_photocraft: 'community',
  transform_layer_distort_photocraft: 'community',
  // place_image
  place_image_file_photocraft: 'community',
  place_image_cut_out_photocraft: 'community',
  place_image_cut_out_photoshop: 'community',
  // apply_image
  apply_image_apply_photocraft: 'community',
  apply_image_calculations_photocraft: 'community',
  // modify_selection
  modify_selection_feather_photocraft: 'community',
  modify_selection_expand_photocraft: 'community',
  modify_selection_contract_photocraft: 'community',
  modify_selection_border_photocraft: 'community',
  modify_selection_smooth_photocraft: 'community',
  modify_selection_harden_photocraft: 'community',
  modify_selection_grow_photocraft: 'community',
  modify_selection_similar_photocraft: 'community',
  modify_selection_refine_edge_photocraft: 'community',
  modify_selection_refine_edge_gimp: 'dev',
  modify_selection_transform_photocraft: 'community',
  // saved_selection
  saved_selection_save_photocraft: 'community',
  saved_selection_load_photocraft: 'community',
  saved_selection_duplicate_photocraft: 'community',
  saved_selection_delete_photocraft: 'community',
  saved_selection_list_photocraft: 'community',
  saved_selection_import_photocraft: 'community',
  // new_canvas
  new_canvas_photocraft: 'community',
  // crop
  crop_photocraft: 'community',
  // resize
  resize_photocraft: 'community',
  // canvas_size
  canvas_size_photocraft: 'community',
  // transform_image
  transform_image_rotate_photocraft: 'community',
  transform_image_flip_photocraft: 'community',
  // convert_mode
  convert_mode_photocraft: 'community',
  // get_histogram
  get_histogram_photocraft: 'community',
  // compare
  compare_regions_photocraft: 'community',
  compare_layer_to_region_photocraft: 'community',
  compare_before_after_photocraft: 'community',
  compare_before_after_photoshop: 'dev',
  // selection_preview
  selection_preview_photocraft: 'community',
  // develop
  develop_adjust_layer_photocraft: 'community',
  develop_read_layer_photocraft: 'community',
  develop_open_raw_photocraft: 'community',
  // match_layer
  match_layer_photocraft: 'community',
  match_layer_photoshop: 'dev',
  // add_effect
  add_effect_gaussian_blur_photocraft: 'community',
  add_effect_motion_blur_photocraft: 'community',
  add_effect_lens_blur_photocraft: 'community',
  add_effect_radial_blur_photocraft: 'community',
  add_effect_surface_blur_photocraft: 'community',
  add_effect_box_blur_photocraft: 'community',
  add_effect_average_photocraft: 'community',
  add_effect_sharpen_photocraft: 'community',
  add_effect_smart_sharpen_photocraft: 'community',
  add_effect_high_pass_photocraft: 'community',
  add_effect_add_noise_photocraft: 'community',
  add_effect_grain_photocraft: 'community',
  add_effect_noise_reduction_photocraft: 'community',
  add_effect_median_photocraft: 'community',
  add_effect_dust_and_scratches_photocraft: 'community',
  add_effect_despeckle_photocraft: 'community',
  add_effect_pixelate_photocraft: 'community',
  add_effect_distort_photocraft: 'community',
  add_effect_stylize_photocraft: 'community',
  add_effect_render_photocraft: 'community',
  add_effect_maximum_photocraft: 'community',
  add_effect_minimum_photocraft: 'community',
  add_effect_offset_photocraft: 'community',
  add_effect_displace_photocraft: 'community',
  add_effect_oil_paint_photocraft: 'community',
  add_effect_vignette_photocraft: 'community',
  add_effect_shadows_highlights_photocraft: 'community',
  add_effect_color_lookup_photocraft: 'community',
  add_effect_equalize_photocraft: 'community',
  // manage_filters
  manage_filters_list_photocraft: 'community',
  manage_filters_show_photocraft: 'community',
  manage_filters_hide_photocraft: 'community',
  manage_filters_remove_photocraft: 'community',
  manage_filters_set_blend_photocraft: 'community',
  // bake
  bake_in_place_photocraft: 'community',
  bake_new_layer_photocraft: 'community',
  // fill
  fill_color_photocraft: 'community',
  fill_color_layer_photocraft: 'community',
  fill_gradient_layer_photocraft: 'community',
};

/** The OP_TIERS key for one op in one editor. */
export function opTierKey(verb: string, op: string, editor: string): string {
  return op === 'default' ? `${verb}_${editor}` : `${verb}_${op}_${editor}`;
}

/** Whether a directly run editor may be used at all in this edition. */
export function isEditorAllowedInEdition(editor: string, edition: Tier): boolean {
  return tierAllows(EDITOR_TIERS[editor] ?? 'dev', edition);
}

/** Whether a directly run op may run in this edition: its editor's tier and its own. */
export function isOpAllowedInEdition(
  verb: string,
  op: string,
  editor: string,
  edition: Tier
): boolean {
  return (
    isEditorAllowedInEdition(editor, edition) &&
    tierAllows(OP_TIERS[opTierKey(verb, op, editor)] ?? 'dev', edition)
  );
}

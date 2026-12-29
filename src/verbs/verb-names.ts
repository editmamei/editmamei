/**
 * Verb names as plain data, with no runtime imports: the Desktop's webview bundles this file and
 * `core/tool-groups.ts`, and `catalog.ts` would pull every editor binding and Node's own modules
 * in with it. A test checks this list against `catalog.verbFamilies()`. It imports nothing, so
 * the chat's shared core can carry it alone.
 */

/** The verb families: how the surface is grouped for discovery. */
export type FamilyId =
  'help' | 'photos' | 'editing' | 'design' | 'video' | 'mindsets' | 'automation' | 'hosting';

/** [verb, family] for every verb the engine defines, core, generated and host-only. */
export const VERB_FAMILIES: readonly (readonly [string, FamilyId])[] = [
  ['plan_edit', 'mindsets'],
  ['my_mindset', 'mindsets'],
  ['edit_set', 'mindsets'],
  ['warp_layer', 'editing'],
  ['status', 'help'],
  ['tool_guide', 'help'],
  ['open_photo', 'photos'],
  ['close_photo', 'photos'],
  ['inspect', 'photos'],
  ['preview', 'photos'],
  ['select', 'editing'],
  ['add_adjustment', 'editing'],
  ['layer', 'editing'],
  ['layer_mask', 'editing'],
  ['export_photo', 'photos'],
  ['history', 'photos'],
  ['run_steps', 'automation'],
  ['actions', 'automation'],
  ['batch', 'automation'],
  ['retouch', 'editing'],
  ['find_objects', 'editing'],
  ['read_scene', 'editing'],
  ['relight', 'editing'],
  ['replace_sky', 'editing'],
  ['text', 'design'],
  ['shape', 'design'],
  ['path', 'design'],
  ['guides', 'design'],
  ['paint', 'design'],
  ['layer_style', 'editing'],
  ['smart_object', 'editing'],
  ['transform_layer', 'editing'],
  ['place_image', 'editing'],
  ['apply_image', 'editing'],
  ['modify_selection', 'editing'],
  ['saved_selection', 'editing'],
  ['new_canvas', 'photos'],
  ['crop', 'photos'],
  ['resize', 'photos'],
  ['canvas_size', 'photos'],
  ['transform_image', 'photos'],
  ['convert_mode', 'photos'],
  ['get_histogram', 'photos'],
  ['compare', 'photos'],
  ['selection_preview', 'editing'],
  ['add_effect', 'editing'],
  ['manage_filters', 'editing'],
  ['bake', 'editing'],
  ['fill', 'design'],
  ['match_layer', 'editing'],
  ['develop', 'editing'],
  ['request_upload', 'hosting'],
  ['my_photos', 'hosting'],
  ['share_edit', 'hosting'],
  ['check_job', 'hosting'],
  ['mark_up', 'photos'],
  ['apply_look', 'mindsets'],
  ['my_looks', 'mindsets'],
  ['make', 'design'],
  ['crop_for_platform', 'design'],
  ['product_shot', 'design'],
  ['check_listing', 'design'],
  ['remove_object', 'editing'],
  ['recolor', 'editing'],
];

/** Tools that stay on the surface under their own names: raw escape hatches. */
export const ESCAPE_HATCHES: readonly string[] = [
  'execute_script',
  'list_folder',
  'report_problem',
];

/** The family of each tool served under its own name, so every tool on the surface sits in one. */
export const TOOL_FAMILIES: Readonly<Record<string, FamilyId>> = {
  report_problem: 'help',
  list_folder: 'photos',
  make_graphic: 'design',
  make_video: 'video',
  make_sound: 'video',
  make_font: 'design',
  execute_script: 'automation',
};

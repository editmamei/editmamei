/**
 * The verb catalog: every verb, written once (plan sections 3.1 and 4). Phase 0's frozen list.
 *
 * Core verbs have hand-written, editor-neutral schemas. The rest are "generated": their schema is
 * the schema of the tool they replace in their primary editor (the first listed in `from`), with
 * the editor's own document field swapped for `document`. A generated verb runs in another editor
 * only through an explicit binding, or a passthrough that refuses any field that editor lacks.
 */
import { documentField } from './documents.js';
import { FAMILY_VERBS, FAMILY_VERB_NAMES } from './families/index.js';
import {
  EDIT_SET_DESCRIPTION,
  EDIT_SET_INPUT,
  MY_MINDSET_DESCRIPTION,
  MY_MINDSET_INPUT,
  PLAN_EDIT_DESCRIPTION,
  PLAN_EDIT_INPUT,
  WARP_LAYER_DESCRIPTION,
  WARP_LAYER_INPUT,
} from './pro-schemas.js';
import { guidePointer } from './guide-text.js';
import type { EditorId, FamilyId, FamilyInfo, OpSpec, VerbGuide, VerbSpec } from './types.js';

/**
 * Each tool sits in the family of what it works on, the way an editor's menus split, and a family
 * holds everything on its subject, its main tool included. Help holds only what the server needs
 * to work (status, the tool guide, problem reports), never an edit.
 */
export const FAMILIES: Record<FamilyId, FamilyInfo> = {
  help: {
    id: 'help',
    title: 'Help',
    purpose: 'Status, how to call a tool, and reporting a problem: what the server needs to work.',
  },
  document: {
    id: 'document',
    title: 'Photo and canvas',
    purpose:
      'Open, close, export; new canvas, crop, resize, canvas size, rotate or flip, color mode; undo and checkpoints.',
  },
  look: {
    id: 'look',
    title: 'Look and check',
    purpose:
      'Inspect documents and layers, preview, histograms, before/after, see the selection, mark a spot.',
  },
  selection: {
    id: 'selection',
    title: 'Selection',
    purpose:
      'Select by shape, color, subject or sky; grow, shrink, feather, smooth; saved selections.',
  },
  layers: {
    id: 'layers',
    title: 'Layers and masks',
    purpose:
      'Create, arrange and merge layers; masks, styles, smart objects; move, scale or warp; place images; channel blends.',
  },
  adjust: {
    id: 'adjust',
    title: 'Tone and color',
    purpose: 'Adjustment layers, Camera Raw and raw development, matching a layer to its scene.',
  },
  effects: {
    id: 'effects',
    title: 'Filters and effects',
    purpose:
      'Blur, sharpen, noise, grain, stylize and other filters; live filter stacks; baking them in.',
  },
  retouch: {
    id: 'retouch',
    title: 'Retouch and objects',
    purpose: 'Heal, clone and remove; recolor objects; find objects.',
  },
  text: {
    id: 'text',
    title: 'Text and drawing',
    purpose: 'Text, shapes, paths, guides, brush strokes and fills.',
  },
  scene: {
    id: 'scene',
    title: 'Scene understanding',
    purpose: 'Read the scene, find landmarks, place things in it, relight, replace the sky.',
  },
  mindsets: {
    id: 'mindsets',
    title: 'Mindsets',
    purpose: 'Plan and review an edit the way a chosen kind of editor would.',
  },
  recipes: {
    id: 'recipes',
    title: 'Recipes',
    purpose: 'Saved looks, social formats, product shots and listing checks.',
  },
  automation: {
    id: 'automation',
    title: 'Automation',
    purpose: 'Run several steps in one call, run a recipe over many files, play recorded actions.',
  },
  hosting: {
    id: 'hosting',
    title: 'Hosting',
    purpose: 'Uploads, your photos, sharing and background jobs, where a host offers them.',
  },
};

/** Pro ops: declared here, their code supplied by a module's op provider. */
const proOps = (...names: string[]): OpSpec[] =>
  names.map((name) => ({ name, consistency: 'n/a', tier: 'pro' }));

// ─────────────────────────────────────────────────────────────────────────────
// Core verbs: hand-written, editor-neutral
// ─────────────────────────────────────────────────────────────────────────────

const CORE: VerbSpec[] = [
  // Pro verbs: the engine owns the schema, a module supplies the ops (providers.ts).
  {
    name: 'plan_edit',
    family: 'mindsets',
    title: 'Plan an edit',
    description:
      "Needs Editmamei Pro. Plan and review a photo edit with a mindset: a whole editor's way of " +
      'working (goals, method, ethics, voice), not a filter or a preset. Use it when the user asks ' +
      "for a way of editing, a photographer's eye or a style, or just wants the photo to look better.\n" +
      "op=find: which mindset fits the user's own words.\n" +
      'op=plan: take on a mindset for the document; without one it lists the cast and what each ' +
      'suits. Later edits return its notes.\n' +
      'op=review: critique the document through its mindset, or compare 2 to 4 versions. Call it ' +
      'before calling an edit done.\n' +
      'Changes nothing in the photo.' +
      guidePointer('plan_edit'),
    guide: { notes: [PLAN_EDIT_DESCRIPTION] },
    opField: 'op',
    ops: [
      { name: 'find', consistency: 'n/a', tier: 'pro', scope: 'none' },
      ...proOps('plan', 'review'),
    ],
    input: PLAN_EDIT_INPUT,
    scope: 'document',
    activity: 'read',
    replaces: ['ps_plan_edit', 'gimp_plan_edit'],
  },
  {
    name: 'my_mindset',
    family: 'mindsets',
    title: 'Your mindset',
    description:
      "Needs Editmamei Pro. Build, keep and manage the user's own mindsets: their way of editing, " +
      "made from the built-in mindsets' parts and kept on this computer as .mindset files. Use a " +
      'saved one with plan_edit or edit_set my_mindset.\n' +
      'op=build: start here; shows the builder form.\n' +
      "op=questions: the builder's questions, to ask in your own words.\n" +
      'op=save, list, show, delete: keep, list, read or remove one (at most 10).\n' +
      'Changes nothing in any photo.' +
      guidePointer('my_mindset'),
    guide: { notes: [MY_MINDSET_DESCRIPTION] },
    opField: 'op',
    ops: proOps('questions', 'build', 'save', 'list', 'show', 'delete'),
    input: MY_MINDSET_INPUT,
    scope: 'none',
    destructive: true,
    activity: 'meta',
    replaces: ['ps_my_mindset', 'gimp_my_mindset'],
  },
  {
    name: 'edit_set',
    family: 'mindsets',
    title: 'Edit a set consistently',
    description: 'Needs Editmamei Pro. ' + EDIT_SET_DESCRIPTION,
    opField: 'op',
    ops: proOps('start', 'refit', 'review', 'status'),
    input: EDIT_SET_INPUT,
    scope: 'none',
    activity: 'mutate',
    replaces: ['ps_edit_photo_set', 'gimp_edit_photo_set'],
  },
  {
    name: 'warp_layer',
    family: 'layers',
    title: 'Warp a layer',
    description: 'Needs Editmamei Pro. ' + WARP_LAYER_DESCRIPTION + guidePointer('warp_layer'),
    guide: {},
    opField: 'mode',
    ops: proOps('style', 'mesh', 'outline'),
    input: WARP_LAYER_INPUT,
    scope: 'document',
    activity: 'mutate',
    replaces: [
      'ps_warp_layer',
      'ps_warp_layer_mesh',
      'ps_warp_layer_along',
      'ps_warp_layer_region',
      'ps_warp_layer_to',
    ],
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// Generated verbs: the schema of the tool they replace in their primary editor
// ─────────────────────────────────────────────────────────────────────────────

/** A generated verb: its legacy tool per editor (the first key is the primary). */
export interface GeneratedVerb {
  name: string;
  family: FamilyId;
  title: string;
  from: Partial<Record<EditorId, string>>;
  /** Other legacy tools folded in (named for the legacy-name map only). */
  alsoReplaces?: string[];
  activity: VerbSpec['activity'];
  consistency?: OpSpec['consistency'];
  /** Description override; otherwise the primary tool's description, made neutral. */
  description?: string;
  /** Served lean, with the tool's own description moved into the guide (guide.ts). */
  guide?: VerbGuide;
  /** Scope override: a verb over files or settings, not the open document. */
  scope?: VerbSpec['scope'];
  /**
   * Each editor's op field when they differ. A secondary editor's entry picks its op field even
   * when it isn't marked required; the primary's entry is what migration renames it to.
   */
  opFields?: Partial<Record<EditorId, string>>;
}

const GENERATED_ALL: GeneratedVerb[] = [
  // Photo and canvas
  {
    name: 'new_canvas',
    family: 'document',
    title: 'New canvas',
    from: { gimp: 'gimp_create_document', photoshop: 'ps_create_document' },
    activity: 'mutate',
  },
  {
    name: 'crop',
    family: 'document',
    title: 'Crop',
    from: { gimp: 'gimp_crop_document', photoshop: 'ps_crop_document' },
    activity: 'mutate',
    consistency: 'exact',
  },
  {
    name: 'resize',
    family: 'document',
    title: 'Resize',
    from: { gimp: 'gimp_resize_image', photoshop: 'ps_resize_image' },
    activity: 'mutate',
    consistency: 'calibrated',
  },
  {
    name: 'canvas_size',
    family: 'document',
    title: 'Canvas size',
    from: { gimp: 'gimp_canvas' },
    activity: 'mutate',
    consistency: 'exact',
  },
  {
    name: 'transform_image',
    family: 'document',
    title: 'Rotate or flip the image',
    from: { gimp: 'gimp_transform_canvas', photoshop: 'ps_transform_canvas' },
    activity: 'mutate',
    consistency: 'exact',
  },
  {
    name: 'convert_mode',
    family: 'document',
    title: 'Color mode and profile',
    from: { gimp: 'gimp_convert_image_mode', photoshop: 'ps_convert_image_mode' },
    activity: 'mutate',
  },
  // Look and check
  {
    name: 'get_histogram',
    family: 'look',
    title: 'Histogram',
    from: { gimp: 'gimp_get_histogram', photoshop: 'ps_get_histogram' },
    activity: 'read',
  },
  {
    name: 'compare',
    family: 'look',
    title: 'Compare',
    from: { gimp: 'gimp_compare', photoshop: 'ps_compare_regions' },
    alsoReplaces: ['ps_get_layer_bounds_diff'],
    activity: 'read',
  },
  {
    name: 'selection_preview',
    family: 'look',
    title: 'See the selection',
    from: { gimp: 'gimp_get_selection_preview', photoshop: 'ps_get_selection_preview' },
    activity: 'read',
  },
  // Filters and effects, fills, tone and color
  {
    name: 'add_effect',
    family: 'effects',
    title: 'Add an effect',
    from: { gimp: 'gimp_add_effect', photoshop: 'ps_filter' },
    opFields: { gimp: 'type', photoshop: 'kind' },
    activity: 'mutate',
    consistency: 'intent',
  },
  {
    name: 'manage_filters',
    family: 'effects',
    title: 'Live filters',
    from: { gimp: 'gimp_filter' },
    activity: 'mutate',
  },
  {
    name: 'bake',
    family: 'effects',
    title: 'Bake',
    from: { gimp: 'gimp_bake', photoshop: 'ps_bake_layer' },
    activity: 'mutate',
  },
  {
    name: 'fill',
    family: 'text',
    title: 'Fill',
    // A new fill layer in both: Photoshop's ps_fill_layer paints the active layer's pixels instead,
    // a different meaning, so it stays a tool of its own.
    from: { gimp: 'gimp_fill', photoshop: 'ps_add_fill_layer' },
    opFields: { gimp: 'op', photoshop: 'fill_type' },
    activity: 'mutate',
    consistency: 'exact',
  },
  {
    name: 'match_layer',
    family: 'adjust',
    title: 'Match colors',
    from: { gimp: 'gimp_match_layer' },
    activity: 'mutate',
    consistency: 'intent',
  },
  {
    name: 'develop',
    family: 'adjust',
    title: 'Develop raw',
    from: { photoshop: 'ps_develop_raw' },
    alsoReplaces: ['ps_apply_camera_raw'],
    activity: 'mutate',
    consistency: 'intent',
  },
  // Layers and masks
  {
    name: 'layer_style',
    family: 'layers',
    title: 'Layer style',
    from: { photoshop: 'ps_add_layer_style' },
    activity: 'mutate',
  },
  {
    name: 'smart_object',
    family: 'layers',
    title: 'Smart object',
    from: { photoshop: 'ps_convert_to_smart_object' },
    activity: 'mutate',
  },
  {
    name: 'transform_layer',
    family: 'layers',
    title: 'Move, scale or rotate a layer',
    from: { gimp: 'gimp_transform_layer', photoshop: 'ps_transform_layer' },
    activity: 'mutate',
    consistency: 'exact',
  },
  {
    name: 'place_image',
    family: 'layers',
    title: 'Place an image',
    from: { gimp: 'gimp_place_image', photoshop: 'ps_place_image' },
    activity: 'mutate',
  },
  {
    name: 'apply_image',
    family: 'layers',
    title: 'Apply image',
    from: { photoshop: 'ps_apply_image' },
    alsoReplaces: ['ps_calculations'],
    activity: 'mutate',
  },
  // Selection
  {
    name: 'modify_selection',
    family: 'selection',
    title: 'Modify the selection',
    from: { gimp: 'gimp_modify_selection', photoshop: 'ps_modify_selection' },
    activity: 'mutate',
    consistency: 'calibrated',
  },
  // Retouch
  {
    name: 'edit_object',
    family: 'retouch',
    title: 'Remove, isolate or spotlight an object',
    from: { photoshop: 'ps_edit_object' },
    activity: 'mutate',
    consistency: 'intent',
  },
  {
    name: 'retouch',
    family: 'retouch',
    title: 'Retouch',
    from: { gimp: 'gimp_retouch', photoshop: 'ps_retouch' },
    alsoReplaces: ['ps_portrait_touchup'],
    activity: 'mutate',
    consistency: 'intent',
  },
  {
    name: 'find_objects',
    family: 'retouch',
    title: 'Find objects',
    from: { photoshop: 'ps_detect' },
    activity: 'read',
  },
  // Text and drawing
  {
    name: 'text',
    family: 'text',
    title: 'Text',
    from: { gimp: 'gimp_text', photoshop: 'ps_text' },
    activity: 'mutate',
  },
  {
    name: 'shape',
    family: 'text',
    title: 'Shapes',
    from: { photoshop: 'ps_shape' },
    activity: 'mutate',
  },
  {
    name: 'path',
    family: 'text',
    title: 'Paths',
    from: { photoshop: 'ps_path' },
    activity: 'mutate',
  },
  {
    name: 'guides',
    family: 'text',
    title: 'Guides',
    from: { photoshop: 'ps_guides' },
    activity: 'mutate',
  },
  {
    name: 'text_on_object',
    family: 'text',
    title: 'Text on an object',
    from: { photoshop: 'ps_add_text_to_object' },
    activity: 'mutate',
  },
  {
    name: 'paint',
    family: 'text',
    title: 'Brush strokes',
    from: { photoshop: 'ps_apply_brush_stroke' },
    alsoReplaces: ['ps_stroke_face_contour'],
    activity: 'mutate',
  },
  // Scene understanding
  {
    name: 'read_scene',
    family: 'scene',
    title: 'Read the scene',
    from: { photoshop: 'ps_read_scene' },
    activity: 'read',
  },
  {
    name: 'relight',
    family: 'scene',
    title: 'Relight',
    from: { photoshop: 'ps_relight' },
    activity: 'mutate',
  },
  {
    name: 'replace_sky',
    family: 'scene',
    title: 'Replace the sky',
    from: { photoshop: 'ps_replace_sky' },
    activity: 'mutate',
  },
  // Automation
  {
    name: 'batch',
    family: 'automation',
    title: 'Run a recipe over many files',
    from: { photoshop: 'ps_batch', gimp: 'gimp_batch' },
    activity: 'kept_work',
    scope: 'none',
    description:
      "Run one recipe over many files in the editor's own batch loop, with no tool call per file. " +
      'Use it instead of looping open, crop, export and close when the same few steps apply to many ' +
      'files. It cannot mask, retouch or adjust each file on its own terms.\n' +
      'op=preview: what would happen, touching nothing. Use it first.\n' +
      'op=export_action: the recipe as a Photoshop action file.\n' +
      'op=run: does the work in chunks; call again with next_offset until it comes back null.',
    guide: {},
  },
];

/** Generated verbs not yet written by hand in a family. */
export const GENERATED: GeneratedVerb[] = GENERATED_ALL.filter(
  (g) => !FAMILY_VERB_NAMES.has(g.name)
);

/**
 * Tools that kept their job and lost their editor prefix in 2.0. The old name is refused with the
 * new one, and a call converts exactly: same fields.
 */
export const RENAMED_TOOLS: Readonly<Record<string, string>> = {
  ps_execute_script: 'execute_script',
  ps_report_problem: 'report_problem',
};

export { ESCAPE_HATCHES, TOOL_FAMILIES } from './verb-names.js';

/**
 * Tools that need no editor and already carry a verb's name (Pro, beta track): they stay under
 * their own names on the verbs surface.
 */
export const OWN_NAME_TOOLS: readonly string[] = ['make_graphic', 'make_video', 'make_sound'];

/**
 * Old names folded into a verb or an own-name tool for migration hints only: no binding runs them
 * yet, so they stay callable: the beta-track module's older names.
 */
export const HINT_RENAMES: Readonly<Record<string, string>> = {
  ps_compose: 'make_graphic',
  gimp_compose: 'make_graphic',
  ps_make_video: 'make_video',
};

/**
 * Verbs defined here but run only by a host or the Pro module, which supplies their ops
 * (decision 5): listed in the catalog, registered only where an op provider exists.
 */
export const HOST_ONLY: { name: string; family: FamilyId; title: string }[] = [
  { name: 'request_upload', family: 'hosting', title: 'Upload photos' },
  { name: 'my_photos', family: 'hosting', title: 'Your photos' },
  { name: 'share_edit', family: 'hosting', title: 'Share an edit' },
  { name: 'check_job', family: 'hosting', title: 'Check a background job' },
  { name: 'find_mindset', family: 'mindsets', title: 'Find a mindset' },
  { name: 'review_edit', family: 'mindsets', title: 'Review an edit' },
  { name: 'mark_up', family: 'look', title: 'Mark up a photo' },
  { name: 'apply_look', family: 'recipes', title: 'Apply a look' },
  { name: 'my_looks', family: 'recipes', title: 'Your looks' },
  {
    name: 'make',
    family: 'recipes',
    title: 'Make a format (meme, story, grid, carousel, sticker)',
  },
  { name: 'crop_for_platform', family: 'recipes', title: 'Crop for a platform' },
  { name: 'product_shot', family: 'recipes', title: 'Product shot' },
  { name: 'check_listing', family: 'recipes', title: 'Check a listing photo' },
  { name: 'remove_object', family: 'retouch', title: 'Remove an object' },
  { name: 'recolor', family: 'retouch', title: 'Recolor an object' },
];

/** Every hand-written verb: the new-form families, then the rest not yet moved to one. */
export const CORE_VERBS: readonly VerbSpec[] = [
  ...CORE.filter((v) => !FAMILY_VERB_NAMES.has(v.name)),
  ...FAMILY_VERBS,
];

/** Every verb name the engine defines, core, generated and host-only. */
export const ALL_VERB_NAMES: readonly string[] = [
  ...CORE_VERBS.map((v) => v.name),
  ...GENERATED.map((g) => g.name),
  ...HOST_ONLY.map((h) => h.name),
];

/** [verb, family] for every verb the engine defines. */
export function verbFamilies(): [string, FamilyId][] {
  return [
    ...CORE_VERBS.map((v) => [v.name, v.family] as [string, FamilyId]),
    ...GENERATED.map((g) => [g.name, g.family] as [string, FamilyId]),
    ...HOST_ONLY.map((h) => [h.name, h.family] as [string, FamilyId]),
  ];
}

/** Verbs that only hand work to other tools (counted through their inner calls, not twice). */
export function wrapperVerbs(): string[] {
  return [...ALL_VERB_NAMES];
}

export { documentField };

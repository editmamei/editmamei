/**
 * Per-tool activity classification: which successful calls count as an edit, which count as
 * kept work, and which are neither. The telemetry client uses it for `edits_ok` / `kept_work`
 * in the session summary (`src/telemetry/activity.ts` re-exports it), and CE code that needs to
 * name one of those tools imports it from here: `RAW_DEVELOP_TOOL` and `CAMERA_RAW_TOOL` for the
 * host's raw-develop tracking (`src/core/server.ts`) and its advisory text.
 *
 * It lives in `core/`, beside `tool-tiers.ts` and `tool-groups.ts`, because it is the same kind
 * of table: an inventory that names every tool, Pro tools included, by construction. The
 * Pro-name scans (the allowlist in `tests/helpers/pro-name-allowlist.ts`) exempt these inventory
 * files wholesale; anywhere else in the CE build, a Pro tool name as a string literal is a
 * leak. Keep Pro names out of every other CE-shipped file by importing from here.
 *
 * The telemetry aggregation service applies the SAME classification for its own rollups — the
 * two must change together whenever either changes. All three lists below must also be
 * reconciled against `src/core/tool-tiers.ts` whenever the tool roster changes: a tool added
 * there and forgotten here silently falls through to the DEFAULT classification, not a
 * neutral one. An edit is a successful call to a tool that changes the open document's state
 * (pixels, layers, selection, guides); everything else is not an edit. READ_ONLY_TOOLS /
 * KEPT_WORK_TOOLS / MUTATING_TOOLS together must be EXHAUSTIVE, because any tool absent from
 * all three counts as an edit (`edits_ok`) the moment it succeeds, whether or not it actually
 * reads-only. `tests/telemetry/activity.test.ts` enforces the exhaustiveness against the live
 * tool-tiers roster, so an unclassified new tool fails the suite until it's assigned to one of
 * the three.
 */

import { changingVerbs, wrapperVerbs } from '../verbs/catalog.js';

/** The tool that runs a whole script, whose code Feature details reads names from. */
export const SCRIPT_TOOL = 'execute_script';

/**
 * The usage event's tool name for a changing Photoshop verb call made only of direct scripts (no
 * ps_ tool ran, so nothing else records the work). Not a registered tool; counts as an edit.
 */
export const VERB_SCRIPT_TOOL = 'ps_verb_script';

/**
 * Tools that run a saved recipe (a batch, sequence, or recorded Action). An overlay,
 * not a fourth class: these also sit in READ_ONLY_TOOLS or MUTATING_TOOLS. The telemetry
 * service counts successful calls to them as recipe runs and mirrors this list, so the two
 * must change together.
 */
export const RECIPE_TOOLS: ReadonlySet<string> = new Set([
  'ps_batch',
  'ps_sequence',
  'ps_play_action',
  'gimp_batch',
]);

/** Ceiling for `UsageEvent.items` — matches the server's per-call bound. */
export const MAX_CALL_ITEMS = 10_000;

/** A sequence step that puts a new document in front of the steps after it. */
const DOCUMENT_OPENING_STEPS: ReadonlySet<string> = new Set([
  'ps_open_document',
  'ps_create_document',
  'ps_develop_raw',
  'gimp_open_document',
  'gimp_create_document',
]);

/**
 * How many documents a batch or sequence call processed, read from the tool's RESULT and never
 * its arguments. Undefined for every other tool, for a failed call, and when no document was
 * processed: the server's lower bound is 1, and one bad value rejects the whole batch.
 *
 * `ps_batch` and `gimp_batch` report their own count. `ps_sequence` doesn't, so it is the steps
 * that opened a document, or 1 when steps ran on whatever was already open.
 */
export function itemsFromResult(
  tool: string,
  result: { isError?: boolean; structuredContent?: unknown } | undefined
): number | undefined {
  if (!result || result.isError) return undefined;
  const sc = result.structuredContent as { files_processed?: unknown; steps?: unknown } | undefined;
  let items: unknown;
  if (tool === 'ps_batch' || tool === 'gimp_batch') {
    items = sc?.files_processed;
  } else if (tool === 'ps_sequence' && Array.isArray(sc?.steps)) {
    const ran = (sc.steps as { tool?: unknown; ok?: unknown }[]).filter((s) => s?.ok === true);
    const opened = ran.filter(
      (s) => typeof s.tool === 'string' && DOCUMENT_OPENING_STEPS.has(s.tool)
    ).length;
    items = ran.length === 0 ? 0 : Math.max(1, opened);
  }
  if (typeof items !== 'number' || !Number.isInteger(items) || items < 1) return undefined;
  return Math.min(items, MAX_CALL_ITEMS);
}

/**
 * Tools whose successful call reads state without changing the document — used to decide
 * `edits_ok` (a successful call outside this set). See the module doc comment above for the
 * server-sync + exhaustiveness discipline this list is held to.
 */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  // Orchestration wrappers. NOT reads — but neutral for edits_ok, which counts
  // any successful call OUTSIDE this set. Their steps dispatch through
  // host.invokeTool into registry.execute, whose `finally` fires onCall for
  // nested dispatches too, so every inner step is already counted on its own.
  // Counting the wrapper as well added one phantom edit per call, inflating by
  // an amount that scaled with step count rather than a constant offset.
  // The telemetry aggregation service mirrors this list and must carry every
  // wrapper entry, or the session summary and the server-side rollups disagree.
  'ps_sequence',
  'ps_batch',
  // Engine 2 verbs: wrappers in the same sense. A verb runs the editor's own tools through
  // invokeTool, and those inner calls are what count. Generated from the verb catalog.
  // PhotoCraft's are the exception: see PHOTOCRAFT_EDIT_VERBS.
  ...wrapperVerbs(),
  'ps_ping',
  'ps_overview',
  'ps_list_capabilities',
  'ps_get_preview',
  'ps_get_selection_preview',
  'ps_get_histogram',
  'ps_inspect',
  'ps_read_scene',
  'ps_compare_regions',
  'ps_get_layer_bounds_diff',
  'ps_list_actions',
  'report_problem',
  'list_folder',
  'ps_detect',
  'ps_detect_landmarks',
  // ps_document — only op=list/activate reach telemetry as this tool name; neither
  // touches pixels (list reads state, activate just switches the active document).
  'ps_document',
  'ps_resolve_placement',
  // Transition rows, delete next release (see tool-tiers.ts). Never registered: tier 'none'.
  'ps_template_list',
  'ps_template_recall',
  'ps_template_verify',
  'ps_template_save',
  'ps_template_delete',
  'ps_template_create_evidence',

  // gimp_* read-only twins — mirrors the ps_* rows above one for one.
  'gimp_ping',
  'gimp_overview',
  'gimp_inspect',
  'gimp_get_preview',
  'gimp_get_histogram',
  'gimp_compare',
  'gimp_get_selection_preview',
  // Orchestration wrappers, neutral for the same reason as ps_sequence / ps_batch above. This
  // holds only while they make every document change through host.invokeTool, so that each
  // step is counted on its own; a wrapper that edits the document directly belongs in
  // MUTATING_TOOLS instead.
  'gimp_batch',
  // Transition rows, delete next release (see tool-tiers.ts). Never registered: tier 'none'.
  'gimp_look',
  'gimp_preset_look',
  // These change no document.
  'ps_plan_edit',
  'gimp_plan_edit',
  'ps_my_mindset',
  'gimp_my_mindset',
  // Edit sets run other tools through host.invokeTool, so each step is counted on its own.
  'ps_edit_photo_set',
  'gimp_edit_photo_set',
]);

/**
 * Tools whose successful call writes the result to disk outside the open document — used to
 * decide `kept_work` (a successful call in this set). Mirrored on the server; keep in sync
 * the same way as READ_ONLY_TOOLS above.
 */
export const KEPT_WORK_TOOLS: ReadonlySet<string> = new Set([
  'ps_export',
  'ps_save_psd',
  // gimp_* twins — gimp_export flattens+writes a deliverable; gimp_save_xcf
  // saves the live document with its filters still re-editable, same as
  // ps_save_psd.
  'gimp_export',
  'gimp_save_xcf',
]);

/**
 * Every other registered tool — a successful call to one of these is an edit (`edits_ok`).
 * Explicit rather than left implicit so the exhaustiveness test can catch a newly-added tool
 * that was never classified at all: without this list, an unclassified tool would silently
 * fall through to the (correct, fail-open) edit default with no test ever failing.
 */
export const MUTATING_TOOLS: ReadonlySet<string> = new Set([
  // action / batch / scripting. KNOWN BIAS, same shape as ps_develop_raw below: both of
  // these run caller-supplied work, so a script or action that only reads still counts as
  // an edit. Name-shaped classification cannot see inside them.
  'ps_play_action',
  'execute_script',

  // adjustment
  'ps_add_adjustment_layer',
  'ps_apply_adjustment',

  // document lifecycle (ps_document's list/activate ops are read-only — see READ_ONLY_TOOLS)
  'ps_create_document',
  'ps_close_document',
  'ps_open_document',
  // Develops a raw FILE and then opens it — document lifecycle, same as the
  // line above. KNOWN BIAS: classification is per tool NAME, but this tool's
  // mode='read' only inspects a sidecar and develops nothing, so a read-probe
  // counts as an edit. The server's pending-develop flag already discriminates
  // on `opened === true`; this set cannot, being name-shaped.
  'ps_develop_raw',

  // filter / group / clipping. ps_filter also has a read-only `list` op — SAME KNOWN BIAS
  // as ps_play_action/execute_script above: classification is per tool NAME, so a
  // list-only call still counts as an edit.
  'ps_filter',
  'ps_group',
  'ps_clipping_mask',

  // history. These move the document, so they are edits by this set's test, but they
  // move it BACKWARD as often as forward — an undo-heavy session inflates edits_ok
  // without producing more finished work. kept_work is the counter to trust there.
  'ps_undo',
  'ps_redo',

  // placement / image
  'ps_place_image',
  // make_graphic: a layout built as layers. Some ops only measure, which a name cannot tell (the same bias as the script tools).
  'make_graphic',
  // make_video: renders a video; its preview op only measures (same name-bias).
  'make_video',
  // make_sound: renders a track; its preview op only measures (same name-bias).
  'make_sound',
  // make_font: draws and saves a font; its list and guide ops only read (same name-bias).
  'make_font',
  'ps_resize_image',
  'ps_crop_document',
  'ps_convert_image_mode',

  // layer ordering / properties / lifecycle
  'ps_move_layer_to_position',
  'ps_convert_to_smart_object',
  'ps_rasterize_layer',
  'ps_set_layer',
  'ps_duplicate_layer',
  'ps_copy_to_new_layer',
  'ps_merge',
  'ps_bake_layer',
  'ps_add_layer_style',
  'ps_create_layer',
  'ps_delete_layer',
  'ps_fill_layer',
  'ps_add_fill_layer',
  'ps_select_layer', // a selection tool — see the ps_select* group below
  'ps_transform_layer',

  // warp / canvas / guides
  'ps_warp_layer',
  'ps_warp_layer_mesh',
  'ps_warp_layer_along',
  'ps_warp_layer_region',
  'ps_warp_layer_to',
  'ps_apply_camera_raw',
  'ps_transform_canvas',
  'ps_guides',

  // retouch / brush / detection-driven edits
  'ps_retouch',
  'ps_apply_brush_stroke',
  'ps_portrait_touchup',
  'ps_select_face_feature',
  'ps_stroke_face_contour',
  // Relight adds a new Relight layer above the source.
  'ps_relight',
  'ps_generative_remove',

  // selection tools — every ps_select* variant, plus modify/save-load-channel and layer
  // masks, changes the document's selection state even when nothing else about the
  // pixels/layers moves.
  'ps_select_by_reference',
  'ps_select',
  'ps_select_subject',
  'ps_select_sky',
  'ps_select_subject_instance',
  'ps_select_object',
  'ps_replace_sky',
  'ps_modify_selection',
  'ps_selection_channel',
  'ps_layer_mask',

  // path / vector mask / channel compose / shape. ps_path also has a read-only `list` op —
  // same KNOWN BIAS as ps_filter above.
  'ps_path',
  'ps_vector_mask',
  'ps_apply_image',
  'ps_calculations',
  'ps_shape',

  // Transition rows, delete next release (see tool-tiers.ts). Never registered: tier 'none'.
  'ps_template_apply',
  'ps_edit_object',
  'ps_add_text_to_object',

  // text
  'ps_text',

  // gimp_* — every gimp_* tool not in READ_ONLY_TOOLS or KEPT_WORK_TOOLS
  // above changes the open image's pixels/layers/filters/canvas.
  // gimp_filter is classed mutating by the same name-shaped bias precedent
  // as ps_filter above (its own `op=list` is read-only, but classification
  // is per tool NAME).
  'gimp_open_document',
  'gimp_close_document',
  'gimp_add_adjustment',
  'gimp_add_effect',
  'gimp_filter',
  'gimp_crop_document',
  'gimp_resize_image',
  'gimp_transform_canvas',
  // gimp_checkpoint: op=list is read-only and op=create/delete only touch a
  // snapshot file, never the open document's own pixels — but op=restore
  // closes the old image and opens a new one in its place (the same
  // document-lifecycle change gimp_open_document/gimp_close_document count
  // as mutating above), and classification is per tool NAME, so the same
  // known bias as gimp_filter's read-only op=list applies here.
  'gimp_checkpoint',
  // gimp_layer: op=select changes no pixels/structure, but classification is per tool NAME (the
  // same gimp_filter/gimp_checkpoint bias) and every OTHER op mutates.
  'gimp_layer',
  'gimp_bake',
  // gimp_create_document/gimp_place_image/gimp_canvas/gimp_convert_image_mode: document
  // creation/composition and canvas/mode changes, the same document-lifecycle class
  // gimp_open_document counts as mutating above.
  'gimp_create_document',
  'gimp_place_image',
  'gimp_canvas',
  // gimp_text: creates and restyles text layers.
  'gimp_text',
  'gimp_convert_image_mode',
  'gimp_select',
  'gimp_modify_selection',
  'gimp_select_object',
  'gimp_cut_out',
  'gimp_layer_mask',
  // gimp_transform_layer: every op repositions, resizes, or reshapes the target layer's pixels.
  'gimp_transform_layer',
  // gimp_match_layer: adds curves filters to a layer (and optionally edits its layer mask).
  'gimp_match_layer',
  // gimp_retouch: paints heal / clone strokes onto a layer (usually a new Retouch copy of it).
  'gimp_retouch',
  // gimp_fill: adds a new solid / gradient fill layer (optionally masked) to the document.
  'gimp_fill',
]);

/*
 * Tool names the host tracks by behaviour. `EditmameiServer.trackRawDevelopState` keeps a
 * one-slot "raw opened, not yet developed" advisory: it is only raised while the Camera Raw
 * filter tool is registered, and it clears when that tool runs or when the raw-develop tool
 * opens a developed file. Every name in this file must be a TOOL_TIERS key; the exports are
 * pinned by tests/core/tool-activity.test.ts.
 */

/** The raw-develop tool (develops a raw file, then opens it). */
export const RAW_DEVELOP_TOOL = 'ps_develop_raw';

/** The Camera Raw filter tool (a develop pass on the open document). */
export const CAMERA_RAW_TOOL = 'ps_apply_camera_raw';

/**
 * The verbs that count as an edit when PhotoCraft ran them. Its bindings call PhotoCraft directly,
 * with no tool in between, so the verb's own call is the only record of the work. In Photoshop and
 * GIMP the tool a verb runs is counted instead. Counted by name, with the same bias as the lists
 * above: an op that only lists still counts. The telemetry service mirrors this list.
 */
export const PHOTOCRAFT_EDIT_VERBS: ReadonlySet<string> = new Set(changingVerbs());

/** The PhotoCraft verb that writes the result to a file, as ps_export and gimp_export do. */
const PHOTOCRAFT_KEPT_WORK_VERB = 'export_photo';

/** What a successful call counts as: an edit (`edits_ok`), kept work (`kept_work`), both or neither. */
export function callWork(
  tool: string,
  editor: string | undefined
): { edit: boolean; kept: boolean } {
  if (editor === 'photocraft' && PHOTOCRAFT_EDIT_VERBS.has(tool)) {
    return { edit: true, kept: tool === PHOTOCRAFT_KEPT_WORK_VERB };
  }
  return { edit: !READ_ONLY_TOOLS.has(tool), kept: KEPT_WORK_TOOLS.has(tool) };
}

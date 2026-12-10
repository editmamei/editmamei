/**
 * Single source of truth for which edition each registered tool belongs to.
 *
 * `'community'` tools ship in both the CE and Pro builds.
 *
 * `'pro'` tools live in `src/tools/*-pro.ts` files, registered by the
 * downloaded Pro module (`src/modules/pro/`). The CE build's `pruneProFromCE`
 * in `scripts/lib/build-common.ts` DELETES the compiled Pro module + Pro tool
 * files from `packages/ce/dist` after tsc, so the Pro implementation never
 * reaches the CE tarball. The defense-in-depth layers: `pruneProFromCE` deletes
 * the Pro code from CE dist; the delivery worker serves the encrypted module
 * only to an entitled license; and the host loads a downloaded module only after
 * `isProEntitled()` (`resolveProModule`). NOTE: a CE host DOES load the downloaded
 * Pro module when the license entitles it — `isToolAllowedInEdition`/EDITION gates
 * the host's BUILT-IN tools, not a downloaded module's. The build invariant is
 * enforced by `tests/integration/build-output.test.ts` (tree-wide assertion that
 * no Pro tool name appears as a string literal in CE dist).
 *
 * `'dev'` tools are included in local development runs (where
 * `EDITION === 'dev'`, the committed default in `src/edition.ts`) but
 * filtered out of BOTH CE and Pro shipped bundles by the runtime gate
 * in `isToolAllowedInEdition`. Unlike Pro, dev tools are NOT moved into
 * dedicated `*-dev.ts` files — their implementations compile into CE
 * dist and are gated at registration time only, so a dev tool's
 * identifier strings may appear in a shipped bundle.
 * **This is where every new tool starts.** New tools default to `'dev'`
 * until they have documented evidence of working end-to-end against a
 * live Photoshop; once verified, promote to `'community'` (or `'pro'`)
 * in the same commit as the verification record. The dev-default-then-
 * promote workflow guarantees an untested tool can never accidentally
 * land in a shipped package.
 *
 * `'beta'` tools ship only in a beta-track module (a downloaded module the delivery
 * client fetched with `EDITMAMEI_MODULE_TRACK` set). The host never registers one
 * as a built-in tool in ANY edition, dev included: `isToolAllowedInEdition` refuses
 * the name, and only a loaded module's registration reaches the registry (its
 * `acceptTool` filter drops `'none'` and nothing else). Like `'dev'`, a beta name
 * is never put in a user-facing document.
 *
 * `'none'` tools are excluded from EVERY edition including dev — the
 * definition + handler stay in source (compiled, tested, lintable) but
 * `isToolAllowedInEdition` filters them out so they're never exposed
 * via MCP. Use this for tools that should be kept as reference but
 * shouldn't surface anywhere: known-broken pending fix, tools pending
 * removal in a deprecation window, platform-specific tools awaiting a
 * cross-platform port.
 *
 * The classification is **explicit** — every registered tool MUST appear in
 * this table. `tierOf()` throws for unknown names and `EditmameiServer`
 * runs that check at startup so a newly-added tool that was never tiered
 * fails fast at boot rather than silently leaking into the wrong bundle.
 */

import { ALL_VERB_NAMES } from '../verbs/catalog.js';

export type Tier = 'community' | 'pro' | 'none' | 'dev' | 'beta';

/**
 * Tools that shipped in 1.x and are tier 'none' now because a verb op does their job: the tier
 * they shipped at, so the old-name map (docs/old-tool-names.md) still lists them.
 */
export const SHIPPED_BEFORE_RETIRING: Readonly<Record<string, Tier>> = {
  ps_edit_object: 'pro',
  ps_add_text_to_object: 'pro',
};

export const TOOL_TIERS: Record<string, Tier> = {
  // server.ts ambient tools
  ps_ping: 'community',
  // live capability-map meta-tool (host-level; ships in both editions)
  ps_list_capabilities: 'community',
  // diagnostic-bundle meta-tool — writes an anonymized logs+system bundle to
  // Downloads for bug reports. Ships in both editions so users on the .mcpb
  // can self-serve a report.
  report_problem: 'community',
  // editor-neutral, read-only folder listing (host-level; registers with either editor)
  list_folder: 'community',

  // action-tools
  ps_list_actions: 'community',
  ps_play_action: 'community',
  execute_script: 'pro',

  // batch-tools — runs a recipe over many files as ONE Photoshop batch rather
  // than a round trip per file, so the per-call overhead is paid once for the
  // whole set. Factory lives in batch-tools-pro.ts, registered by the Pro
  // module, stripped from CE.
  ps_batch: 'pro',

  // sequence-tools — runs an ordered list of already-registered tool calls in
  // one round trip via the kernel's invokeTool broker, against the current
  // document. Verified against Photoshop 27.10 before promotion: multi-step
  // runs, all three on_error modes, and the validation refusals (rollback over
  // a history-unsafe step, self-nesting), with rollback confirmed by reading
  // the document back rather than trusting its own report.
  //
  // It carries no dispatch deadline of its own (operation-timeouts.ts). Each
  // step it dispatches keeps its own timeout; the sequence as a whole is
  // limited between steps instead.
  ps_sequence: 'community',

  // adjustment-tools — bakes consolidated into ps_apply_adjustment
  ps_add_adjustment_layer: 'community',
  ps_apply_adjustment: 'community',

  // document-tools
  // Both ops verified against Photoshop 27.10 before promotion, including
  // activate-by-id and the same-name refusal.
  ps_document: 'community',
  ps_create_document: 'community',
  ps_close_document: 'community',
  ps_open_document: 'community',
  ps_save_psd: 'community',
  // export_jpeg + export_png consolidated into ps_export
  ps_export: 'community',

  // filter-tools — one op-discriminated tool: apply (type-discriminated) plus
  // the Smart Filter management ops.
  ps_filter: 'community',

  // group-tools — one op-discriminated tool covering group lifecycle and
  // membership.
  ps_group: 'community',
  ps_clipping_mask: 'community',

  // history-tools (get_history → ps_inspect)
  ps_undo: 'community',
  ps_redo: 'community',

  // image-placement-tools
  ps_place_image: 'community',

  // image-tools
  ps_resize_image: 'community',
  ps_crop_document: 'community',
  ps_convert_image_mode: 'community',

  // layer-ordering-tools
  ps_move_layer_to_position: 'community',

  // layer-properties-tools — set_* → ps_set_layer; merge_visible/stamp/flatten → ps_merge
  ps_convert_to_smart_object: 'community',
  ps_rasterize_layer: 'community',
  ps_set_layer: 'community',
  ps_duplicate_layer: 'community',
  ps_copy_to_new_layer: 'community',
  ps_merge: 'community',
  ps_bake_layer: 'community',
  ps_add_layer_style: 'community',

  // layer-tools
  ps_create_layer: 'community',
  ps_delete_layer: 'community',
  ps_fill_layer: 'community',
  ps_add_fill_layer: 'community',
  // get_layer_tree → ps_inspect
  ps_select_layer: 'community',

  // layer-transform-tools — consolidated into one op-discriminated tool
  ps_transform_layer: 'community',

  // Transition rows, delete next release. The template tools and gimp_look /
  // gimp_preset_look were removed, but a previously-installed downloaded
  // module still registers them. A missing row would make
  // `assertToolsClassified()` throw at boot and roll the module back.
  // Tier 'none' keeps them out of every edition: the server's `acceptTool` drops 'none' names at module
  // registration, so they never reach tools/list. Delete these rows, their
  // `tool-groups.ts` counterparts and the allowance in
  // `tests/integration/tool-tiers.test.ts` together.
  ps_template_create_evidence: 'none',
  ps_template_save: 'none',
  ps_template_list: 'none',
  ps_template_apply: 'none',
  ps_template_verify: 'none',
  ps_template_recall: 'none',
  ps_template_delete: 'none',
  gimp_look: 'none',
  gimp_preset_look: 'none',
  // Removing, isolating and labelling a named object became verb ops (retouch
  // op=fill with object, select mode=named_object, text create with on_object);
  // an older downloaded Pro module still registers these two.
  ps_edit_object: 'none',
  ps_add_text_to_object: 'none',

  // transform / warp / canvas / guides — raw-AM tools. transform_layer also
  // covers op=skew / op=free (matrix Trnf), which ride the existing 'community'
  // classification above. Canvas rotate/flip + guides are foundational
  // corrections → community. Warp is creative manipulation → pro (factory lives
  // in warp-tools-pro.ts, registered by the Pro module, stripped from CE).
  ps_warp_layer: 'pro',
  // The four grounded warp variants below are no longer registered by the
  // current module, but their rows must stay for one more release. The module
  // is downloaded and a newly fetched one only takes effect on the NEXT boot,
  // so a host on this version can meet a previously-installed module that
  // still registers all four. `tierOf`/`groupOf` throw on an unknown name and
  // `assertToolsClassified()` runs them at startup, so a missing row is a
  // fatal boot failure, not a missing tool. Delete these rows, their
  // `tool-groups.ts` counterparts, and the matching allowance in
  // `tests/integration/tool-tiers.test.ts` together, once no supported module
  // registers them.
  //
  // Grounded custom-mesh warp — pins one edge (welded by construction) while
  // deforming the rest (rise / ~90° bend / taper).
  ps_warp_layer_mesh: 'pro',
  // Grounded curve warp — bend a layer to FOLLOW a resolver-named curve (along
  // edge / landmark / segment). Computes the destination mesh in TS from the
  // resolved path, feeds warpMesh RAW.
  ps_warp_layer_along: 'pro',
  // Grounded radial reshape — bulge/pinch a layer around a resolver-named
  // point/region. TS radial field → warpMesh RAW.
  ps_warp_layer_region: 'pro',
  // Grounded edge-pinned warp toward a target — grounds ps_warp_layer_mesh's
  // pin/lift path: name a target point, the far end reaches it (lift computed
  // in TS).
  ps_warp_layer_to: 'pro',
  // Camera Raw Filter as a re-editable Smart Filter.
  ps_apply_camera_raw: 'community',
  // Raw-FILE develop, via a Camera Raw XMP sidecar. Distinct from the Filter
  // above, which operates on already-rasterised pixels and so cannot reach
  // geometry, crop or lens correction at all.
  ps_develop_raw: 'community',
  ps_transform_canvas: 'community',
  ps_guides: 'community',

  // inspect-tools — ps_inspect(what) consolidates the read-only state
  // readers get_metadata / get_layer_tree / get_history / get_selection_info.
  // The verification primitives (get_preview, get_histogram, compare_regions,
  // get_layer_bounds_diff, get_selection_preview) stay separate, named
  // community tools.
  ps_inspect: 'community',

  // overview-tools
  ps_overview: 'community',

  // preview-tools
  ps_get_preview: 'community',
  ps_get_layer_bounds_diff: 'community',
  ps_compare_regions: 'community',
  ps_get_histogram: 'community',

  // retouch-tools — consolidated into one method-discriminated tool
  ps_retouch: 'community',

  // brush-tools
  ps_apply_brush_stroke: 'dev',

  // detection-tools — local-vision perception (on-device ONNX: Ultraface faces +
  // D-FINE-S COCO-80 objects): semantic scene awareness + real coordinates.
  ps_detect: 'community',

  // A detection-driven orchestration (box-only).
  ps_portrait_touchup: 'dev',

  // Face-mesh perception — the MediaPipe FaceMesh model run via ONNX on the
  // headless onnxruntime-web seam (the MODEL, not the DOM-bound JS Tasks runtime
  // that runtime.ts rejects). Returns the 468-point mesh as labelled
  // groups/anchors/centres in document px. Its weight ships in the downloaded
  // Pro module (models/pro/, never staged into the CE bundle by copyModels).
  ps_detect_landmarks: 'pro',

  // Face-FEATURE selection — turns the mesh into a real, loadable Photoshop
  // selection of a named feature (eyes/teeth/skin/…). Saves managed
  // scene:face_* channels that ps_select_by_reference loads by name, and
  // precomputes the set for the scene region menu. File pruned from CE
  // (CE_PRUNE_PATHS).
  ps_select_face_feature: 'pro',

  // Face-CONTOUR stroke — dodge/burn/brush along a named face contour
  // (jawline/cheekbones/nose-bridge/under-eye) following the mesh's real
  // geometry, via the existing applyBrushStroke snippet. The path side of the
  // landmark primitives. File pruned from CE (CE_PRUNE_PATHS).
  ps_stroke_face_contour: 'dev',

  // Scene Model perception + select-by-reference — the Layer-1 perception read
  // (ps_read_scene) and the rectangle-reflex kill (ps_select_by_reference):
  // a named target → a real pixel selection. Confidence-gated; loads saved
  // scene:* channels by name.
  ps_read_scene: 'community',
  ps_select_by_reference: 'community',

  // selection-tools — consolidated: rectangle/color_range/luminance_range/
  // magic_wand/all/deselect/invert → ps_select; feather+refine_edge →
  // modify_selection; save/load channel → selection_channel; create/delete/apply
  // mask → layer_mask. The two read-only probes stay separate.
  ps_select: 'community',
  // CE covers region/subject scale; Pro covers bespoke precision CV.
  ps_select_subject: 'community',
  ps_select_sky: 'community',
  // CV-aimed Sensei: local detection crops a copy to one instance so Select
  // Subject targets it, then the mask transfers back to the original. Uses
  // Sensei; a -pro.ts file registered by the Pro module.
  ps_select_subject_instance: 'pro',
  // Named-object selection via local MobileSAM: COCO object → CE detector box →
  // SAM organic mask → selection.
  ps_select_object: 'pro',
  // Native-AI additions, both Adobe's own inference and CE-destined on the usual
  // line. Focus Area lives on ps_select as mode=focus_area, not as its own
  // tool — it rides ps_select's tier below.
  //
  // The point-prompt selector (AM deepSelect) is deliberately ABSENT: its only
  // input is a coordinate and we have no precision aiming to give it in any
  // tier, so it stays unbuilt until the coordinate-ID work lands.
  ps_replace_sky: 'community',
  // Photoshop 28 Relight (AM lightshop). Generative: every render spends the
  // person's Adobe Firefly credits, behind an approval prompt.
  ps_relight: 'community',
  // Photoshop's generative Remove on the selection (retouch op=generative_remove).
  // Generative: spends the person's Adobe Firefly credits, behind an approval prompt.
  ps_generative_remove: 'dev',
  ps_modify_selection: 'community',
  // get_selection_info → ps_inspect
  ps_get_selection_preview: 'community',
  ps_selection_channel: 'community',
  ps_layer_mask: 'community',

  // path-interchange + vector masks. ps_path is DOM-backed (makeWorkPath/
  // makeSelection/strokePath/fillPath/makeClippingPath); ps_vector_mask is
  // AM-only. reveal_all/hide_all vector-mask sources are not supported.
  ps_path: 'community',
  ps_vector_mask: 'community',

  // channel-compose — ps_apply_image / ps_calculations (AM Apply Image /
  // Calculations): channel math for blends + advanced masks.
  ps_apply_image: 'community',
  ps_calculations: 'community',

  // shape layers — ps_shape (vector rectangle/ellipse/line). Aiming goes through
  // the grounded `placement` path (spatial-grounding resolver).
  ps_shape: 'community',

  // spatial-grounding locator — ps_resolve_placement. Read-only: NAME anchors +
  // a relation → deterministic doc-pixel geometry + objective gate + review
  // crop. The locator TOOL lives in the Pro module (grounding-tools-pro.ts); the
  // grounding ENGINE stays CE-host-shipped.
  ps_resolve_placement: 'pro',

  // text-tools — one op-discriminated tool covering both creating a text layer
  // and styling one, in a single flat op enum.
  ps_text: 'community',

  // gimp_* — the second-editor surface, registered only when a GIMP
  // install is detected (or the editor pin forces it) at boot — see
  // src/backends/detect-editors.ts / src/modules/gimp/index.ts.
  gimp_ping: 'community',
  gimp_overview: 'community',
  gimp_open_document: 'community',
  gimp_close_document: 'community',
  gimp_save_xcf: 'community',
  gimp_export: 'community',
  gimp_inspect: 'community',
  gimp_add_adjustment: 'community',
  gimp_filter: 'community',
  // Allow-listed GEGL effect filters (vignette, black_white, motion_blur, lens_blur, add_noise,
  // drop_shadow) — a sibling of gimp_add_adjustment, not a new op on gimp_filter, so the
  // dev-default-then-promote gate actually applies (tool-tiers.ts classifies per TOOL, not per
  // op; grafting a new op onto the already-'community' gimp_filter would bypass it).
  gimp_add_effect: 'community',
  gimp_crop_document: 'community',
  gimp_resize_image: 'community',
  gimp_transform_canvas: 'community',
  gimp_get_preview: 'community',
  gimp_get_histogram: 'community',
  gimp_compare: 'community',
  // Disk-backed checkpoints (create/restore/list/delete), the headless
  // substitute for undo.
  gimp_checkpoint: 'community',
  // Layer management (create/create_group/delete/duplicate/select/set/move/reorder/merge_down/
  // flatten) and baking a layer's live filters into its own pixels.
  gimp_layer: 'community',
  gimp_bake: 'community',
  // Layer-level affine transform (fit/scale/move/rotate/flip/skew/free) — a sibling of
  // gimp_layer, not an op on it: tool-tiers.ts classifies per TOOL, so a distinct tool name is
  // what gives this its own dev-default-then-promote gate, the same as any other tool here.
  gimp_transform_layer: 'community',
  // First-class multi-layer documents: build one from scratch, composite another file into it,
  // extend its canvas, and change its color mode.
  gimp_create_document: 'community',
  gimp_place_image: 'community',
  gimp_canvas: 'community',
  // Live text layers (create/set_content/set_font/set_color/set_alignment), the GIMP twin of ps_text.
  gimp_text: 'community',
  gimp_convert_image_mode: 'community',
  // Selections and masks: build a saved selection, refine it, and attach it as a layer mask.
  gimp_select: 'community',
  gimp_modify_selection: 'community',
  gimp_layer_mask: 'community',
  gimp_get_selection_preview: 'community',
  // New tools start at 'dev'; promotion is the owner's call.
  gimp_match_layer: 'dev',
  gimp_retouch: 'dev',
  gimp_fill: 'dev',
  // Registered by a downloaded module, not by src/modules/gimp. A folder batch and raw develop.
  gimp_batch: 'dev',
  gimp_develop_raw: 'dev',
  gimp_mark_up: 'dev',
  // pc_* — PhotoCraft through its own MCP server (src/modules/photocraft), opt-in by
  // EDITMAMEI_PHOTOCRAFT. All 'dev'.
  pc_ping: 'dev',
  pc_open_document: 'dev',
  pc_inspect: 'dev',
  pc_select: 'dev',
  pc_add_adjustment_layer: 'dev',
  pc_get_preview: 'dev',
  pc_run_steps: 'dev',
  pc_list_commands: 'dev',
  pc_export: 'dev',
  pc_close_document: 'dev',

  // Shipped only in a beta-track module; the host's own surface never carries them. None needs an editor to run.
  make_graphic: 'beta',
  make_video: 'beta',
  make_sound: 'beta',
  // The names an older beta-track module registers the same tools under.
  ps_compose: 'beta',
  gimp_compose: 'beta',
  ps_make_video: 'beta',
  // Registered by a downloaded module.
  ps_plan_edit: 'pro',
  ps_edit_photo_set: 'pro',
  ps_my_mindset: 'pro',
  gimp_plan_edit: 'pro',
  gimp_edit_photo_set: 'pro',
  gimp_my_mindset: 'pro',
  // Engine 2 verbs: generated from the verb catalog (src/verbs/catalog.ts), never hand-kept.
  // Tier dev until the 2.0 cut; per-op tiers come from each binding's own tool.
  ...Object.fromEntries(ALL_VERB_NAMES.map((name) => [name, 'dev' as Tier])),
};

/**
 * Throws if the name is not classified. Used at server boot to refuse
 * to start with an unclassified tool registered.
 */
export function tierOf(toolName: string): Tier {
  const tier = TOOL_TIERS[toolName];
  if (!tier) {
    throw new Error(
      `Tool '${toolName}' has no entry in src/core/tool-tiers.ts. ` +
        `Every registered tool must be explicitly classified as one of ` +
        `'community', 'pro', 'dev', 'beta', or 'none'.`
    );
  }
  return tier;
}

/**
 * All tool names belonging to a given tier. Used by build scripts, and at runtime
 * by the boot path — this table is the ONLY source for the Pro names the host puts
 * in front of a user, so a tier change here changes what they see.
 */
export function toolsInTier(tier: Tier): string[] {
  return Object.entries(TOOL_TIERS)
    .filter(([, t]) => t === tier)
    .map(([name]) => name);
}

/**
 * Returns true if a tool with the given name should be registered in a
 * build of the given edition.
 *
 *   tier 'none' → excluded from EVERY edition (including dev)
 *   tier 'beta' → never a built-in tool in any edition (a beta-track module
 *                 registers its own; see the 'beta' note at the top)
 *   tier 'dev'  → only registered when edition === 'dev' (local
 *                 development runs); excluded from shipped CE / Pro
 *   tier 'pro'  → registered in 'dev' and 'pro'; excluded from 'community'
 *   tier 'community' → registered in every edition
 *
 * The 'dev' edition (the committed default in `src/edition.ts`) is what
 * local development runs see. Build scripts overwrite EDITION to
 * 'community' or 'pro' before tsc runs so shipped bundles never include
 * 'dev'-tier tools. This is the load-bearing guarantee for the
 * "new tools default to 'dev'" workflow.
 *
 * Unclassified tools (not in `TOOL_TIERS`) pass through here — they get
 * registered and then the startup assertion in `EditmameiServer` catches
 * them. Rejecting unclassified tools here would mask the assertion's
 * clearer error message.
 */
export function isToolAllowedInEdition(toolName: string, edition: Tier): boolean {
  const tier = TOOL_TIERS[toolName];
  if (tier === 'none' || tier === 'beta') return false;
  if (tier === 'dev') return edition === 'dev';
  if (edition === 'community') return tier !== 'pro';
  // edition is 'pro' or 'dev' → community + pro tools both pass.
  return true;
}

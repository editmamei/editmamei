/**
 * Centralized per-operation timeout budgets (ms) — the third argument
 * `timeoutMs` handlers pass through `runScript()` to override the platform
 * runner's default (`windows-runner.ts` / `macos-runner.ts` `run()`).
 *
 * Two layers live in this file. The overrides below predate the second layer
 * and are a handler's own explicit choice, passed at its own `runScript`
 * call sites. `getToolTimeoutMs()` at the bottom is the newer, coarser layer:
 * one budget per MCP tool, consumed once at dispatch (`ToolRegistry.execute`,
 * via `tool-budget-context.ts`) to compute that call's absolute DEADLINE —
 * every script the handler runs is bounded by whichever is sooner, its own
 * requested timeout or however much of that deadline is left. A call that
 * runs several scripts spends the budget once across all of them; it is not
 * handed fresh to each one. See `run-script.ts` for exactly how a script's
 * effective timeout is derived from the deadline.
 *
 * Most tools never approach 30s. A handful of Photoshop operations
 * routinely do on real-world input — most notably a large RAW file's first
 * Camera Raw engine init on `ps_open_document`, which was previously cut off
 * at 30s and reported as a failure even when Photoshop went on to finish the
 * open (see the Phase 3 timeout-honesty fix, `run-child.ts` /
 * `document-tools.ts`). Centralizing the budgets here instead of scattering
 * more bare numeric literals across handlers — the three that predate this
 * module (`ps_select_subject` / `ps_select_sky` / annotated `ps_get_preview`)
 * were already inline literals; they're migrated in alongside the two this
 * fix adds (`ps_open_document`, `ps_apply_camera_raw`).
 *
 * Raising a budget is a real tradeoff, not a free fix: a genuine hang now
 * takes longer to surface as an error. `ps_open_document`,
 * `ps_save_psd` and `ps_play_action` pair their budgets with a post-timeout
 * re-probe (`document-tools.ts`'s `reprobeOpenDocument` / `reprobeSavedPsd`,
 * `action-tools.ts`'s `afterTimeout`) for exactly this reason: the probe only
 * benefits the legitimately-slow case; a genuine hang still surfaces as a
 * timeout once the probe also finds nothing.
 */

import { Logger } from './logger.js';

const logger = new Logger('operation-timeouts');

/**
 * Wall-clock budget for a single script when no per-tool budget below
 * applies and the handler didn't override it directly. The single shared
 * constant both platform runners import, so `getToolTimeoutMs()` can reason
 * about "the tool's budget, or this fallback" in one place.
 */
export const DEFAULT_SCRIPT_TIMEOUT_MS = 30_000;

/**
 * Hard floor on any resolved budget, including one scaled down by
 * `EDITMAMEI_SCRIPT_TIMEOUT_MS`. `gimp_*` budgets are measured against this.
 */
export const SCRIPT_TIMEOUT_FLOOR_MS = 5_000;

/**
 * No `ps_*` budget in the table below goes under this, however fast the tool
 * measures. A measured number describes the installs it was measured on: time
 * in Photoshop grows with document size and machine load, and a call that runs
 * while Photoshop is finishing something else waits for it first. A budget that
 * fires too early reports a failure for an operation Photoshop goes on to
 * finish, so measurement only ever raises a budget above this.
 */
export const PHOTOSHOP_MIN_BUDGET_MS = 30_000;

/**
 * How long the next script waits for Photoshop to answer after a script timed
 * out (`connection.ts`). Photoshop runs one script at a time, so a trivial one
 * returns only once whatever was still running has finished.
 */
export const PHOTOSHOP_SETTLE_TIMEOUT_MS = 30_000;

/**
 * How long a call waits for a Photoshop that turns scripts away: outside a
 * timeout, and after a full `PHOTOSHOP_SETTLE_TIMEOUT_MS` that got no answer.
 * Most busy spells end within it. A dialog doesn't, and shouldn't cost every
 * call the full wait.
 */
export const PHOTOSHOP_BUSY_RETRY_MS = 5_000;

/** The pause between two tries at a Photoshop that turns scripts away. */
export const PHOTOSHOP_BUSY_POLL_MS = 500;

/**
 * Whether a failure message is a script timeout: `run-child.ts`'s rejection, the
 * queue watchdog's plain fallback, or macOS's AppleEvent timeout (-1712).
 * Deliberately doesn't match "modal", see the `ERROR_CLASS_TABLE` ordering note
 * in `session-log.ts`.
 *
 * The -1712 alternative is bounded on both sides. Bare `-1712` also matches
 * inside an echoed file path, so a "could not open" error naming IMG-1712.dng
 * would read as a timeout.
 */
export function isScriptTimeoutMessage(message: string): boolean {
  return /Script execution timeout|AppleEvent timed out|(?:^|[\s(])-1712(?:[\s)]|$)/i.test(message);
}

/**
 * Whether Windows turned a script away because Photoshop was busy
 * (RPC_E_SERVERCALL_RETRYLATER, `go-core/com_windows.go`). The script never
 * started, so it is safe to send again. Only at the end, where the core binary
 * puts the code: the number inside a script's own error text is no refusal.
 */
export function isBusyRefusal(message: string): boolean {
  return /\(0x8001010A\)\s*$/i.test(message);
}

/** `ps_open_document` — large RAW files can exceed 30s on first ACR engine init. */
export const OPEN_DOCUMENT_TIMEOUT_MS = 120_000;

/**
 * Bounded budget for the post-timeout success re-probe (3b), deliberately
 * short: once for the wait until Photoshop answers, and once for the script
 * that walks `app.documents`. Running out means PS is still busy, and we fall
 * back to the original timeout error rather than waiting indefinitely.
 */
export const OPEN_DOCUMENT_REPROBE_TIMEOUT_MS = 10_000;

/**
 * `ps_save_psd` — writing a layered PSD scales with layer count and document
 * pixels, and `maximize_compatibility` (the default) adds a full composite on
 * top. The measured 32s budget timed out on 21 of 269 saves (2026-10-09..13)
 * while Photoshop went on to write the file, so the caller got an error for a
 * save that happened. Matches the other pixel-heavy operations, and is paired
 * with a post-timeout file check (`document-tools.ts`'s `reprobeSavedPsd`).
 */
export const SAVE_PSD_TIMEOUT_MS = 120_000;

/**
 * How long `reprobeSavedPsd` waits for Photoshop to answer. Photoshop runs one
 * script at a time, so it only answers once the save it kept running has
 * finished; no answer means the save is still going, and the caller gets the
 * original timeout error.
 */
export const SAVE_PSD_REPROBE_TIMEOUT_MS = 30_000;

/** `ps_apply_camera_raw` — the Camera Raw Filter; structurally
 * exposed to the same first-engine-init cliff as ps_open_document. */
export const CAMERA_RAW_FILTER_TIMEOUT_MS = 120_000;

/** `ps_develop_raw` — a sidecar write plus one open of the raw file, which pays the same
 * first-engine-init cost as ps_open_document. */
export const RAW_DEVELOP_CALL_BUDGET_MS = 120_000;

/** `ps_select_subject` (Adobe Sensei) — pre-existing inline literal, centralized. */
export const SELECT_SUBJECT_TIMEOUT_MS = 120_000;

/** `ps_select_sky` (Adobe Sensei) — pre-existing inline literal, centralized. */
export const SELECT_SKY_TIMEOUT_MS = 120_000;

/**
 * `ps_select` mode=focus_area (Focus Area). Measured 3.4s on a 4000x6000 frame,
 * 2026-08-15; the ceiling matches the other native-AI selections because the
 * first call in a session pays a one-off model load.
 */
export const SELECT_FOCUS_AREA_TIMEOUT_MS = 120_000;

/**
 * `ps_replace_sky` (Sky Replacement). Measured 7.5s on a 3789x2682 frame,
 * 2026-08-15 — it composites several layers, so it runs longer than a plain
 * selection even when warm.
 */
export const SKY_REPLACEMENT_TIMEOUT_MS = 120_000;

/**
 * `ps_relight` (Photoshop 28 Relight). A cloud render: measured 11.6s on a
 * 4032x3024 frame, 2026-11-11. The ceiling allows for a slow network or a busy
 * Adobe service, because a false timeout here can still spend the credits.
 */
export const RELIGHT_TIMEOUT_MS = 180_000;

/**
 * The whole `ps_relight` call: the approval prompt (up to `APPROVAL_TIMEOUT_MS`, 5 minutes, in
 * core/call-approval.ts) and then the render.
 */
export const RELIGHT_CALL_BUDGET_MS = 5 * 60_000 + RELIGHT_TIMEOUT_MS;

/**
 * `ps_play_action`: a recorded action's length can't be known, so it gets the
 * long budget, passed explicitly at its `runScript` call so it always wins.
 */
export const PLAY_ACTION_TIMEOUT_MS = 120_000;

/** Reading how a timed-out action ended, once Photoshop answers again. The script reads one record. */
export const ACTION_OUTCOME_TIMEOUT_MS = 10_000;

/**
 * `compare` op=before_after: two or three copies of the whole document, one of them layered and
 * drawn again without its Smart Filters. Matches the other pixel-heavy operations.
 */
export const BEFORE_AFTER_TIMEOUT_MS = 120_000;

/** `ps_get_preview` with annotations — pre-existing inline literal, centralized. */
export const ANNOTATED_PREVIEW_TIMEOUT_MS = 90_000;

/**
 * Managed `scene:*` alpha-channel operations (load / store / delete) in
 * `perception/region-precompute.ts`.
 *
 * These are FULL-CANVAS mask reads and writes, so their cost scales with
 * document pixels exactly like the Sensei selections above — but they ran on the
 * runner's bare 30s default. Live 2026-07-30 on a 51MP document, a
 * `doc.selection.load(scene:face_nose)` blew through 30s and the wrapper killed
 * the child; Photoshop had ACTUALLY COMPLETED the load (the selection was
 * present, correctly placed, on the very next read), so the user got a hard
 * error for an operation that succeeded.
 *
 * Same tradeoff this module opens with: a genuine hang now takes 120s instead of
 * 30s to surface. Accepted here because the failure this replaces was a false
 * NEGATIVE on a completed operation — strictly worse than waiting, since the
 * caller cannot tell "timed out" from "didn't happen" and may redo destructive
 * work. Matching the Sensei budgets keeps one number for "pixel-heavy PS op".
 */
export const SCENE_CHANNEL_TIMEOUT_MS = 120_000;

/**
 * How long `ps_sequence` and the `run_steps` verb may keep STARTING steps,
 * measured from the first one and checked only between them. A soft ceiling on the sequence as a whole: it
 * never preempts a step already running, and it is not a bound on any script.
 *
 * Each step carries its own timeout regardless — that is the point of the
 * `ps_sequence: Infinity` table entry below. This number exists so a long
 * sequence of individually-legitimate calls still stops somewhere, not because
 * anything downstream needs bounding.
 */
export const SEQUENCE_OVERALL_TIMEOUT_MS = 300_000;

/**
 * Per-tool dispatch budgets (ms) — see the file doc comment for how this
 * layer relates to the overrides above.
 *
 * Derivation: for every row in the measured-latency data that a tool
 * dispatches to — a consolidated tool maps to every op it now covers, not
 * just a row sharing its own name — the candidate is
 * `max(2 * p99_clean, 1.5 * max_clean)`; a row with any calls censored at
 * the old flat 30s ceiling (`ceiling_hits > 0`) floors its candidate at
 * 30000, since the clean subset of a censored row understates the true
 * tail. The tool's budget is the max candidate across all its rows, rounded
 * up to the nearest second, and never below `PHOTOSHOP_MIN_BUDGET_MS`. A false
 * timeout is worse than a slow one —
 * Photoshop keeps executing after the child is killed — so the max/1.5x
 * term exists specifically to keep the budget at or above every duration
 * already observed for that tool, not just its percentile.
 *
 * This table lists Community tools. A Community tool absent from it is on
 * the `TOOLS_WITHOUT_A_BUDGET` allowlist below (fewer than 10 measured
 * calls in every row it maps to — too little signal to derive a number
 * from) and falls back to `DEFAULT_SCRIPT_TIMEOUT_MS`, exactly like a tool
 * this table has never heard of. `getToolTimeoutMs()`'s own completeness is
 * pinned by `tests/integration/tool-timeout-budgets.test.ts`.
 *
 * A tool that isn't in this table can declare a budget on its own
 * `ToolDefinition` (`budgetMs`), which every script in the call then shares.
 * One script that needs more than the call's budget passes its own explicit
 * `timeoutMs` at its `runScript` call site instead, which always wins — see
 * `run-script.ts`. The overrides above this table already do exactly that.
 */
export const TOOL_TIMEOUT_BUDGETS_MS: Record<string, number> = {
  ps_open_document: OPEN_DOCUMENT_TIMEOUT_MS,
  ps_select_subject: SELECT_SUBJECT_TIMEOUT_MS,
  ps_select_sky: SELECT_SKY_TIMEOUT_MS,
  ps_replace_sky: SKY_REPLACEMENT_TIMEOUT_MS,
  ps_relight: RELIGHT_CALL_BUDGET_MS,
  // The approval prompt and then the cloud render, as its own definition's budgetMs.
  ps_generative_remove: 240_000,
  ps_apply_camera_raw: CAMERA_RAW_FILTER_TIMEOUT_MS,
  ps_develop_raw: RAW_DEVELOP_CALL_BUDGET_MS,
  ps_save_psd: SAVE_PSD_TIMEOUT_MS,
  ps_play_action: PLAY_ACTION_TIMEOUT_MS,

  // DELIBERATE EXCEPTION to the derivation rule above: measured max_clean
  // (33893ms, with 2 calls censored at the old ceiling) would put this well
  // over 30s under the same formula every other row uses. Held at the
  // shared default anyway — ps_ping is the tool a caller reaches for
  // specifically to find out whether Photoshop is there at all, and a
  // broken install's first impression should be an early, clear failure,
  // not a long hang before the same failure.
  // Deliberate exception to the derivation rule: the measured max sits just
  // above 30 s, but the cold-start ping is a broken install's first
  // impression, and a longer hang there is worse than an early failure.
  ps_ping: 30_000,
  ps_read_scene: 164_000,
  ps_selection_channel: 123_000,

  // Measured above the minimum.
  ps_select: 54_000,
  ps_modify_selection: 37_000,
  ps_filter: 31_000,

  // At the minimum.
  ps_get_histogram: PHOTOSHOP_MIN_BUDGET_MS,
  ps_list_actions: PHOTOSHOP_MIN_BUDGET_MS,
  ps_create_document: PHOTOSHOP_MIN_BUDGET_MS,
  ps_detect: PHOTOSHOP_MIN_BUDGET_MS,
  ps_get_preview: PHOTOSHOP_MIN_BUDGET_MS,
  ps_resize_image: PHOTOSHOP_MIN_BUDGET_MS,
  ps_get_selection_preview: PHOTOSHOP_MIN_BUDGET_MS,
  ps_undo: PHOTOSHOP_MIN_BUDGET_MS,
  ps_export: PHOTOSHOP_MIN_BUDGET_MS,
  ps_path: PHOTOSHOP_MIN_BUDGET_MS,
  ps_crop_document: PHOTOSHOP_MIN_BUDGET_MS,
  ps_inspect: PHOTOSHOP_MIN_BUDGET_MS,
  ps_duplicate_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_shape: PHOTOSHOP_MIN_BUDGET_MS,
  ps_text: PHOTOSHOP_MIN_BUDGET_MS,
  ps_set_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_bake_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_document: PHOTOSHOP_MIN_BUDGET_MS,
  ps_apply_adjustment: PHOTOSHOP_MIN_BUDGET_MS,
  ps_close_document: PHOTOSHOP_MIN_BUDGET_MS,
  ps_group: PHOTOSHOP_MIN_BUDGET_MS,
  ps_clipping_mask: PHOTOSHOP_MIN_BUDGET_MS,
  ps_convert_image_mode: PHOTOSHOP_MIN_BUDGET_MS,
  ps_convert_to_smart_object: PHOTOSHOP_MIN_BUDGET_MS,
  ps_create_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_fill_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_select_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_transform_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_transform_canvas: PHOTOSHOP_MIN_BUDGET_MS,
  ps_guides: PHOTOSHOP_MIN_BUDGET_MS,
  ps_retouch: PHOTOSHOP_MIN_BUDGET_MS,
  ps_select_by_reference: PHOTOSHOP_MIN_BUDGET_MS,
  ps_list_capabilities: PHOTOSHOP_MIN_BUDGET_MS,
  ps_add_adjustment_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_redo: PHOTOSHOP_MIN_BUDGET_MS,
  ps_place_image: PHOTOSHOP_MIN_BUDGET_MS,
  ps_move_layer_to_position: PHOTOSHOP_MIN_BUDGET_MS,
  ps_rasterize_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_copy_to_new_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_merge: PHOTOSHOP_MIN_BUDGET_MS,
  ps_add_layer_style: PHOTOSHOP_MIN_BUDGET_MS,
  ps_delete_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_add_fill_layer: PHOTOSHOP_MIN_BUDGET_MS,
  ps_overview: PHOTOSHOP_MIN_BUDGET_MS,
  ps_get_layer_bounds_diff: PHOTOSHOP_MIN_BUDGET_MS,
  ps_compare_regions: PHOTOSHOP_MIN_BUDGET_MS,
  ps_layer_mask: PHOTOSHOP_MIN_BUDGET_MS,
  ps_vector_mask: PHOTOSHOP_MIN_BUDGET_MS,
  ps_apply_image: PHOTOSHOP_MIN_BUDGET_MS,

  // No deadline of its own, deliberately — the one entry here that is not a
  // duration. ps_sequence dispatches other tools and runs no script itself, so
  // there is nothing for a deadline to bound that is not already bounded.
  //
  // A finite value here is actively harmful rather than merely unnecessary.
  // budgetContextFor caps a NESTED deadline at min(own, outer.remaining), so
  // whatever number sits here silently becomes the ceiling on every step too:
  // a step late in the sequence gets a fraction of its own budget, and the
  // rollback after a failure gets whatever is left, which is nothing. Infinity
  // makes min(own, Infinity) === own, so every step and every rollback probe
  // gets exactly the budget it would get standing alone. Nothing is unbounded
  // that was ever bounded.
  //
  // The sequence as a whole is still limited, by SEQUENCE_OVERALL_TIMEOUT_MS,
  // checked between steps where stopping is safe.
  //
  // Safe because ps_sequence calls no runScript: an Infinity deadline reaching
  // one would be handed to a platform runner as a timeout. If this tool ever
  // gains a direct script, give that call an explicit timeoutMs.
  ps_sequence: Number.POSITIVE_INFINITY,

  // ── gimp_* ──────────────────────────────────────────────────────────────
  // Headroom for whichever op happens to pay the lazy session's cold start
  // (measured live, GIMP 3.2.6: ~4-5.5s; paid once per server process, on
  // the first gimp_* call of any kind). Most budgets below are still
  // estimates; `gimp_resize_image` and `gimp_transform_canvas` are set from
  // a real measurement (see tests/gimp-live's timing measurement) against a
  // ~24MP synthetic image resized up to ~217MP — close to the bridge's own
  // 250MP/30000px-per-side cap (`bridge/lib.py`'s MAX_RESIZE_MEGAPIXELS /
  // MAX_RESIZE_SIDE_PX), the worst case these two tools can reach:
  //   cold start ~5.4s + resize (24MP -> ~217MP) ~5.3s ≈ 10.7s measured
  //   cold start ~5.4s + rotate+expand (on the ~217MP result) ~11.3s ≈ 16.7s measured
  // Budgeted at roughly 3x the measured worst case, rounded up, to absorb a
  // slower machine and a higher `precision` (16/32-bit moves 2-4x the bytes
  // per pixel that measurement was taken at 8-bit). A call past its budget
  // stops waiting, not GIMP: the op keeps running and the next call waits
  // for it (`session.ts`, HUNG_AFTER_MS); only a GIMP stuck that long is stopped.
  gimp_ping: 20_000,
  gimp_overview: 5_000, // pure static markdown, no bridge round trip — same as ps_overview
  gimp_open_document: 30_000,
  gimp_close_document: 15_000,
  // Matched to gimp_export: saving a large document with live filters is no cheaper than
  // exporting it, and a timeout here would destroy the very work the save was protecting.
  gimp_save_xcf: 90_000,
  gimp_export: 90_000,
  // `what='channels'` reads EVERY named channel's full pixel buffer (`_channel_coverage`,
  // ops.py) -- the same per-channel cost gimp_select's own budget below pays for a single one of.
  // Measured live (GIMP 3.2.6, ~24MP) at ~120ms/channel. `_channels_described` also applies its
  // own internal deadline (`CHANNELS_DESCRIBE_DEADLINE_S`, ops.py) so a document with many named
  // channels stops and reports what it already read rather than run this dispatch budget out;
  // this entry is the outer safety margin on top of that, on a slower machine or a document large
  // enough that even the capped `document`/`layers` tree walk takes real time.
  gimp_inspect: 30_000,
  gimp_add_adjustment: 20_000,
  gimp_filter: 15_000,
  // Creates or re-edits a filter -- the same create/re-edit path, and the same 20s budget, as
  // gimp_add_adjustment (not gimp_filter's own list/set_visibility/delete, 15s, which only manage
  // the stack and never touch a filter's own config).
  gimp_add_effect: 20_000,
  gimp_crop_document: 20_000,
  gimp_resize_image: 45_000,
  gimp_transform_canvas: 60_000,
  gimp_get_preview: 30_000,
  // exact: true renders the full-resolution composite, the same work gimp_export does, and it
  // is the recommended final check before export.
  gimp_get_histogram: 90_000,
  gimp_compare: 45_000,
  // op=create dispatches the same `export` op gimp_save_xcf does (to an
  // internal path instead of a caller-supplied one) — matched to
  // gimp_save_xcf/gimp_export's own budget for the same reason: a call that
  // outlasts it reports gimp_still_working instead of the checkpoint it
  // was asked for. op=restore's open+close pair is comparatively cheap, and
  // list/delete touch no bridge op at all, but the tool shares one timeout
  // across whichever op a call makes.
  gimp_checkpoint: 90_000,
  // gimp_layer: merge_down and flatten render every touched layer's live filters at full
  // resolution before compositing -- the same class of cost gimp_export/gimp_save_xcf/gimp_bake
  // already budget 90s for -- and every other sub-op still pays a proxy rebuild on top of its own
  // cost, so the whole tool shares that one, higher budget rather than a per-op split.
  gimp_layer: 90_000,
  // gimp_bake: `Drawable.merge_filters()` renders every live filter at full resolution -- the
  // same class of cost gimp_export/gimp_save_xcf already budget 90s for, and `all: true` can do
  // this for several layers in one call.
  gimp_bake: 90_000,
  // gimp_create_document: builds an image and its default preview proxy, no file I/O -- cheap,
  // same order of magnitude as gimp_inspect.
  gimp_create_document: 15_000,
  // gimp_place_image: loads a file plus an optional scale of the placed layer -- matched to
  // gimp_open_document's own budget for the same class of file-load cost.
  gimp_place_image: 30_000,
  // gimp_canvas: a resize-canvas primitive plus (unless fill is transparent) one full-canvas
  // fill layer -- matched to gimp_resize_image's own budget for the same "grows the working set"
  // reasoning, though canvas extend itself is cheaper since it never resamples existing pixels.
  gimp_canvas: 30_000,
  // gimp_convert_image_mode: a single base-type conversion pass over the whole image -- matched
  // to gimp_resize_image's budget for the same "full-image pass" class of cost.
  gimp_convert_image_mode: 30_000,
  // gimp_text: a font-list read (retried while a fresh session loads its fonts) plus one text
  // render, which scales with font size and text length.
  gimp_text: 30_000,
  // gimp_select: every mode measured live (GIMP 3.2.6, ~24MP) well under 3s -- mode=rectangle
  // 0.58s, mode=color_range by sample point with sample_merged (the expensive path: a whole-image
  // duplicate + flatten to read one composite pixel) 2.2s. Budgeted generously for a slower
  // machine and combine != 'replace''s extra scratch-channel round trip, still a fraction of the
  // heavier gimp_* budgets below.
  gimp_select: 20_000,
  // gimp_select_object: the picture out (~2 s at 24 MP), the segmentation model on one thread
  // (~5 s, several times that on a slow machine or for its first load) and the mask back in,
  // its edge redrawn along hair (~10 s more at 50 MP).
  gimp_select_object: 120_000,
  // gimp_cut_out: a full-size merged copy, or a part of one scaled and copied into another image.
  gimp_cut_out: 60_000,
  // gimp_modify_selection: feather is flat ~0.5-0.6s regardless of radius (a GEGL blur); expand/
  // contract/border are morphological ops whose cost scales with BOTH the radius and the
  // document's own megapixels, so the cap itself shrinks on a large document
  // (`effective_morphology_px`, bridge/lib.py) -- MAX_MORPHOLOGY_PX (150) only applies at or
  // below MORPHOLOGY_BASELINE_MP (24). Measured live, border (the most expensive of the three) at
  // its EFFECTIVE cap: ~30s at 150px on a ~24MP image, ~11.8s at the scaled 36px cap on ~100MP,
  // ~27.2s at the scaled 17px cap on ~216.8MP (this bridge's own largest allowed document) -- all
  // inside this budget, with headroom for a slower host.
  gimp_modify_selection: 90_000,
  // gimp_layer_mask: op=create from a channel measured live at ~34ms on a ~24MP image (a mask
  // attach, not a full-canvas pixel scan) -- delete/apply/invert are all cheaper still. Budgeted
  // in the same class as gimp_create_document/gimp_close_document for headroom on a slower
  // machine, not because anything measured approaches it.
  gimp_layer_mask: 15_000,
  // gimp_get_selection_preview: measured live at ~7.9s at max_px=2048 (the largest allowed render)
  // on a ~24MP image -- the same class of cost gimp_get_preview's own 30s budget covers.
  gimp_get_selection_preview: 30_000,
  // gimp_transform_layer: a per-LAYER transform (not the whole canvas every other geometry tool
  // above moves). Measured live (GIMP 3.2.6, EDITMAMEI_GIMP_PERF=1 runs of tests/gimp-live's own
  // timing tests), cold start excluded (paid once per session, on whichever gimp_* call happens
  // to be first):
  //   on a fresh ~24MP (6016x4000) 8-bit layer:
  //     scale 2x (-> ~96MP) ~4.0s, rotate 33° ~1.8s, free (scale+rotate+offset) ~1.5s
  //   on a result near the bridge's own precision-aware size cap (the actual worst case a
  //   caller can reach without being refused outright) -- ~217MP at 8-bit, ~106MP at 16-bit:
  //     scale ~8.7s (8-bit) / ~7.6s (16-bit), rotate ~7.7s (8-bit) / ~5.4s (16-bit)
  // GitHub's hosted runners take far longer near the cap: Windows ~18-25s for all four, macOS
  // ~22-24s at 8-bit and 38s (rotate) / 49s (scale) at 16-bit, where a ~120MP 16-bit layer and
  // its result pass 2GB on a 7GB machine. A call past its budget reports gimp_still_working and
  // the op runs on, so the budget keeps that slowest case near 55% of it, as gimp_layer and gimp_bake allow.
  gimp_transform_layer: 90_000,
  // gimp_match_layer: two cropped throwaway renders plus the ring growth. Measured on a 24 MP
  // (6016x4000) document: 1.4 s for a 600x400 layer, 6.4 s for 2000x1500, 22 s for a 4000x3000
  // layer with the default 400 px surround (3.9 s with reference 'below', which skips the growth;
  // edge options add ~1 s). Budgeted at ~3x the worst case.
  gimp_match_layer: 70_000,
  // gimp_retouch: spot_heal is the cost driver (a selection + histogram read per candidate, then
  // ~9 heal dabs per spot, each as wide as 2.6x the radius). Measured on a 24 MP (6016x4000)
  // document: 50 spots of radius 20 in 4.4 s, 50 of radius 100 in 55 s, 3 of radius 500 in 10 s
  // (~3.5 s each, so 50 of them would take about 175 s). Budgeted at 240 s.
  gimp_retouch: 240_000,
  // gimp_fill: a canvas-sized layer plus one gradient render; a 24 MP document takes a few seconds.
  gimp_fill: 60_000,
};

/**
 * Community tools with no `TOOL_TIMEOUT_BUDGETS_MS` entry — every row they
 * map to had fewer than 10 measured calls, too little signal to derive a
 * number from — mapped to why the shared default is the deliberate choice
 * here rather than an oversight. `getToolTimeoutMs()` falls back to
 * `DEFAULT_SCRIPT_TIMEOUT_MS` for these exactly as it does for an
 * unrecognized name.
 */
export const TOOLS_WITHOUT_A_BUDGET: Record<string, string> = {
  report_problem: 'n=3 measured calls',
  ps_calculations: 'n=8 measured calls',
  list_folder: 'no measured calls yet; it stops by itself after its own set times, no editor call',
};

/**
 * Optional global override for a machine slower than the ones the budgets
 * above were measured on, read ONCE at module load — not per call, so it
 * can't change mid-process — and applied only inside `getToolTimeoutMs()`.
 * It never touches an explicit `timeoutMs` a handler passes directly to
 * `runScript`, which always means exactly what the caller wrote, nor the
 * deadline math in `run-script.ts`, which works in absolute remaining time
 * regardless of how the budget it was given was computed.
 *
 * Set to a positive number of milliseconds, every table/default budget
 * scales by `value / DEFAULT_SCRIPT_TIMEOUT_MS` — a tool with no table entry
 * gets exactly this value; a tool with a derived budget keeps its
 * proportion relative to the others instead of collapsing to one flat
 * number. The scale is capped at 10x (documented alongside the variable
 * itself — see docs/installation.md) so a typo'd extra zero doesn't turn every timeout in
 * the process into a multi-hour hang; `getToolTimeoutMs()` clamps its
 * RESULT to `SCRIPT_TIMEOUT_FLOOR_MS` separately, so a small value here
 * can't push a tool below the floor either. A malformed value (not a
 * positive number) is ignored with a warning rather than silently taken as
 * 1x or crashing the process.
 */
const MAX_SCRIPT_TIMEOUT_SCALE = 10;

function resolveScriptTimeoutScale(): number {
  const raw = process.env.EDITMAMEI_SCRIPT_TIMEOUT_MS;
  if (!raw) return 1;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    logger.warn(`EDITMAMEI_SCRIPT_TIMEOUT_MS="${raw}" is not a positive number — ignoring it.`);
    return 1;
  }
  return Math.min(n / DEFAULT_SCRIPT_TIMEOUT_MS, MAX_SCRIPT_TIMEOUT_SCALE);
}

/**
 * The resolved `EDITMAMEI_SCRIPT_TIMEOUT_MS` multiplier, fixed at module load.
 *
 * Exported for tests that need to pin scale-DEPENDENT behaviour rather than
 * re-deriving the arithmetic themselves: a value computed in a test tracks what
 * the test author believed, not what this function returns, so it goes on
 * agreeing after the function changes.
 */
export const SCRIPT_TIMEOUT_SCALE = resolveScriptTimeoutScale();

/**
 * The budget for one MCP tool call — the budget the tool declares on its own
 * definition if it does, otherwise this tool's table entry if it has one,
 * otherwise `DEFAULT_SCRIPT_TIMEOUT_MS`, scaled by
 * `EDITMAMEI_SCRIPT_TIMEOUT_MS` if set, and floored at
 * `SCRIPT_TIMEOUT_FLOOR_MS` regardless of how small that scaling would
 * otherwise make it. Consumed once per dispatch by `ToolRegistry.execute`
 * (see `tool-budget-context.ts`) to compute that call's deadline.
 * `Object.hasOwn` guards a lookup name that collides with an inherited
 * `Object.prototype` member (e.g. `'toString'`), which would otherwise read
 * back a function instead of `undefined` and multiply to `NaN`.
 *
 * A non-finite entry (the deliberate opt-out — see `ps_sequence`) returns
 * unchanged. Scaling it would not: a small enough `EDITMAMEI_SCRIPT_TIMEOUT_MS`
 * underflows the scale to exactly 0, and `Infinity * 0` is `NaN`, which the
 * floor's `Math.max` propagates rather than catching. A `NaN` deadline compares
 * false against every bound, so it would reach a platform runner as a timeout
 * and fail every script instantly.
 */
export function getToolTimeoutMs(toolName: string, declaredBudgetMs?: number): number {
  const base =
    declaredBudgetMs ??
    (Object.hasOwn(TOOL_TIMEOUT_BUDGETS_MS, toolName)
      ? TOOL_TIMEOUT_BUDGETS_MS[toolName]
      : DEFAULT_SCRIPT_TIMEOUT_MS);
  if (!Number.isFinite(base)) return base;
  return Math.max(Math.round(base * SCRIPT_TIMEOUT_SCALE), SCRIPT_TIMEOUT_FLOOR_MS);
}

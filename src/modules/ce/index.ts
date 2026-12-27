/**
 * The CE (Community) module — the free, built-in tool set that ships inside the
 * host package and loads locally.
 *
 * Holds only community-tier tool factories. The dev/community/pro edition filter
 * is retained as defense-in-depth: a dev-tier tool that slipped into a CE factory
 * is dropped from shipped (community/pro) bundles, while a dev build still sees it.
 * No license gate here — community tools are always available.
 */

import { KERNEL_ABI, type EditmameiModule, type HostApi } from '../../kernel/host-api.js';
import { EDITION } from '../../edition.js';
import { isToolAllowedInEdition } from '../../core/tool-tiers.js';

import { createDocumentTools } from '../../tools/document-tools.js';
import { createLayerTools } from '../../tools/layer-tools.js';
import { createGroupTools } from '../../tools/group-tools.js';
import { createImageTools } from '../../tools/image-tools.js';
import { createImagePlacementTools } from '../../tools/image-placement-tools.js';
import { createLayerPropertiesTools } from '../../tools/layer-properties-tools.js';
import { createLayerTransformTools } from '../../tools/layer-transform-tools.js';
import { createFilterTools } from '../../tools/filter-tools.js';
import { createAdjustmentTools } from '../../tools/adjustment-tools.js';
import { createTextTools } from '../../tools/text-tools.js';
import { createSelectionTools } from '../../tools/selection-tools.js';
import { createHistoryTools } from '../../tools/history-tools.js';
import { createLayerOrderingTools } from '../../tools/layer-ordering-tools.js';
import { createPreviewTools } from '../../tools/preview-tools.js';
import { createInspectTools } from '../../tools/inspect-tools.js';
import { createOverviewTools } from '../../tools/overview-tools.js';
import { createDiagnosticsTools } from '../../tools/diagnostics-tools.js';
import { createRetouchTools } from '../../tools/retouch-tools.js';
import { createBrushTools } from '../../tools/brush-tools.js';
import { createTransformCanvasTools } from '../../tools/transform-canvas-tools.js';
import { createGuideTools } from '../../tools/guide-tools.js';
import { createDetectionTools } from '../../tools/detection-tools.js';
import { createPortraitTools } from '../../tools/portrait-tools.js';
import { createSceneTools } from '../../tools/scene-tools.js';
import { createPathTools } from '../../tools/path-tools.js';
import { createVectorMaskTools } from '../../tools/vector-mask-tools.js';
import { createChannelComposeTools } from '../../tools/channel-compose-tools.js';
import { createShapeTools } from '../../tools/shape-tools.js';
import { createSkyTools } from '../../tools/sky-tools.js';
import { createRelightTools } from '../../tools/relight-tools.js';
import { createGenerativeRemoveTools } from '../../tools/generative-remove-tools.js';
import { createCameraRawTools } from '../../tools/camera-raw-tools.js';
import { createRawDevelopTools } from '../../tools/raw-develop-tools.js';
import { createSequenceTools } from '../../tools/sequence-tools.js';
import { createFolderTools } from '../../tools/folder-tools.js';
import { createActionTools } from '../../tools/action-tools.js';

// CE-tier factories; each takes (connection, snippetClient). Exported so the
// leak-guard test (tests/integration/readme-leak-guard.test.ts) can derive
// its scan list straight from this array instead of hand-copying it — a
// hand copy previously drifted stale and silently stopped scanning 11
// factories' worth of tool descriptions.
export const ceFactories = [
  createDocumentTools,
  createLayerTools,
  createGroupTools,
  createImageTools,
  createImagePlacementTools,
  createLayerPropertiesTools,
  createLayerTransformTools,
  createFilterTools,
  createAdjustmentTools,
  createTextTools,
  createSelectionTools,
  createHistoryTools,
  createLayerOrderingTools,
  createPreviewTools,
  // ps_inspect consolidates the read-only state readers
  // (get_metadata/get_layer_tree/get_history/get_selection_info). The
  // verification primitives (get_preview/get_histogram/compare_regions/
  // get_layer_bounds_diff/get_selection_preview) stay separate, named tools.
  createInspectTools,
  createOverviewTools,
  // report_problem — writes an anonymized diagnostic bundle to Downloads
  // for bug reports. Meta tool; does not touch Photoshop.
  createDiagnosticsTools,
  // list_folder — finds files in a folder and the ones inside it, and says what each photo is; no editor.
  (_connection: unknown, _snippet: unknown) => createFolderTools(),
  createRetouchTools,
  createBrushTools,
  // Canvas + guide tools (warp_layer is Pro, registered by the Pro module).
  // transform_layer's op=skew/op=free ride the existing
  // createLayerTransformTools above.
  createTransformCanvasTools,
  createGuideTools,
  // Local-vision perception — ps_detect (faces + COCO-80 objects via on-device
  // ONNX).
  createDetectionTools,
  // Detection-driven orchestration — ps_portrait_touchup (dodge_face /
  // soften_skin). Removing, isolating and labelling a named object are verb ops
  // (retouch, select, text) built on ps_detect.
  createPortraitTools,
  // Path-interchange surface + vector masks — ps_path (selection↔path
  // round-trip + stroke/fill/clip) and ps_vector_mask (path → vector mask).
  createPathTools,
  createVectorMaskTools,
  // Channel-compose — ps_apply_image + ps_calculations (AM Apply Image /
  // Calculations; channel math for blends + advanced masks).
  createChannelComposeTools,
  // The Actions palette — ps_list_actions + ps_play_action. Play honors the
  // user's code-execution switch, because an action can contain a script step.
  createActionTools,
  // Shape layers — ps_shape (vector rectangle/ellipse/line, coordinate-baking).
  // Aiming goes through the grounded `placement` path.
  createShapeTools,
  // Sky Replacement — ps_replace_sky (Sensei composite; emits a layer group,
  // not a selection). Takes no coordinates, which is why it ships while the
  // point-prompt selector waits on the coordinate work.
  createSkyTools,
  // Relight — ps_relight (Photoshop 28's Relight layer, a cloud render that spends
  // the person's Adobe Firefly credits; asks for approval through elicitation).
  createRelightTools,
  // Generative Remove — ps_generative_remove (Photoshop's Remove button on the
  // selection, a cloud render that spends Adobe Firefly credits; asks every time).
  // Reached through retouch op=generative_remove.
  createGenerativeRemoveTools,
  // Camera Raw Filter — ps_apply_camera_raw (apply, re-tune or read a re-editable Smart Filter).
  createCameraRawTools,
  // Smart filters (2026-08-08) — reading and managing the re-editable filter
  // stack on a Smart Object merged into ps_filter
  // (op=list/set_visibility/set_blend/remove, 2026-08-09) rather than
  // registering as its own tool; createFilterTools above covers it, and
  // src/tools/smart-object-tools.ts now only exports handlers ps_filter and
  // ps_inspect what=smart_object call into.
  // ps_resolve_placement (the spatial-grounding locator) is registered by the
  // Pro module. The grounding ENGINE (src/perception/grounding-*) stays
  // CE-host-shipped: the community tools above import it directly for their
  // placement params.
  // NOTE: createSceneTools is registered separately in register() below — it needs
  // host.invokeTool (the cross-module broker) to reach the Pro select_subject_instance
  // refine, which the generic (connection, snippet) factory call can't supply.
];

export const ceModule: EditmameiModule = {
  manifest: { id: 'ce', name: 'Editmamei Community Tools', abi: KERNEL_ABI },

  register(host: HostApi): void {
    const { connection, snippet } = host;
    const defs = [
      ...ceFactories.flatMap((f) => f(connection, snippet)),
      // Scene Model — ps_read_scene (perception read) + ps_select_by_reference
      // (named region → real pixel selection; the rectangle-reflex kill).
      // Reuses the detection decode + CE-native recipes. Passed host.invokeTool
      // so subject can refine through the Pro select_subject_instance (Sensei)
      // when entitled, else CE fallback.
      ...createSceneTools(connection, snippet, { invokeTool: host.invokeTool }),
      // ps_develop_raw — develops a raw FILE through its Camera Raw sidecar, then opens it
      // through host.invokeTool.
      ...createRawDevelopTools(host.invokeTool),
      // ps_sequence — runs an ordered list of already-registered tool calls
      // through host.invokeTool (the cross-module broker) and validates each
      // one against host.hasTool (the live registry), so it needs a shape the
      // generic (connection, snippet) factory call can't supply. hasTool is
      // optional on HostApi for cross-version compatibility; this kernel
      // always provides it. The throw below is unreachable today — it exists
      // so a future host missing the method reports why validation refused
      // rather than reporting every step as an unregistered tool.
      ...createSequenceTools(host.invokeTool, (name) => {
        if (!host.hasTool) {
          throw new Error(`cannot validate "${name}" — this host does not expose hasTool`);
        }
        return host.hasTool(name);
      }),
    ].filter((def) => isToolAllowedInEdition(def.tool.name, EDITION));
    host.registerTools(defs);
  },
};

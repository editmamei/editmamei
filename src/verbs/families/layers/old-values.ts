/** Where each old op value of the tools the layers verbs replace went; see ../../old-values.ts. */
import type { OldValueHome } from '../../old-values.js';
import { LAYER_STYLES } from './spec.js';

const WARP_PLACEMENT =
  'Warping along a curve, around a point or toward a point took a named placement, and the placement resolver is retired. Select the shape the layer should take and use warp_layer mode=outline, or describe the bend with mode=mesh lift and bend_at.';

export const LAYERS_OLD_VALUES: Record<string, OldValueHome> = {
  // ── layer_style: the old tool's style is the verb's style field; adding is op=add ──
  ...Object.fromEntries(
    LAYER_STYLES.map((s) => [
      `ps_add_layer_style.style=${s}`,
      { verb: 'layer_style', op: 'add' } as OldValueHome,
    ])
  ),

  // ── smart_object ──
  'ps_convert_to_smart_object.mode=new_via_copy': { verb: 'smart_object', op: 'copy' },

  // ── transform_layer ──

  // ── place_image: one verb call runs the three steps ──
  ...Object.fromEntries(
    ['copy', 'measure', 'place'].map((op) => [
      `gimp_cut_out.op=${op}`,
      { verb: 'place_image', op: 'cut_out' } as OldValueHome,
    ])
  ),

  // ── warp_layer: the placement-driven modes went with the placement resolver ──
  ...Object.fromEntries(
    ['ps_warp_layer_along', 'ps_warp_layer_region', 'ps_warp_layer_to'].map((t) => [
      `${t}.*`,
      { retired: WARP_PLACEMENT } as OldValueHome,
    ])
  ),
};

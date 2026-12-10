/**
 * Where each op value of the tools the retouch family replaces went (old-values.ts explains the
 * kinds). gimp_retouch's heal, clone and spot_heal, and ps_retouch's patch, are retouch ops of the
 * same name, so they need no line.
 */
import type { OldValueHome } from '../../old-values.js';

const ON_A_REAL_MASK =
  'select mode=subject, or mode=object with a box from find_objects, then add_adjustment or retouch does it on a real mask.';

export const RETOUCH_OLD_VALUES: Record<string, OldValueHome> = {
  'ps_retouch.method=content_aware_fill': { verb: 'retouch', op: 'fill' },
  'ps_retouch.method=content_aware_move': { verb: 'retouch', op: 'move' },
  'ps_portrait_touchup.op=dodge_face': {
    retired: `it brightened an ellipse drawn around each face box, a mask too coarse to keep. ${ON_A_REAL_MASK}`,
  },
  'ps_portrait_touchup.op=soften_skin': {
    retired: `it blurred an ellipse drawn around each face box, eyes, brows and lips included. ${ON_A_REAL_MASK}`,
  },
};

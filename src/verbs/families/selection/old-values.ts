/** Where each old op value of the tools the selection verbs replace went; see ../../old-values.ts. */
import type { OldValueHome } from '../../old-values.js';

export const SELECTION_OLD_VALUES: Record<string, OldValueHome> = {
  // ── modify_selection ──
  'gimp_modify_selection.op=invert': { verb: 'select', op: 'invert' },
  'gimp_modify_selection.op=delete': { verb: 'saved_selection', op: 'delete' },

  // ── saved_selection ──
  'ps_selection_channel.op=duplicate': { verb: 'saved_selection', op: 'duplicate' },
};

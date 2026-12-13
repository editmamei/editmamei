import type { Family } from '../index.js';
import { LOOK_CONVERSIONS } from './conversions.js';
import { gimpLook } from './gimp.js';
import { photocraftLook } from './photocraft.js';
import { photoshopLook } from './photoshop.js';
import { LOOK_FAMILY_VERBS } from './spec.js';

// gimp_compare's modes are the verb's own ops, and the other tools have no op field.
const LTRB = 'The rectangle is {x, y, width, height}, not its left, top, right and bottom edges.';
const ledger = (field: string, note: string) => ({ verb: 'compare', field, note });

export const lookFamily: Family = {
  verbs: LOOK_FAMILY_VERBS,
  bindings: { photoshop: photoshopLook, gimp: gimpLook, photocraft: photocraftLook },
  oldFields: {
    ...Object.fromEntries(
      ['left', 'top', 'right', 'bottom'].flatMap((edge) => [
        [`ps_compare_regions.region_a_${edge}`, ledger('a', LTRB)],
        [`ps_compare_regions.region_b_${edge}`, ledger('b', LTRB)],
        [`ps_get_layer_bounds_diff.target_${edge}`, ledger('region', LTRB)],
      ])
    ),
    'gimp_get_histogram.mask': {
      verb: 'get_histogram',
      field: 'selected_only',
      note: 'It measures the current selection, not a channel named by the call: saved_selection load the one you want first.',
    },
    ...Object.fromEntries(
      ['a', 'b'].map((side) => [
        `gimp_compare.region_${side}`,
        ledger(side, 'The same rectangle, as {x, y, width, height}.'),
      ])
    ),
    'gimp_get_histogram.exact': {
      verb: 'get_histogram',
      field: 'region',
      note: 'Built in: the verb always reads at full resolution, region included, as exact true did.',
    },
    'gimp_get_selection_preview.channel': {
      verb: 'selection_preview',
      field: 'name',
      note: 'The saved selection to show, by name.',
    },
    'gimp_get_selection_preview.style': {
      verb: 'selection_preview',
      field: 'view',
      note: 'overlay and mask are the same two views, now alike in every editor: overlay washes the selected area red (GIMP’s own washed the rest) and mask is black where selected.',
    },
  },
  conversions: LOOK_CONVERSIONS,
};

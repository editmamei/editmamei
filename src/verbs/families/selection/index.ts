import type { Family } from '../index.js';
import { SELECTION_CONVERSIONS } from './conversions.js';
import { gimpSelectionFamily } from './gimp.js';
import { SELECTION_OLD_VALUES } from './old-values.js';
import { photocraftSelection } from './photocraft.js';
import { photoshopSelection } from './photoshop.js';
import { SELECTION_FAMILY_VERBS } from './spec.js';

export const selectionFamily: Family = {
  verbs: SELECTION_FAMILY_VERBS,
  bindings: {
    photoshop: photoshopSelection,
    gimp: gimpSelectionFamily,
    photocraft: photocraftSelection,
  },
  oldValues: SELECTION_OLD_VALUES,
  oldFields: {
    'gimp_modify_selection.output': {
      verb: 'modify_selection',
      field: 'save_as',
      note: 'The result goes to a saved selection, named, and the current selection stays as it was.',
    },
  },
  conversions: SELECTION_CONVERSIONS,
};

import type { Family } from '../index.js';
import { DOCUMENT_CONVERSIONS } from './conversions.js';
import { gimpDocument } from './gimp.js';
import { DOCUMENT_OLD_VALUES } from './old-values.js';
import { photocraftDocument } from './photocraft.js';
import { photoshopDocument } from './photoshop.js';
import { DOCUMENT_FAMILY_VERBS } from './spec.js';

export const documentFamily: Family = {
  verbs: DOCUMENT_FAMILY_VERBS,
  bindings: { photoshop: photoshopDocument, gimp: gimpDocument, photocraft: photocraftDocument },
  oldValues: DOCUMENT_OLD_VALUES,
  oldFields: {
    'ps_close_document.name': {
      retired:
        'Every verb call names its document by id; close_photo takes the id that open_photo and inspect give.',
    },
    'gimp_canvas.offset_x': {
      verb: 'canvas_size',
      field: 'offset',
      note: 'offset is [x, y]: the image’s top-left corner in the new canvas, not with anchor.',
    },
    'gimp_canvas.offset_y': {
      verb: 'canvas_size',
      field: 'offset',
      note: 'offset is [x, y]: the image’s top-left corner in the new canvas, not with anchor.',
    },
    'gimp_create_document.precision': {
      verb: 'new_canvas',
      field: 'bit_depth',
      note: 'precision "16" and "32" are bit_depth 16 and 32; left out it is 8.',
    },
    'ps_create_document.resolution': {
      verb: 'new_canvas',
      field: 'ppi',
      note: 'Pixels per inch, 1-2400, default 72 as before.',
    },
  },
  conversions: DOCUMENT_CONVERSIONS,
};

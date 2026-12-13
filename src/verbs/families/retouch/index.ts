import type { Family } from '../index.js';
import { RETOUCH_CONVERSIONS } from './conversions.js';
import { gimpRetouch } from './gimp.js';
import { RETOUCH_OLD_VALUES } from './old-values.js';
import { photocraftRetouch } from './photocraft.js';
import { photoshopRetouch } from './photoshop.js';
import { RETOUCH_FAMILY_VERBS } from './spec.js';

export const retouchFamily: Family = {
  verbs: RETOUCH_FAMILY_VERBS,
  bindings: { photoshop: photoshopRetouch, gimp: gimpRetouch, photocraft: photocraftRetouch },
  oldValues: RETOUCH_OLD_VALUES,
  oldFields: {
    'ps_portrait_touchup.amount': {
      retired:
        'It set the strength of dodge_face and soften_skin, which are retired; add_adjustment or retouch on a real mask sets its own strength.',
    },
    'ps_portrait_touchup.face_threshold': {
      retired: 'It picked faces for dodge_face and soften_skin, which are retired.',
    },
    'ps_portrait_touchup.max_dimension': {
      retired: 'It sized the face search for dodge_face and soften_skin, which are retired.',
    },
    'gimp_retouch.source': {
      verb: 'retouch',
      field: 'offset_px',
      note: 'offset_px is where to sample from the stroke’s first point: [source.x - x, source.y - y].',
    },
    'gimp_retouch.source_offset': {
      verb: 'retouch',
      field: 'offset_px',
      note: 'offset_px is [dx, dy], as source_offset was.',
    },
    'gimp_retouch.hardness': {
      verb: 'retouch',
      field: 'hardness_pct',
      note: 'Percent, 0-100, where hardness was 0-1.',
    },
    'gimp_retouch.target': {
      verb: 'retouch',
      field: 'in_place',
      note: 'in_place true is target in_place; false is a copy above, the old default.',
    },
    'gimp_retouch.source_layer_id': {
      verb: 'retouch',
      field: 'source_layer',
      note: 'The layer is named, not given by id.',
    },
    'ps_retouch.offset_x': {
      verb: 'retouch',
      field: 'offset_px',
      note: 'offset_px is [dx, dy]; offset_x is its first number.',
    },
    'ps_retouch.offset_y': {
      verb: 'retouch',
      field: 'offset_px',
      note: 'offset_px is [dx, dy]; offset_y is its second number.',
    },
    'ps_edit_object.label': {
      verb: 'retouch',
      field: 'object',
      note: 'object.label; remove is op=fill with object, and around=box replaces the box as remove did.',
    },
    'ps_edit_object.all': { verb: 'retouch', field: 'object', note: 'all is object.which=all.' },
    'ps_edit_object.object_threshold': {
      verb: 'retouch',
      field: 'object',
      note: 'object.min_confidence.',
    },
    'ps_edit_object.max_dimension': { verb: 'retouch', field: 'object', note: 'object.max_px.' },
    'ps_edit_object.amount': {
      verb: 'add_effect',
      field: 'radius_px',
      note: 'blur_background’s blur is add_effect type=gaussian_blur on the inverted named-object selection; spotlight’s darkening is an add_adjustment there.',
    },
    'ps_retouch.patch_color': { verb: 'retouch', field: 'color_amount' },
    'ps_retouch.heal_smooth_factor': { verb: 'retouch', field: 'smoothing' },
    'ps_retouch.transparent': { verb: 'retouch', field: 'respect_transparency' },
  },
  conversions: RETOUCH_CONVERSIONS,
};

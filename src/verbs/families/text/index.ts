import type { Family } from '../index.js';
import { TEXT_CONVERSIONS } from './conversions.js';
import { gimpText } from './gimp.js';
import { TEXT_OLD_VALUES } from './old-values.js';
import { photoshopText } from './photoshop.js';
import { TEXT_FAMILY_VERBS } from './spec.js';

export const textFamily: Family = {
  verbs: TEXT_FAMILY_VERBS,
  bindings: { photoshop: photoshopText, gimp: gimpText },
  oldValues: TEXT_OLD_VALUES,
  oldFields: {
    'ps_apply_brush_stroke.path': {
      verb: 'paint',
      field: 'points',
      note: 'Each anchor’s x and y; a smooth anchor’s in and out go to handles.',
    },
    'ps_apply_brush_stroke.hardness_pct': { verb: 'paint', field: 'hardness' },
    'ps_apply_brush_stroke.opacity_pct': { verb: 'paint', field: 'opacity' },
    'ps_apply_brush_stroke.flow_pct': { verb: 'paint', field: 'flow' },
    'ps_apply_brush_stroke.foreground_color': {
      verb: 'paint',
      field: 'color',
      note: 'One "#rrggbb" string, for brush and pencil.',
    },
    'ps_apply_brush_stroke.brush_preset': { verb: 'paint', field: 'brush' },
    'ps_apply_brush_stroke.apply_to_active_layer': { verb: 'paint', field: 'in_place' },
    'ps_apply_brush_stroke.source_point': {
      verb: 'retouch',
      field: 'offset_px',
      note: 'heal and clone take where to sample as an offset from the stroke’s first point; source_point on another layer is source_layer.',
    },
    'ps_path.apply_to_active_layer': { verb: 'path', field: 'in_place' },
    'ps_path.mode': { verb: 'path', field: 'blend_mode', note: 'fill only.' },
    'ps_path.closed': {
      verb: 'path',
      field: 'closed',
      note: 'Its op (create_from_placement) is retired; path op=create takes closed.',
    },
  },
  discriminators: { ps_path: 'op', ps_apply_brush_stroke: 'tool' },
  conversions: TEXT_CONVERSIONS,
};

import type { Family } from '../index.js';
import { LAYERS_CONVERSIONS } from './conversions.js';
import { gimpLayers } from './gimp.js';
import { photocraftLayers } from './photocraft.js';
import { LAYERS_OLD_VALUES } from './old-values.js';
import { photoshopLayers } from './photoshop.js';
import { LAYERS_FAMILY_VERBS } from './spec.js';

export const layersFamily: Family = {
  verbs: LAYERS_FAMILY_VERBS,
  bindings: { photoshop: photoshopLayers, gimp: gimpLayers, photocraft: photocraftLayers },
  oldValues: LAYERS_OLD_VALUES,
  oldFields: {
    'gimp_add_effect.offset_x': {
      verb: 'layer_style',
      field: 'distance_px',
      note: 'The shadow’s offset is a distance and the angle the light comes from (90 is above, so it falls below): distance_px and angle_degrees.',
    },
    'gimp_add_effect.offset_y': {
      verb: 'layer_style',
      field: 'angle_degrees',
      note: 'The shadow’s offset is a distance and the angle the light comes from (90 is above, so it falls below): distance_px and angle_degrees.',
    },
    'gimp_add_effect.width': {
      verb: 'layer_style',
      field: 'size_px',
      note: 'The stroke’s width, in pixels, for style stroke.',
    },
    'gimp_add_effect.spread': {
      verb: 'layer_style',
      field: 'spread_percent',
      note: 'The glow’s spread is a percent of its size_px, not pixels.',
    },
    'gimp_add_effect.color': {
      verb: 'layer_style',
      field: 'color',
      note: 'For stroke and outer_glow; a shadow stays black in GIMP.',
    },
    'gimp_transform_layer.delta': {
      verb: 'transform_layer',
      field: 'by',
      note: 'A move by [dx, dy] in pixels; delta {x, y} is by [x, y].',
    },
    'gimp_transform_layer.absolute': {
      verb: 'transform_layer',
      field: 'to',
      note: 'A move to [x, y], the layer’s top-left corner (anchor top_left, the default).',
    },
    'gimp_transform_layer.center_on': {
      verb: 'transform_layer',
      field: 'to',
      note: 'A move to [x, y] with anchor center.',
    },
    'gimp_place_image.parent_group': {
      verb: 'place_image',
      field: 'group',
      note: 'The group is named, not given by layer id; the layer lands at its top.',
    },
    'gimp_place_image.position': {
      verb: 'layer',
      field: 'position',
      note: 'place_image puts the layer at the top (index 0). For another index, place it, then layer op=reorder.',
    },
    'gimp_cut_out.from_image': {
      verb: 'place_image',
      field: 'from_document',
      note: 'op=cut_out: the photo the thing comes from.',
    },
    'gimp_cut_out.channel': {
      verb: 'place_image',
      field: 'label',
      note: 'op=cut_out selects the thing itself, by label or inside region.',
    },
    'gimp_cut_out.keep': {
      verb: 'place_image',
      field: 'region',
      note: 'op=cut_out: a box around the thing; how much of the photo comes along is worked out.',
    },
    'gimp_cut_out.to': {
      verb: 'place_image',
      field: 'at',
      note: 'op=cut_out: at, with width_px or height_px, for the visible thing.',
    },
    'gimp_cut_out.parent_group': {
      verb: 'place_image',
      field: 'group',
      note: 'The group is named, not given by layer id; the layer lands at its top.',
    },
    'ps_transform_layer.mode': {
      verb: 'transform_layer',
      field: 'cover',
      note: 'fit with mode fill is cover true; mode fit is the default.',
    },
    'ps_transform_layer.center_anchor': {
      verb: 'transform_layer',
      field: 'anchor',
      note: 'center_anchor false is anchor top_left; true is the default, center.',
    },
  },
  discriminators: {
    ps_add_layer_style: 'style',
    ps_transform_layer: 'op',
    gimp_transform_layer: 'op',
  },
  conversions: LAYERS_CONVERSIONS,
};

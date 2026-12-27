import type { Family } from '../index.js';
import { SCENE_CONVERSIONS } from './conversions.js';
import { gimpScene } from './gimp.js';
import { photocraftScene } from './photocraft.js';
import { photoshopScene } from './photoshop.js';
import { SCENE_FAMILY_VERBS } from './spec.js';

export const sceneFamily: Family = {
  verbs: SCENE_FAMILY_VERBS,
  bindings: { photoshop: photoshopScene, gimp: gimpScene, photocraft: photocraftScene },
  conversions: SCENE_CONVERSIONS,
  oldFields: {
    'ps_select.placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_shape.placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_crop_document.placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_transform_layer.placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_path.placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_filter.center_placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_apply_brush_stroke.placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_apply_brush_stroke.source_placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_retouch.source_placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_retouch.destination_placement': {
      retired:
        'Placement aimed a call by named anchors through the placement resolver, which is retired. Give the points or the box directly: read them from a preview, or take a box from find_objects.',
    },
    'ps_read_scene.save_regions': {
      retired:
        'It saved the named regions of the removed mask recipes as channels; select makes each region now, and saved_selection save keeps one.',
    },
    'ps_read_scene.composition_context': {
      retired:
        'It fed the removed region recipes. inspect and a preview give the picture’s layout.',
    },
    'ps_select_by_reference.instance': {
      retired: 'The whole tool is retired; select mode=named_object takes which.',
    },
    'ps_select_by_reference.refresh': {
      retired: 'The whole tool is retired; select runs fresh each call.',
    },
    'ps_select_by_reference.max_dimension': {
      retired: 'The whole tool is retired; select works at the document’s own size.',
    },
    'ps_select_by_reference.composition_context': {
      retired: 'The whole tool is retired; it fed the removed region recipes.',
    },
    'ps_relight.original_lighting': {
      verb: 'relight',
      field: 'original_light_pct',
      note: 'How much of the photo’s own light stays, in percent.',
    },
  },
};

/**
 * Part of the Photos family (selection_preview: Editing): reading the image by numbers and seeing the
 * selection. Every verb here is read-only: the selection, the active layer and the
 * history are left exactly as they were.
 */
import { defineVerb } from '../../define.js';
import type { VerbSpec } from '../../types.js';
import { REGION } from '../fields.js';
import { CHANNELS } from './stats.js';

export const getHistogram = defineVerb({
  name: 'get_histogram',
  family: 'photos',
  title: 'Histogram',
  what: 'Measure the tones of the image as it looks now, every visible layer counted: for each channel its mean, spread, median, percentiles, the share clipped at 0 and at 255, and the 256-value histogram.',
  when: 'Use it to check clipping and exposure by numbers before and after an edit. Read-only, and the selection does not limit it. The result names the weights the editor uses for luminance; Photoshop and GIMP use different ones; PhotoCraft’s are Photoshop’s.',
  ops: [
    {
      name: 'default',
      consistency: 'calibrated',
      summary:
        'channels picks luminance, red, green and blue (default all four); region measures one rectangle; selected_only counts only the selected pixels.',
      fields: ['channels', 'region', 'selected_only'],
      example: { channels: ['luminance', 'red'] },
    },
  ],
  input: {
    type: 'object',
    properties: {
      channels: {
        type: 'array',
        items: { type: 'string', enum: [...CHANNELS] },
        minItems: 1,
        uniqueItems: true,
        description: 'Which channels to measure. Default all four.',
      },
      region: {
        ...REGION,
        description:
          'Measure only this rectangle, in document pixels. It must lie inside the image.',
      },
      selected_only: {
        type: 'boolean',
        description:
          'Count only the pixels the current selection covers (with region: the part of it inside region). Needs a selection. GIMP and PhotoCraft count pixels selected at half or more; Photoshop weighs soft edges. Default false.',
      },
    },
  },
  scope: 'document',
  readOnly: true,
  activity: 'read',
  replaces: ['ps_get_histogram', 'gimp_get_histogram'],
});

export const compare = defineVerb({
  name: 'compare',
  family: 'photos',
  title: 'Compare',
  what: 'Measure parts of the image against each other by numbers, on the image as it looks now.',
  when: 'Read-only: the selection and the active layer stay as they were. Use it when judging by eye is not enough: do two areas match in tone or color, what did the live filters change, did a layer land where it should.',
  opField: 'op',
  ops: [
    {
      name: 'before_after',
      consistency: 'n/a',
      summary:
        'The image without and with its live filters (GIMP; in PhotoCraft its visible adjustment layers and enabled Smart Filters), whole or in region: the stats of each and their difference, measured on a render max_px on its long edge (default 1024); channels limits the channels; include_previews also returns the two renders.',
      fields: ['region', 'channels', 'max_px', 'include_previews'],
      example: { op: 'before_after' },
    },
    {
      name: 'regions',
      consistency: 'calibrated',
      summary:
        'The stats of a and of b, and their difference (b minus a); channels limits the channels.',
      fields: ['a', 'b', 'channels'],
      requires: ['a', 'b'],
      example: {
        op: 'regions',
        a: { x: 0, y: 0, width: 400, height: 300 },
        b: { x: 800, y: 0, width: 400, height: 300 },
      },
    },
    {
      name: 'layer_to_region',
      consistency: 'exact',
      summary:
        'How far the pixels of layer sit from region (Photoshop, PhotoCraft): the offset of each edge in pixels, the scale, and aligned when every edge is within tolerance_px.',
      fields: ['layer', 'region', 'tolerance_px'],
      requires: ['layer', 'region'],
      example: {
        op: 'layer_to_region',
        layer: 'Logo',
        region: { x: 80, y: 80, width: 400, height: 200 },
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to compare. One per call.' },
      region: {
        ...REGION,
        description:
          'before_after: measure only this rectangle. layer_to_region: where the layer should sit. In document pixels.',
      },
      a: { ...REGION, description: 'The first rectangle, in document pixels.' },
      b: { ...REGION, description: 'The second rectangle, in document pixels.' },
      layer: { type: 'string', description: 'The layer to check, by its name.' },
      channels: {
        type: 'array',
        items: { type: 'string', enum: [...CHANNELS] },
        minItems: 1,
        uniqueItems: true,
        description: 'Which channels to measure. Default all four.',
      },
      max_px: {
        type: 'integer',
        minimum: 256,
        maximum: 2048,
        description:
          'before_after: the long edge of the render measured, in pixels, 256-2048. Default 1024.',
      },
      include_previews: {
        type: 'boolean',
        description:
          'before_after: also return the before and after renders as images. Default false.',
      },
      tolerance_px: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description:
          'How far each edge may be off and still count as aligned, in pixels. Default 10.',
      },
    },
  },
  scope: 'document',
  readOnly: true,
  activity: 'read',
  replaces: ['ps_compare_regions', 'gimp_compare', 'ps_get_layer_bounds_diff'],
});

export const selectionPreview = defineVerb({
  name: 'selection_preview',
  family: 'editing',
  title: 'See the selection',
  what: 'See the current selection as an image.',
  when: 'Use it to check a selection before you edit through it. Read-only.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary:
        'view overlay (default) washes the SELECTED area red over the image, the rest shown as it is; view mask shows the selection alone, black where selected and white where not. name previews a saved selection instead of the current one. max_px caps the long edge (default 1024).',
      fields: ['view', 'max_px', 'name'],
      example: { view: 'overlay' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      view: {
        type: 'string',
        enum: ['overlay', 'mask'],
        description: 'overlay or mask. Default overlay.',
      },
      name: {
        type: 'string',
        minLength: 1,
        description:
          'Preview this saved selection, by name, instead of the current one. The current selection is left as it was.',
      },
      max_px: {
        type: 'integer',
        minimum: 256,
        maximum: 2048,
        description: 'The long edge of the image, in pixels, 256-2048. Default 1024.',
      },
    },
  },
  scope: 'document',
  readOnly: true,
  activity: 'read',
  replaces: ['ps_get_selection_preview', 'gimp_get_selection_preview'],
});

export const LOOK_FAMILY_VERBS: VerbSpec[] = [getHistogram, compare, selectionPreview];

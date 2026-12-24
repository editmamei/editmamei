/**
 * The selection family (v2 design, section 4): changing the current selection, and keeping
 * selections by name to load again later. Making a selection is core's select.
 */
import { defineVerb } from '../../define.js';
import type { VerbSpec } from '../../types.js';
import { COMBINE, LAYER, POINT } from '../fields.js';

const PX_OPS = ['feather', 'expand', 'contract', 'border', 'smooth'] as const;

export const modifySelection = defineVerb({
  name: 'modify_selection',
  family: 'editing',
  title: 'Change the selection',
  what: 'Change the current selection: soften, grow or shrink its edge, keep only a band around it, round it off, refine it around hair, or add similar colors. Every later edit is confined to the result, unless save_as keeps the result under a name and leaves the current selection alone.',
  when: 'After select. To start a new selection or invert it, use select.',
  opField: 'op',
  ops: [
    {
      name: 'feather',
      consistency: 'calibrated',
      summary: 'Soften the edge over px pixels.',
      fields: ['px', 'save_as'],
      requires: ['px'],
      example: { op: 'feather', px: 8 },
    },
    {
      name: 'expand',
      consistency: 'calibrated',
      summary:
        'Grow the selection outward by px pixels; at_canvas_bounds true grows it along the canvas edge too (Photoshop).',
      fields: ['px', 'at_canvas_bounds', 'save_as'],
      requires: ['px'],
      example: { op: 'expand', px: 4 },
    },
    {
      name: 'contract',
      consistency: 'calibrated',
      summary:
        'Shrink the selection inward by px pixels; at_canvas_bounds true shrinks it from the canvas edge too (Photoshop).',
      fields: ['px', 'at_canvas_bounds', 'save_as'],
      requires: ['px'],
      example: { op: 'contract', px: 4 },
    },
    {
      name: 'border',
      consistency: 'calibrated',
      summary: 'Keep only a band px pixels wide along the edge.',
      fields: ['px', 'save_as'],
      requires: ['px'],
      example: { op: 'border', px: 10 },
    },
    {
      name: 'smooth',
      consistency: 'calibrated',
      summary:
        'Round off jagged corners with a px pixel radius; at_canvas_bounds true rounds along the canvas edge too (Photoshop).',
      fields: ['px', 'at_canvas_bounds', 'save_as'],
      requires: ['px'],
      example: { op: 'smooth', px: 3 },
    },
    {
      name: 'harden',
      consistency: 'exact',
      summary:
        'Make a soft selection hard: pixels selected half or more become fully selected (GIMP).',
      fields: ['save_as'],
      example: { op: 'harden' },
    },
    {
      name: 'grow',
      consistency: 'calibrated',
      summary:
        'Add the neighboring pixels of similar color (Photoshop); tolerance sets how similar.',
      fields: ['tolerance', 'anti_alias', 'save_as'],
      example: { op: 'grow', tolerance: 24 },
    },
    {
      name: 'similar',
      consistency: 'calibrated',
      summary:
        'Add every pixel of similar color anywhere in the image (Photoshop); tolerance sets how similar.',
      fields: ['tolerance', 'anti_alias', 'save_as'],
      example: { op: 'similar', tolerance: 24 },
    },
    {
      name: 'refine_edge',
      consistency: 'intent',
      summary:
        'Clean the edge of a rough selection, for hair and fur (Photoshop’s Select and Mask): edge_radius_px, smoothness, feather_px, contrast, shift_edge, decontaminate.',
      fields: [
        'edge_radius_px',
        'smoothness',
        'feather_px',
        'contrast',
        'shift_edge',
        'decontaminate',
        'save_as',
      ],
      example: { op: 'refine_edge', edge_radius_px: 12, smoothness: 10, decontaminate: true },
    },
    {
      name: 'transform',
      consistency: 'exact',
      summary:
        'Scale, turn or shift the selection outline itself, not the pixels (Photoshop): width_percent, height_percent, angle_degrees, by.',
      fields: ['width_percent', 'height_percent', 'angle_degrees', 'by', 'save_as'],
      example: { op: 'transform', width_percent: 110, height_percent: 110 },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      px: {
        type: 'number',
        minimum: 0.1,
        maximum: 1000,
        description:
          'The distance in pixels, 0.1-1000: the feather radius, how far to expand or contract, the border width, or the smoothing radius. Whole pixels except for feather.',
      },
      tolerance: {
        type: 'integer',
        minimum: 0,
        maximum: 255,
        description: 'How different a color may be and still join, 0-255. Default 32.',
      },
      at_canvas_bounds: {
        type: 'boolean',
        description:
          'expand, contract, smooth: where the selection meets the canvas edge, apply the effect there too. Default false.',
      },
      anti_alias: { type: 'boolean', description: 'Smooth the added edge. Default true.' },
      edge_radius_px: {
        type: 'integer',
        minimum: 0,
        maximum: 250,
        description:
          'How wide a band along the edge is searched for fine detail, in pixels, 0-250. Larger catches more hair. Default 0.',
      },
      smoothness: {
        type: 'integer',
        minimum: 0,
        maximum: 100,
        description: 'Smooth a ragged edge, 0-100. Default 0.',
      },
      feather_px: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description: 'Soften the refined edge, in pixels, 0-1000. Default 0.',
      },
      contrast: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description: 'Sharpen a too-soft edge, 0-100 percent. Default 0.',
      },
      shift_edge: {
        type: 'number',
        minimum: -100,
        maximum: 100,
        description:
          'Move the edge in (negative) or out (positive), -100 to 100 percent. Default 0.',
      },
      decontaminate: {
        type: 'boolean',
        description:
          'Replace the background color fringe along the edge. In PhotoCraft that needs new pixels, so it adds a cleaned copy above the layer with the selection as its mask. The original stays visible: hide it to see the cut-out. Default false.',
      },
      width_percent: {
        type: 'number',
        minimum: 1,
        maximum: 10000,
        description: 'Scale the outline’s width, in percent, 1-10000. Default 100.',
      },
      height_percent: {
        type: 'number',
        minimum: 1,
        maximum: 10000,
        description: 'Scale the outline’s height, in percent, 1-10000. Default 100.',
      },
      angle_degrees: {
        type: 'number',
        minimum: -360,
        maximum: 360,
        description: 'Turn the outline clockwise, -360 to 360 degrees. Default 0.',
      },
      by: {
        ...POINT,
        description: 'Shift the outline by [dx, dy] in pixels; negative is left or up.',
      },
      save_as: {
        type: 'string',
        minLength: 1,
        description:
          'Keep the result as a saved selection of this name, replacing one of that name, and leave the current selection as it was.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_modify_selection', 'gimp_modify_selection'],
});

export const savedSelection = defineVerb({
  name: 'saved_selection',
  family: 'editing',
  title: 'Saved selections',
  what: 'Keep the current selection under a name and load it again later, in this document. A saved selection survives other selections, so a hard one (hair, a sky edge) is made once.',
  when: 'Save after a selection you will need again; load it, alone or combined with the current one, before the next edit.',
  opField: 'op',
  ops: [
    {
      name: 'save',
      consistency: 'exact',
      summary: 'Keep the current selection as name, replacing any saved selection of that name.',
      fields: ['name'],
      requires: ['name'],
      example: { op: 'save', name: 'Sky' },
    },
    {
      name: 'load',
      consistency: 'exact',
      summary: 'Make name the selection; combine meets it with the current one.',
      fields: ['name', 'combine'],
      requires: ['name'],
      example: { op: 'load', name: 'Sky', combine: 'add' },
    },
    {
      name: 'duplicate',
      consistency: 'exact',
      summary:
        'Copy the saved selection name under new_name (default "<name> copy"), leaving the current selection alone.',
      fields: ['name', 'new_name'],
      requires: ['name'],
      example: { op: 'duplicate', name: 'Sky', new_name: 'Sky backup' },
    },
    {
      name: 'delete',
      consistency: 'exact',
      summary: 'Forget the saved selection name.',
      fields: ['name'],
      requires: ['name'],
      example: { op: 'delete', name: 'Sky' },
    },
    {
      name: 'import',
      consistency: 'exact',
      summary:
        'Keep a grayscale mask image as name (PhotoCraft): white selected, black not, gray partly. It is scaled to the document, or to layer’s box. The current selection is left alone.',
      fields: ['file_path', 'name', 'layer'],
      requires: ['file_path', 'name'],
      example: { op: 'import', file_path: '⟦desktop|C:/Masks/⟧subject.png', name: 'Subject' },
    },
    {
      name: 'list',
      consistency: 'n/a',
      summary: 'The saved selections in the document. Read-only.',
      fields: [],
      example: { op: 'list' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      name: { type: 'string', minLength: 1, description: 'The saved selection’s name.' },
      new_name: {
        type: 'string',
        minLength: 1,
        description: 'duplicate: the copy’s name. Default the original’s name followed by " copy".',
      },
      combine: COMBINE,
      file_path: {
        type: 'string',
        minLength: 1,
        description:
          'import: an absolute path to a PNG mask on this computer, 8 or 16 bits per channel, white selected and black not.',
      },
      layer: {
        ...LAYER,
        description:
          'import: a layer by its name; the mask covers that layer’s box instead of the whole document.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_selection_channel'],
});

export { PX_OPS };

export const SELECTION_FAMILY_VERBS: VerbSpec[] = [modifySelection, savedSelection];

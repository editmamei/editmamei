/**
 * Calls that go wrong in the ways an AI gets them wrong: a field under another name, a value in
 * another form, a setting of another op, a part left out. Every value is invented. Each says what
 * the call means, so the engine's answer can be held to it.
 */
import type { Args } from './probe.ts';

export interface SeenCall {
  why: string;
  verb: string;
  args: Args;
  /** The call it means; the fields the engine finds a value for; or what only a person can say. */
  means:
    | { call: Args; notDone?: readonly string[] }
    | { finds: readonly string[] }
    /** The engine never decides this part itself (correct/guard.ts): it answers with the call. */
    | { offers: Args }
    | { asks: string };
}

const BOX = { x: 40, y: 30, width: 300, height: 200 };

export const SEEN: readonly SeenCall[] = [
  // Another name for a field.
  {
    why: 'path for file_path',
    verb: 'open_photo',
    args: { path: 'C:/Photos/harbor.jpg' },
    means: { offers: { file_path: 'C:/Photos/harbor.jpg' } },
  },
  {
    why: 'source for file_path',
    verb: 'place_image',
    args: { source: 'C:/Photos/logo.png', at: [40, 40] },
    means: { offers: { op: 'file', file_path: 'C:/Photos/logo.png', at: [40, 40] } },
  },
  {
    why: 'layer_name for layer',
    verb: 'layer',
    args: { op: 'set', layer_name: 'Logo', opacity: 50 },
    means: { call: { op: 'set', layer: 'Logo', opacity: 50 } },
  },
  {
    why: 'type for op',
    verb: 'layer_mask',
    args: { type: 'invert', layer: 'Curves 1' },
    means: { call: { op: 'invert', layer: 'Curves 1' } },
  },
  {
    why: 'op for type',
    verb: 'add_effect',
    args: { op: 'add_noise', amount: 3 },
    means: { call: { type: 'add_noise', amount: 3 } },
  },
  {
    why: 'strength for amount',
    verb: 'add_effect',
    args: { type: 'vignette', strength: 30 },
    means: { call: { type: 'vignette', amount: 30 } },
  },
  {
    why: 'angle for angle_degrees',
    verb: 'transform_layer',
    args: { op: 'rotate', layer: 'Logo', angle: 15 },
    means: { call: { op: 'rotate', layer: 'Logo', angle_degrees: 15 } },
  },
  {
    why: 'font_size for size_px',
    verb: 'text',
    args: { op: 'create', text: 'Open late', at: [60, 80], font_size: 48 },
    means: { call: { op: 'create', text: 'Open late', at: [60, 80], size_px: 48 } },
  },
  {
    why: 'position for at',
    verb: 'text',
    args: { op: 'create', text: 'Open late', position: [60, 80] },
    means: { call: { op: 'create', text: 'Open late', at: [60, 80] } },
  },
  {
    why: 'content for text',
    verb: 'text',
    args: { op: 'create', content: 'Open late', at: [60, 80] },
    means: { call: { op: 'create', text: 'Open late', at: [60, 80] } },
  },
  {
    why: 'aspect_ratio for aspect',
    verb: 'crop',
    args: { aspect_ratio: '4:5' },
    means: { call: { aspect: '4:5' } },
  },
  {
    why: 'long_edge for long_edge_px',
    verb: 'resize',
    args: { long_edge: 2048 },
    means: { call: { long_edge_px: 2048 } },
  },
  {
    why: 'box for region',
    verb: 'select',
    args: { mode: 'rectangle', box: BOX },
    means: { call: { mode: 'rectangle', region: BOX } },
  },

  // A value in another form.
  {
    why: 'four numbers for a box',
    verb: 'select',
    args: { mode: 'rectangle', region: [40, 30, 300, 200] },
    means: { call: { mode: 'rectangle', region: BOX } },
  },
  {
    why: 'w and h in a box',
    verb: 'crop',
    args: { region: { x: 40, y: 30, w: 300, h: 200 } },
    means: { call: { region: BOX } },
  },
  {
    why: 'an object for a point',
    verb: 'transform_layer',
    args: { op: 'move', layer: 'Logo', to: { x: 200, y: 100 } },
    means: { call: { op: 'move', layer: 'Logo', to: [200, 100] } },
  },
  {
    why: 'objects for curve points',
    verb: 'add_adjustment',
    args: {
      type: 'curves',
      points: [
        { input: 0, output: 0 },
        { input: 128, output: 150 },
        { input: 255, output: 255 },
      ],
    },
    means: {
      call: {
        type: 'curves',
        points: [
          [0, 0],
          [128, 150],
          [255, 255],
        ],
      },
    },
  },
  {
    why: 'a color by name',
    verb: 'fill',
    args: { op: 'color_layer', color: 'white' },
    means: { call: { op: 'color_layer', color: '#ffffff' } },
  },
  {
    why: 'a color without its #',
    verb: 'fill',
    args: { op: 'color_layer', color: '1d2a44' },
    means: { call: { op: 'color_layer', color: '#1d2a44' } },
  },
  {
    why: 'a short color',
    verb: 'text',
    args: { op: 'create', text: 'Open late', at: [60, 80], color: '#fff' },
    means: { call: { op: 'create', text: 'Open late', at: [60, 80], color: '#ffffff' } },
  },
  {
    why: 'a blend mode with a space',
    verb: 'layer',
    args: { op: 'set', layer: 'Logo', blend_mode: 'soft light' },
    means: { call: { op: 'set', layer: 'Logo', blend_mode: 'soft_light' } },
  },
  {
    why: 'an amount with its unit',
    verb: 'add_effect',
    args: { type: 'gaussian_blur', radius_px: '4px' },
    means: { call: { type: 'gaussian_blur', radius_px: 4 } },
  },
  {
    why: 'a percentage with its sign',
    verb: 'layer',
    args: { op: 'set', layer: 'Logo', opacity: '60%' },
    means: { call: { op: 'set', layer: 'Logo', opacity: 60 } },
  },
  {
    why: 'one name for a list',
    verb: 'layer',
    args: { op: 'group', name: 'Set', layers: 'Logo' },
    means: { call: { op: 'group', name: 'Set', layers: ['Logo'] } },
  },

  // The settings one level too deep.
  {
    why: 'fields inside editor_options',
    verb: 'add_effect',
    args: { type: 'gaussian_blur', editor_options: { radius_px: 4 } },
    means: { call: { type: 'gaussian_blur', radius_px: 4 } },
  },
  {
    why: 'fields inside params',
    verb: 'add_adjustment',
    args: { type: 'vibrance', params: { vibrance: 25 } },
    means: { call: { type: 'vibrance', vibrance: 25 } },
  },

  // The action, missing or another one's.
  {
    why: 'object with only a label',
    verb: 'select',
    args: { mode: 'object', label: 'dog' },
    means: { call: { mode: 'named_object', label: 'dog' } },
  },
  {
    why: 'a mode that is another word',
    verb: 'select',
    args: { mode: 'deselect' },
    means: { call: { mode: 'none' } },
  },
  {
    why: 'no type, from a field only one takes',
    verb: 'add_adjustment',
    args: { vibrance: 25 },
    means: { call: { type: 'vibrance', vibrance: 25 } },
  },
  {
    why: 'no op, and nothing to tell',
    verb: 'layer',
    args: { layer: 'Logo' },
    means: { asks: 'which op' },
  },
  {
    why: 'blur for gaussian_blur',
    verb: 'add_effect',
    args: { type: 'blur', radius_px: 4 },
    means: { call: { type: 'gaussian_blur', radius_px: 4 } },
  },

  // Part of the call left out.
  {
    why: 'a sharpen with no amounts',
    verb: 'add_effect',
    args: { type: 'sharpen' },
    means: { finds: ['amount', 'radius_px'] },
  },
  {
    why: 'a feather with no size',
    verb: 'modify_selection',
    args: { op: 'feather' },
    means: { finds: ['px'] },
  },
  {
    why: 'a restore with no checkpoint',
    verb: 'history',
    args: { op: 'restore' },
    means: { finds: ['checkpoint_id'] },
  },
  {
    why: 'an export with no name',
    verb: 'export_photo',
    args: { quality: 85 },
    means: { asks: 'file_path' },
  },
  {
    why: 'a flip with no direction',
    verb: 'transform_layer',
    args: { op: 'flip', layer: 'Logo' },
    means: { call: { op: 'flip', layer: 'Logo', direction: 'horizontal' } },
  },
  {
    why: 'warmer or cooler not said',
    verb: 'add_adjustment',
    args: { type: 'color_temperature' },
    means: { asks: 'to_kelvin' },
  },
  {
    why: 'text without its words',
    verb: 'text',
    args: { op: 'create', at: [60, 80] },
    means: { asks: 'text' },
  },
  {
    why: 'a delete with no checkpoint',
    verb: 'history',
    args: { op: 'delete' },
    means: { asks: 'checkpoint_id' },
  },

  // Two ways at once, or a setting that needs another.
  {
    why: 'a crop by area and by shape',
    verb: 'crop',
    args: { region: BOX, aspect: '3:2' },
    means: { call: { region: BOX } },
  },
  {
    why: 'a resize by long edge and by width',
    verb: 'resize',
    args: { long_edge_px: 2048, width: 2048 },
    means: { call: { long_edge_px: 2048 } },
  },
  {
    why: 'min_size_px without fit',
    verb: 'text',
    args: {
      op: 'create',
      text: 'Open late',
      at: [60, 80],
      size_px: 40,
      box: { width: 300, height: 90 },
      min_size_px: 12,
    },
    means: {
      call: {
        op: 'create',
        text: 'Open late',
        at: [60, 80],
        size_px: 40,
        box: { width: 300, height: 90 },
        min_size_px: 12,
        fit: true,
      },
    },
  },
  {
    why: 'levels the wrong way round',
    verb: 'add_adjustment',
    args: { type: 'levels', in_low: 240, in_high: 12 },
    means: { call: { type: 'levels', in_low: 12, in_high: 240 } },
  },
  {
    why: 'an amount past its range',
    verb: 'add_adjustment',
    args: { type: 'vibrance', vibrance: 140 },
    means: { call: { type: 'vibrance', vibrance: 100 } },
  },
  {
    why: 'a setting of another adjustment',
    verb: 'add_adjustment',
    args: { type: 'brightness_contrast', brightness: 10, vibrance: 20 },
    means: { call: { type: 'brightness_contrast', brightness: 10 }, notDone: ['vibrance'] },
  },
  {
    why: 'strength for the radius of a blur',
    verb: 'add_effect',
    args: { type: 'gaussian_blur', strength: 6 },
    means: { call: { type: 'gaussian_blur', radius_px: 6 } },
  },
  {
    why: 'a mask fade the wrong way round',
    verb: 'layer_mask',
    args: { op: 'gradient', layer: 'Photo', fade_start: 0.8, fade_end: 0.2 },
    means: { call: { op: 'gradient', layer: 'Photo', fade_start: 0.2, fade_end: 0.8 } },
  },
];

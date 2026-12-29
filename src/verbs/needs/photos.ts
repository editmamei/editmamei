/** What the verbs on a whole photo need: open, look, crop, size, mode, export, history. */
import { RAW_EXTENSIONS } from '../../raw/libraw.js';
import type { VerbNeeds } from '../needs.js';
import { ask, DROP, fill, LEAVE_OUT, LIMIT, step, use } from './fixes.js';

const EXT = '.ext';

export const PHOTOS: Record<string, VerbNeeds> = {
  open_photo: {
    rules: [
      { kind: 'needs', field: 'file_path', fix: ask('which photo') },
      { kind: 'photo', state: 'readable_file', field: 'file_path', fix: ask('which photo') },
      { kind: 'lacks', editors: ['photoshop'], values: { bit_depth: [32] }, fix: use(16) },
      {
        kind: 'takes',
        editors: ['gimp', 'photocraft'],
        field: 'bit_depth',
        values: [8, 16],
        when: { field: EXT, is: RAW_EXTENSIONS },
        fix: use(16),
      },
      {
        kind: 'lacks',
        editors: ['gimp', 'photocraft'],
        fields: ['suppress_dialogs', 'raw_setup'],
        fix: DROP,
      },
    ],
  },
  close_photo: {
    rules: [
      {
        kind: 'lacks',
        editors: ['gimp'],
        fields: ['overwrite'],
        values: { save: [true] },
        fix: ask('export it first, or close without saving'),
      },
      {
        kind: 'lacks',
        editors: ['photocraft'],
        values: { save: [true], overwrite: [true] },
        fix: ask('export it first, or close without saving'),
      },
    ],
  },
  inspect: {
    rules: [
      {
        kind: 'photo',
        ops: ['layer'],
        state: 'layer_exists',
        field: 'layer',
        fix: fill('only_one', 'which layer'),
      },
      {
        kind: 'lacks',
        editors: ['photocraft'],
        ops: ['metadata'],
        fields: ['sections'],
        fix: DROP,
      },
    ],
    alone: ['filter'],
  },
  preview: {
    rules: [
      { kind: 'photo', state: 'area_in_photo', field: 'region', fix: LIMIT },
      { kind: 'lacks', editors: ['gimp'], fields: ['quality', 'annotations'], fix: DROP },
      { kind: 'lacks', editors: ['photocraft'], fields: ['annotations'], fix: DROP },
    ],
    alone: ['max_px'],
  },
  export_photo: {
    rules: [
      { kind: 'needs', field: 'file_path', fix: fill('file_name') },
      {
        kind: 'only_with',
        fields: ['png_compression'],
        beside: { field: EXT, is: ['png'] },
        fix: DROP,
      },
      {
        kind: 'only_with',
        fields: ['tiff_compression'],
        beside: { field: EXT, is: ['tif', 'tiff'] },
        fix: DROP,
      },
      { kind: 'only_with', fields: ['lossless'], beside: { field: EXT, is: ['webp'] }, fix: DROP },
      {
        kind: 'only_with',
        fields: ['bit_depth'],
        beside: { field: EXT, is: ['png', 'tif', 'tiff', 'psd'] },
        fix: DROP,
      },
      {
        kind: 'only_with',
        editors: ['photoshop'],
        fields: ['transparent'],
        beside: { field: EXT, is: ['png'] },
        fix: DROP,
      },
      {
        kind: 'not_with',
        editors: ['photocraft'],
        field: { field: 'transparent', is: [true] },
        beside: { field: EXT, is: ['jpg', 'jpeg', 'tif', 'tiff', 'psd', 'pdf'] },
        fix: DROP,
      },
      {
        kind: 'only_with',
        editors: ['photoshop'],
        fields: ['maximize_compatibility', 'keep_scene_channels'],
        beside: { field: EXT, is: ['psd'] },
        fix: DROP,
      },
      ...(['quality', 'long_edge_px', 'color_profile', 'ppi'] as const).map((field) => ({
        kind: 'not_with' as const,
        editors: ['photoshop' as const],
        field: { field },
        beside: { field: EXT, is: ['psd'] },
        fix: DROP,
      })),
      {
        kind: 'not_with',
        editors: ['photoshop'],
        field: { field: 'quality' },
        beside: { field: EXT, is: ['png'] },
        fix: DROP,
      },
      ...(['quality', 'color_profile', 'transparent', 'ppi'] as const).map((field) => ({
        kind: 'not_with' as const,
        editors: ['gimp' as const],
        field: { field },
        beside: { field: EXT, is: ['xcf'] },
        fix: DROP,
      })),
      {
        kind: 'takes',
        editors: ['photoshop'],
        field: EXT,
        values: ['jpg', 'jpeg', 'png', 'pdf', 'psd'],
        fix: step('the nearest type this editor writes'),
      },
      { kind: 'lacks', editors: ['photoshop'], fields: ['bit_depth'], fix: LEAVE_OUT },
      {
        kind: 'lacks',
        editors: ['gimp'],
        fields: ['long_edge_px'],
        fix: step('export a resized copy'),
      },
      {
        kind: 'lacks',
        editors: ['gimp', 'photocraft'],
        fields: ['maximize_compatibility', 'keep_scene_channels'],
        fix: DROP,
      },
      { kind: 'lacks', editors: ['photocraft'], fields: ['png_compression'], fix: DROP },
      {
        kind: 'lacks',
        editors: ['photocraft'],
        values: { tiff_compression: ['packbits', 'jpeg'] },
        fix: use('lzw'),
      },
      {
        kind: 'photo',
        state: 'readable_file',
        field: 'overwrite',
        fix: ask('replace the file that is there, or another name'),
      },
    ],
  },
  history: {
    rules: [
      { kind: 'needs', ops: ['restore'], field: 'checkpoint_id', fix: fill('newest') },
      {
        kind: 'needs',
        ops: ['delete'],
        field: 'checkpoint_id',
        fix: ask('which checkpoint to delete'),
      },
      {
        kind: 'photo',
        ops: ['restore', 'delete'],
        state: 'checkpoint_exists',
        field: 'checkpoint_id',
        fix: ask('which checkpoint'),
      },
      { kind: 'photo', ops: ['undo', 'redo'], state: 'earlier_call', field: 'steps', fix: LIMIT },
    ],
  },
  new_canvas: {
    rules: [
      { kind: 'needs', field: 'width', fix: fill('completes') },
      { kind: 'needs', field: 'height', fix: fill('completes') },
      {
        kind: 'not_with',
        editors: ['photoshop'],
        field: { field: 'bit_depth', is: [32] },
        beside: { field: 'color_mode', is: ['cmyk', 'lab'] },
        fix: use(16),
      },
      {
        kind: 'lacks',
        editors: ['gimp'],
        values: { color_mode: ['cmyk', 'lab'] },
        fix: use('rgb'),
      },
      { kind: 'lacks', editors: ['gimp'], fields: ['name'], fix: DROP },
      {
        kind: 'photo',
        editors: ['gimp'],
        state: 'whole_setting',
        field: 'fill',
        fix: step('start white, then fill it with the color'),
      },
    ],
    alone: ['ppi'],
  },
  crop: {
    rules: [
      {
        kind: 'some_of',
        fields: ['region', 'aspect', 'platform'],
        fix: ask('what to keep, or the shape'),
      },
      { kind: 'one_way', ways: [['region'], ['platform'], ['aspect']], fix: DROP },
      { kind: 'not_with', field: { field: 'keep' }, beside: { field: 'region' }, fix: DROP },
      { kind: 'form', field: 'aspect', form: 'aspect', fix: ask('a shape like 4:5') },
      { kind: 'photo', state: 'area_in_photo', field: 'region', fix: LIMIT },
      {
        kind: 'photo',
        state: 'fits_photo',
        field: 'keep',
        fix: step('the best frame around the middle of what to keep'),
      },
    ],
  },
  resize: {
    rules: [
      { kind: 'some_of', fields: ['long_edge_px', 'width', 'height'], fix: ask('how large') },
      { kind: 'one_way', ways: [['long_edge_px'], ['width', 'height']], fix: DROP },
      { kind: 'lacks', editors: ['gimp'], fields: ['resample'], fix: DROP },
    ],
  },
  canvas_size: {
    rules: [
      { kind: 'needs', field: 'width', fix: fill('unchanged', 'the new size') },
      { kind: 'needs', field: 'height', fix: fill('unchanged', 'the new size') },
      { kind: 'one_way', ways: [['offset'], ['anchor']], fix: DROP },
      {
        kind: 'lacks',
        editors: ['photoshop'],
        fields: ['offset'],
        fix: step('the nearest anchor, then move the layers'),
      },
    ],
    alone: ['fill'],
  },
  transform_image: {
    rules: [
      { kind: 'needs', ops: ['rotate'], field: 'angle_degrees', fix: ask('how far to turn') },
      { kind: 'needs', ops: ['flip'], field: 'direction', fix: use('horizontal') },
      {
        kind: 'lacks',
        editors: ['photoshop', 'photocraft'],
        ops: ['rotate'],
        values: { expand: [false] },
        fix: step('turn it, then crop to the first size'),
      },
    ],
  },
  convert_mode: {
    rules: [
      {
        kind: 'some_of',
        fields: ['color_mode', 'bit_depth'],
        fix: ask('the color mode or the bits'),
      },
      {
        kind: 'only_with',
        fields: ['screen_lpi', 'screen_angle_degrees', 'dot_shape'],
        beside: { field: 'color_mode', is: ['bitmap'] },
        fix: DROP,
      },
      {
        kind: 'not_with',
        editors: ['photoshop', 'gimp'],
        field: { field: 'bit_depth', is: [16] },
        beside: { field: 'color_mode', is: ['bitmap'] },
        fix: DROP,
      },
      {
        kind: 'not_with',
        editors: ['photocraft'],
        field: { field: 'bit_depth' },
        beside: { field: 'color_mode', is: ['bitmap'] },
        fix: DROP,
      },
      {
        kind: 'lacks',
        editors: ['gimp'],
        values: { color_mode: ['cmyk', 'lab', 'bitmap'] },
        fix: LEAVE_OUT,
      },
      { kind: 'lacks', editors: ['gimp'], fields: ['bit_depth'], fix: LEAVE_OUT },
    ],
  },
  get_histogram: {
    rules: [
      { kind: 'photo', state: 'selection', field: 'selected_only', fix: { do: 'drop' } },
      { kind: 'photo', state: 'area_in_photo', field: 'region', fix: LIMIT },
    ],
    alone: ['channels', 'bins'],
  },
  compare: {
    rules: [
      { kind: 'needs', ops: ['regions'], field: 'a', fix: ask('the first area') },
      { kind: 'needs', ops: ['regions'], field: 'b', fix: ask('the second area') },
      { kind: 'needs', ops: ['layer_to_region'], field: 'layer', fix: ask('which layer') },
      { kind: 'needs', ops: ['layer_to_region'], field: 'region', fix: ask('which area') },
      { kind: 'photo', state: 'area_in_photo', field: 'region', fix: LIMIT },
      { kind: 'photo', state: 'layer_exists', field: 'layer', fix: ask('which layer') },
    ],
    alone: ['channels', 'max_px', 'include_previews', 'tolerance_px'],
  },
};

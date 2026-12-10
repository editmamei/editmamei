/**
 * The conformance cases: verb calls an editor runs on a test chart, next to what the reference
 * says the result should be. Each case is one ordinary sequence of verb calls (no document field:
 * the runner adds the one it opened), so it doubles as a worked example of the verb surface.
 */
import type { RgbaImage } from './image.js';
import {
  adjust,
  crop,
  ellipseMask,
  flip,
  rectMask,
  resizeLongEdge,
  rotate,
  type AdjustmentArgs,
} from './ops.js';
import { geometryChart, toneChart } from './charts.js';

export interface VerbCall {
  verb: string;
  args: Record<string, unknown>;
}

export interface ConformanceCase {
  name: string;
  chart: 'tone' | 'geometry';
  steps: VerbCall[];
  reference(img: RgbaImage): RgbaImage;
  /** How close the editors are expected to be: same math (exact) or the same intent (calibrated). */
  expect: 'exact' | 'calibrated';
}

export const CHARTS: Record<ConformanceCase['chart'], () => RgbaImage> = {
  tone: toneChart,
  geometry: geometryChart,
};

function adjustment(
  name: string,
  args: AdjustmentArgs,
  expect: ConformanceCase['expect'] = 'calibrated'
): ConformanceCase {
  return {
    name,
    chart: 'tone',
    steps: [{ verb: 'add_adjustment', args }],
    reference: (img) => adjust(img, args),
    expect,
  };
}

/**
 * The cases that also run on photos (`--photos`): the looks a person judges on real pictures.
 * Charts show the math; photos show whether two editors' results read the same.
 */
export const PHOTO_CASES: readonly string[] = [
  'curves_s',
  'levels',
  'exposure_up',
  'brightness_contrast',
  'hue_saturation',
  'saturation_half',
  'vibrance',
  'color_balance',
  'color_temperature',
  'black_and_white',
  'photo_filter',
  'clarity',
];

export const CASES: ConformanceCase[] = [
  adjustment(
    'curves_s',
    {
      type: 'curves',
      points: [
        [0, 0],
        [64, 48],
        [192, 208],
        [255, 255],
      ],
    },
    'exact'
  ),
  adjustment(
    'curves_red',
    {
      type: 'curves',
      channel: 'red',
      points: [
        [0, 0],
        [128, 160],
        [255, 255],
      ],
    },
    'exact'
  ),
  adjustment('levels', { type: 'levels', in_low: 20, in_high: 235, gamma: 1.2 }, 'exact'),
  adjustment('invert', { type: 'invert' }, 'exact'),
  adjustment('exposure_up', { type: 'exposure', exposure: 1 }),
  adjustment('exposure_down', { type: 'exposure', exposure: -0.7 }),
  adjustment('brightness_contrast', { type: 'brightness_contrast', brightness: 30, contrast: 20 }),
  adjustment('hue_saturation', { type: 'hue_saturation', hue: 30, saturation: 25, lightness: 0 }),
  adjustment('saturation_half', { type: 'saturation', scale: 0.5 }),
  adjustment('vibrance', { type: 'vibrance', vibrance: 50 }),
  adjustment('color_balance', {
    type: 'color_balance',
    range: 'midtones',
    cyan_red: 30,
    magenta_green: 0,
    yellow_blue: -20,
  }),
  adjustment('color_temperature', {
    type: 'color_temperature',
    from_kelvin: 5500,
    to_kelvin: 7500,
  }),
  adjustment('black_and_white', { type: 'black_and_white' }),
  adjustment('photo_filter', { type: 'photo_filter', color: '#ec8a00', density: 40 }),
  adjustment('clarity', { type: 'clarity', clarity: 40 }),
  {
    name: 'masked_exposure',
    chart: 'tone',
    steps: [
      {
        verb: 'select',
        args: { mode: 'rectangle', region: { x: 100, y: 60, width: 200, height: 200 } },
      },
      { verb: 'add_adjustment', args: { type: 'exposure', exposure: 1 } },
    ],
    reference: (img) =>
      adjust(img, { type: 'exposure', exposure: 1 }, rectMask(img, 100, 60, 200, 200)),
    expect: 'calibrated',
  },
  {
    name: 'masked_invert_ellipse',
    chart: 'tone',
    steps: [
      {
        verb: 'select',
        args: { mode: 'ellipse', region: { x: 150, y: 50, width: 220, height: 160 } },
      },
      { verb: 'add_adjustment', args: { type: 'invert' } },
    ],
    reference: (img) => adjust(img, { type: 'invert' }, ellipseMask(img, 150, 50, 220, 160)),
    // Editors anti-alias ellipse edges; the inside and outside must match exactly.
    expect: 'calibrated',
  },
  {
    name: 'masked_expand',
    chart: 'tone',
    steps: [
      {
        verb: 'select',
        args: { mode: 'rectangle', region: { x: 100, y: 100, width: 120, height: 80 } },
      },
      { verb: 'modify_selection', args: { op: 'expand', px: 10 } },
      { verb: 'add_adjustment', args: { type: 'invert' } },
    ],
    reference: (img) => adjust(img, { type: 'invert' }, rectMask(img, 90, 90, 140, 100)),
    // Editors round the expanded corners; the edges must sit 10 px out.
    expect: 'calibrated',
  },
  {
    name: 'fill_solid',
    chart: 'tone',
    steps: [{ verb: 'fill', args: { op: 'color_layer', color: '#3366cc' } }],
    reference: (img) => {
      const out = adjust(img, { type: 'invert' });
      for (let i = 0; i < out.data.length; i += 4) out.data.set([0x33, 0x66, 0xcc, 255], i);
      return out;
    },
    expect: 'exact',
  },
  {
    name: 'crop',
    chart: 'geometry',
    steps: [{ verb: 'crop', args: { region: { x: 20, y: 10, width: 200, height: 150 } } }],
    reference: (img) => crop(img, 20, 10, 200, 150),
    expect: 'exact',
  },
  {
    name: 'resize_long_edge',
    chart: 'geometry',
    steps: [{ verb: 'resize', args: { long_edge_px: 150 } }],
    reference: (img) => resizeLongEdge(img, 150),
    expect: 'calibrated',
  },
  {
    name: 'rotate_90',
    chart: 'geometry',
    steps: [{ verb: 'transform_image', args: { op: 'rotate', angle_degrees: 90 } }],
    reference: (img) => rotate(img, 90),
    expect: 'exact',
  },
  {
    name: 'flip_horizontal',
    chart: 'geometry',
    steps: [{ verb: 'transform_image', args: { op: 'flip', direction: 'horizontal' } }],
    reference: (img) => flip(img, 'horizontal'),
    expect: 'exact',
  },
];

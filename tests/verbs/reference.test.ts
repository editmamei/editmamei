/**
 * The reference renderer: each op's defining properties (identity at zero, direction, masks
 * confine), the PNG codec round trip, and CIEDE2000 against Sharma's published test pairs.
 */
import { describe, expect, it } from 'vitest';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { listsOpFields } from '@editmamei/verbs/define.ts';
import {
  blank,
  clone,
  decodeImage,
  decodePng,
  encodePng,
  type RgbaImage,
} from '@editmamei/verbs/reference/image.ts';
import {
  adjust,
  crop,
  curveLut,
  ellipseMask,
  flip,
  rectMask,
  resize,
  resizeLongEdge,
  rotate,
} from '@editmamei/verbs/reference/ops.ts';
import { compare, deltaE00 } from '@editmamei/verbs/reference/metrics.ts';
import { geometryChart, toneChart } from '@editmamei/verbs/reference/charts.ts';
import { CASES, CHARTS } from '@editmamei/verbs/reference/cases.ts';
import { ALL_VERB_NAMES, CORE_VERBS } from '@editmamei/verbs/catalog.ts';

const chart = toneChart();
const px = (img: RgbaImage, x: number, y: number) =>
  Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
const same = (a: RgbaImage, b: RgbaImage, tol = 0) => {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let worst = 0;
  for (let i = 0; i < a.data.length; i++) worst = Math.max(worst, Math.abs(a.data[i] - b.data[i]));
  expect(worst).toBeLessThanOrEqual(tol);
};

describe('reference image codec', () => {
  it('round-trips a PNG exactly', () => {
    same(decodePng(encodePng(chart)), chart);
    same(decodeImage(encodePng(chart)), chart);
  });
});

describe('reference adjustments', () => {
  it('leaves the image alone at their neutral settings', () => {
    const neutral = [
      {
        type: 'curves',
        points: [
          [0, 0],
          [255, 255],
        ],
      },
      { type: 'levels' },
      { type: 'exposure', exposure: 0 },
      { type: 'brightness_contrast', brightness: 0, contrast: 0 },
      { type: 'hue_saturation', hue: 0, saturation: 0, lightness: 0 },
      { type: 'saturation', scale: 1 },
      { type: 'vibrance', vibrance: 0 },
      { type: 'color_balance', cyan_red: 0, magenta_green: 0, yellow_blue: 0 },
      { type: 'color_temperature', from_kelvin: 5000, to_kelvin: 5000 },
      { type: 'photo_filter', density: 0 },
      { type: 'clarity', clarity: 0 },
    ];
    for (const args of neutral) same(adjust(chart, args), chart, 1);
  });

  it('interpolates curves monotonically through every point', () => {
    const pts = [
      [0, 0],
      [64, 90],
      [128, 140],
      [192, 200],
      [255, 255],
    ];
    const lut = curveLut(pts);
    for (const [x, y] of pts) expect(lut[x]).toBeCloseTo(y, 6);
    for (let i = 1; i < 256; i++) expect(lut[i]).toBeGreaterThanOrEqual(lut[i - 1]);
    expect(() =>
      curveLut([
        [10, 0],
        [10, 5],
      ])
    ).toThrow();
  });

  it('applies curves and levels per channel', () => {
    const red = adjust(chart, {
      type: 'curves',
      channel: 'red',
      points: [
        [0, 0],
        [128, 200],
        [255, 255],
      ],
    });
    const [r, g, b] = px(red, 256, 10);
    expect(r).toBeGreaterThan(190);
    expect([g, b]).toEqual([128, 128]);
    const lv = adjust(chart, { type: 'levels', in_low: 64, in_high: 192 });
    expect(px(lv, 64, 10)).toEqual([0, 0, 0]);
    expect(px(lv, 256, 10)[0]).toBeCloseTo(128, -1);
    expect(px(lv, 400, 10)).toEqual([255, 255, 255]);
  });

  it('doubles linear light per stop of exposure', () => {
    const one = adjust(chart, { type: 'exposure', exposure: 1 });
    // sRGB 118 is about 18% linear; one stop up is 36%, which is sRGB ~163.
    expect(px(one, 236, 10)[0]).toBeGreaterThanOrEqual(161);
    expect(px(one, 236, 10)[0]).toBeLessThanOrEqual(165);
  });

  it('moves color the way each control says', () => {
    const p = (img: RgbaImage) => px(img, 20, 60); // a saturated red patch
    const gray = adjust(chart, { type: 'saturation', scale: 0 });
    const [r, g, b] = p(gray);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(1);
    const bw = px(adjust(chart, { type: 'black_and_white' }), 20, 60);
    expect(bw[0]).toBe(bw[1]);
    // Photoshop's model: pure red at its weight, yellow at the yellows weight, white stays white.
    const solid = (c: number[]) => {
      const img = blank(1, 1);
      img.data.set([...c, 255]);
      return img;
    };
    const one = (c: number[], weights?: Record<string, number>) =>
      px(adjust(solid(c), { type: 'black_and_white', ...(weights ? { weights } : {}) }), 0, 0)[0];
    expect(one([255, 0, 0])).toBe(102);
    expect(one([255, 255, 0])).toBe(153);
    expect(one([255, 255, 255])).toBe(255);
    expect(one([255, 0, 0], { reds: 100 })).toBe(255);
    expect(one([0, 0, 255], { blues: -50 })).toBe(0);
    const warm = px(
      adjust(chart, { type: 'color_temperature', from_kelvin: 5000, to_kelvin: 8000 }),
      256,
      10
    );
    expect(warm[0]).toBeGreaterThan(warm[2]);
    const cyan = px(adjust(chart, { type: 'hue_saturation', hue: 180 }), 20, 60);
    expect(cyan[0]).toBeLessThan(cyan[1]);
    const inv = adjust(adjust(chart, { type: 'invert' }), { type: 'invert' });
    same(inv, chart);
    // Vibrance lifts a muted patch more than a saturated one.
    const lift = (x: number, y: number) => {
      const before = px(chart, x, y);
      const after = px(adjust(chart, { type: 'vibrance', vibrance: 80 }), x, y);
      const spread = (c: number[]) => Math.max(...c) - Math.min(...c);
      return spread(after) / Math.max(1, spread(before));
    };
    expect(lift(20, 180)).toBeGreaterThan(lift(20, 60));
  });

  it('confines an adjustment to the mask', () => {
    const m = rectMask(chart, 0, 0, 100, 48);
    const out = adjust(chart, { type: 'invert' }, m);
    expect(px(out, 50, 10)).toEqual([230, 230, 230]);
    expect(px(out, 300, 10)).toEqual(px(chart, 300, 10));
    const e = ellipseMask(chart, 0, 0, 100, 100);
    expect(e[50 * chart.width + 50]).toBe(1);
    expect(e[0]).toBe(0);
  });

  it('refuses a type it does not define', () => {
    expect(() => adjust(chart, { type: 'posterize' })).toThrow(/no adjustment/);
  });
});

describe('reference geometry', () => {
  const g = geometryChart();
  it('rotates, flips and crops without losing pixels', () => {
    same(rotate(rotate(rotate(rotate(g, 90), 90), 90), 90), g);
    same(rotate(rotate(g, 90), 270), g);
    same(rotate(g, 180), flip(flip(g, 'horizontal'), 'vertical'));
    expect([rotate(g, 90).width, rotate(g, 90).height]).toEqual([200, 300]);
    // Clockwise: the top-left mark lands top-right.
    expect(px(rotate(g, 90), 199 - 20, 15)).toEqual([255, 255, 255]);
    const c = crop(g, 10, 10, 20, 50);
    expect([c.width, c.height]).toEqual([20, 50]);
    expect(px(c, 0, 0)).toEqual([255, 255, 255]);
    expect(() => crop(g, 290, 0, 20, 20)).toThrow();
  });

  it('resizes to the size asked, keeping flat color flat', () => {
    const flat = clone(g);
    flat.data.fill(100);
    for (let i = 3; i < flat.data.length; i += 4) flat.data[i] = 255;
    const half = resize(flat, 150, 100);
    expect([half.width, half.height]).toEqual([150, 100]);
    expect(px(half, 70, 40)).toEqual([100, 100, 100]);
    const edge = resizeLongEdge(g, 120);
    expect([edge.width, edge.height]).toEqual([120, 80]);
  });
});

describe('reference metrics', () => {
  it('matches the published CIEDE2000 test pairs', () => {
    // Sharma, Wu and Dalal (2005), pairs 1, 7 and 17.
    expect(deltaE00([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(deltaE00([50, 0, 0], [50, -1, 2])).toBeCloseTo(2.3669, 4);
    expect(deltaE00([50, 2.5, 0], [56, -27, -3])).toBeCloseTo(31.903, 3);
  });

  it('reports zero for identical images and flags a size change', () => {
    const same0 = compare(chart, chart);
    expect(same0).toMatchObject({ sameSize: true, mean: 0, max: 0, visible: 0 });
    const diff = compare(chart, adjust(chart, { type: 'invert' }));
    expect(diff.mean).toBeGreaterThan(10);
    expect(compare(chart, crop(chart, 0, 0, 10, 10)).sameSize).toBe(false);
  });
});

describe('conformance cases', () => {
  it('call only real verbs with fields they define, and every reference renders', () => {
    const names = new Set(ALL_VERB_NAMES);
    const core = new Map(CORE_VERBS.map((v) => [v.name, v]));
    for (const c of CASES) {
      for (const s of c.steps) {
        expect(names.has(s.verb), `${c.name}: ${s.verb}`).toBe(true);
        expect(s.args).not.toHaveProperty('document');
        const spec = core.get(s.verb);
        if (spec) {
          for (const k of Object.keys(s.args)) {
            expect(spec.input.properties, `${c.name}: ${s.verb}.${k}`).toHaveProperty(k);
          }
          if (listsOpFields(spec)) {
            const op = spec.opField ? String(s.args[spec.opField]) : spec.ops[0].name;
            expect(() => checkVerbArgs(spec, op, s.args), `${c.name}: ${s.verb}`).not.toThrow();
          }
        }
      }
      const out = c.reference(CHARTS[c.chart]());
      expect(out.width).toBeGreaterThan(0);
    }
    expect(new Set(CASES.map((c) => c.name)).size).toBe(CASES.length);
  });
});

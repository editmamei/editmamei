/** How a change is told from none: the small steps a photo is edited in, in light, warmth and color. */
import { encode } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { cellsOf, croppedTo, type Cells } from '@editmamei/verbs/plan/cells.ts';
import type { Check } from '@editmamei/verbs/plan/checklist.ts';
import { judge } from '@editmamei/verbs/plan/critic.ts';

type Rgb = readonly [number, number, number];
/** A photo of two halves. */
const photo = (left: Rgb, right: Rgb = left): Cells => ({
  width: 8,
  height: 4,
  rgb: Uint8Array.from(Array.from({ length: 32 }, (_, i) => (i % 8 < 4 ? left : right)).flat()),
});
const verdict = (check: Check, base: Cells, now: Cells, cropped = false) =>
  judge(
    { goal: check, check },
    { points: [], base, cropped, lost: false, unseen: false, checked: 0 },
    { now, smallerCopies: true }
  );
const GRAY: Rgb = [120, 120, 120];

describe('a change that was asked for', () => {
  it.each<[Check, Check, Rgb]>([
    ['brighter', 'darker', [126, 126, 126]],
    ['warmer', 'cooler', [126, 120, 114]],
    ['more_color', 'less_color', [126, 120, 114]],
  ])('is met when it is plain, and its opposite is not (%s, %s)', (check, other, to) => {
    expect(verdict(check, photo(GRAY), photo(to)).result).toBe('met');
    expect(verdict(other, photo(GRAY), photo(to)).result).toBe('not_met');
    expect(verdict(other, photo(to), photo(GRAY)).result).toBe('met');
  });

  it.each<[Check, Rgb, Rgb]>([
    ['brighter', GRAY, [122, 122, 122]],
    ['warmer', GRAY, [121, 120, 120]],
    ['more_color', [150, 110, 80], [151, 110, 80]],
  ])('is for the eye when it is small, never called missing (%s)', (check, from, to) => {
    expect(verdict(check, photo(from), photo(to))).toMatchObject({
      result: 'look',
      found: expect.stringMatching(/^it is a little .* than before$/) as unknown,
    });
    // After a crop the parts lie a little off, so a small step says nothing.
    if (check !== 'brighter')
      expect(verdict(check, photo(from), photo(to), true).result).toBe('not_met');
  });

  it.each<Check>(['brighter', 'darker', 'warmer', 'cooler', 'more_color', 'less_color'])(
    'is missing when nothing changed (%s)',
    (check) => {
      const same = photo([150, 110, 80], [60, 90, 160]);
      expect(verdict(check, same, same)).toMatchObject({ result: 'not_met' });
    }
  );
});

describe('the color of a photo', () => {
  it('counts for each part, where opposite colors would cancel out', () => {
    const [pale, strong] = [
      photo([140, 115, 95], [95, 115, 140]),
      photo([160, 115, 75], [75, 115, 160]),
    ];
    expect(verdict('more_color', pale, strong).result).toBe('met');
    expect(verdict('less_color', strong, pale).result).toBe('met');
  });

  it('is warmer when a yellow photo turns toward orange', () => {
    const [yellow, orange] = [photo([200, 160, 40]), photo([208, 158, 40])];
    expect(verdict('warmer', yellow, orange).result).toBe('met');
    expect(verdict('cooler', orange, yellow).result).toBe('met');
  });
});

describe('a photo that was only cropped', () => {
  const PART = { x: 0.13, y: 0.1, width: 0.6, height: 0.6 };
  /** Fine stripes of opposite colors, all of them or the cropped part, with `k` times the color. */
  const stripes = (cropped: boolean, k = 1, rows = 17): Cells => {
    const [width, height] = [640, 480];
    const [from, wide] = cropped ? [PART.x, PART.width] : [0, 1];
    const data = Buffer.alloc(width * height * 4, 255);
    for (let i = 0; i < width * height; i++) {
      const on = Math.floor((from + ((i % width) * wide) / width) * rows) % 2 === 0;
      [1, 0, -1].forEach((way, c) => (data[i * 4 + c] = 120 + (on ? 60 : -60) * way * k));
    }
    return cellsOf(Buffer.from(encode({ data, width, height }, 95).data))!;
  };
  const was = croppedTo(stripes(false), PART);

  it.each([9, 17, 34, 51, 120])('has as much color as before, with %i stripes', (rows) => {
    const before = croppedTo(stripes(false, 1, rows), PART);
    for (const check of ['more_color', 'less_color', 'warmer', 'cooler'] as const) {
      expect(verdict(check, before, stripes(true, 1, rows), true).result, check).not.toBe('met');
    }
  });

  it('shows a real change of color', () => {
    expect(verdict('less_color', was, stripes(true, 0.7), true).result).toBe('met');
    expect(verdict('more_color', was, stripes(true, 0.7), true).result).toBe('not_met');
    expect(verdict('more_color', was, stripes(true, 1.4), true).result).toBe('met');
  });

  it('is left to the eye where the two show different shapes', () => {
    const tall: Cells = { width: 4, height: 8, rgb: photo(GRAY).rgb };
    expect(verdict('brighter', photo(GRAY), tall).result).toBe('look');
  });
});

describe('more or less light', () => {
  const COLORED: Rgb = [170, 110, 70];
  const lit = (k: number): Cells => photo(COLORED.map((v) => Math.round(v * k)) as unknown as Rgb);

  it('is no change of color by itself', () => {
    for (const [check, k] of [
      ['more_color', 1.12],
      ['warmer', 1.12],
      ['less_color', 0.88],
      ['cooler', 0.88],
    ] as const) {
      expect(verdict(check, lit(1), lit(k)).result, check).toBe('look');
    }
    expect(verdict('brighter', lit(1), lit(1.12)).result).toBe('met');
  });

  it('does not hide a change of color that came with it', () => {
    expect(verdict('more_color', lit(1), photo([210, 118, 55])).result).toBe('met');
    expect(verdict('less_color', lit(1), photo([140, 105, 85])).result).toBe('met');
  });
});

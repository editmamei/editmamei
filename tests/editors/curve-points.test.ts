import { describe, expect, it } from 'vitest';
import { PC_CURVE_POINTS, PS_CURVE_POINTS, thinned } from '../../src/editors/curve-points.js';
import { matchCurvePoints } from '../../src/editors/match-math.js';

const at = (points: [number, number][], x: number): number => {
  const i = Math.max(
    1,
    points.findIndex((p) => p[0] >= x)
  );
  const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
};

describe('a curve with more points than the editor takes', () => {
  const long = Array.from({ length: 40 }, (_, i): [number, number] => {
    const x = Math.round((i * 255) / 39);
    return [x, Math.round(255 * (x / 255) ** 1.8)];
  });

  it.each([PS_CURVE_POINTS, PC_CURVE_POINTS, 3])('keeps its ends and its shape at %i', (most) => {
    const short = thinned(long, most);
    expect(short).toHaveLength(most);
    expect([short[0], short.at(-1)]).toEqual([long[0], long.at(-1)]);
    expect(short.every((p, i) => i === 0 || p[0] > short[i - 1][0])).toBe(true);
    const off = Math.max(...long.map(([x, y]) => Math.abs(at(short, x) - y)));
    expect(off).toBeLessThan(most === 3 ? 25 : 2);
  });

  it('is left alone when it fits, and never loses its two ends', () => {
    expect(thinned(long.slice(0, 16), 16)).toEqual(long.slice(0, 16));
    expect(thinned(long, 1)).toEqual([long[0], long.at(-1)]);
  });
});

describe('the curves match_layer makes', () => {
  it('fit every editor, wherever they meet black or white', () => {
    for (const mean of [20, 60, 128, 200, 235]) {
      for (const gain of [0.5, 0.904, 1, 1.126, 1.6, 2]) {
        for (let shift = -120; shift <= 120; shift += 7) {
          const n = matchCurvePoints(mean, gain, shift).length;
          expect(n, `${mean} ${gain} ${shift}`).toBeLessThanOrEqual(PS_CURVE_POINTS);
        }
      }
    }
  });
});

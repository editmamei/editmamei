/** The helper that tells one pass over the input from a scan that grows with its square, on a made-up clock. */
import { describe, expect, it } from 'vitest';
import { GROWS_WITH_THE_SQUARE, growth } from '../helpers/growth.ts';

/** The ratio for a scan that takes `cost(n)` ms, on a machine that adds `stall(run)` ms to each run. */
function measured(cost: (n: number) => number, stall: (run: number) => number = () => 0): number {
  let clock = 0;
  let runs = 0;
  return growth(
    (n) => {
      clock += cost(n) + stall(runs++);
    },
    1000,
    () => clock
  );
}

describe('growth', () => {
  it('finds a scan that grows with the square, on a fast machine and a slow one', () => {
    for (const ms of [1e-5, 1e-3]) {
      expect(measured((n) => n * n * ms)).toBeGreaterThan(GROWS_WITH_THE_SQUARE);
    }
  });

  it('passes one that reads its input once, however slow the machine is', () => {
    for (const ms of [0.02, 1, 50]) expect(measured((n) => n * ms)).toBeCloseTo(4);
  });

  it('is not misled by a machine that stalls in some of the runs', () => {
    // The first four rounds stall, in the longer run only.
    const stall = (run: number) => (run < 8 && run % 2 === 1 ? 5000 : 0);
    expect(measured((n) => n * 0.05, stall)).toBeLessThan(GROWS_WITH_THE_SQUARE);
    // A stall in the shorter run does not hide the square.
    const other = (run: number) => (run === 0 ? 100 : 0);
    expect(measured((n) => n * n * 1e-3, other)).toBeGreaterThan(GROWS_WITH_THE_SQUARE);
  });

  it('has nothing to say of times too short to measure', () => {
    expect(measured((n) => n * n * 1e-6)).toBe(0);
  });
});

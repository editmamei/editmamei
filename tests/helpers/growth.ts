/**
 * How the time of a scan grows with its input, for a test that must not depend on how fast the
 * machine is. Four times the input takes about four times as long in one pass, and 16 times as long
 * in a scan that grows with the square. Each size counts at its best run: whatever else the machine
 * is doing can only make a run slower.
 */

/** Between 4 (one pass) and 16 (the square), well clear of both. */
export const GROWS_WITH_THE_SQUARE = 8;

/** Shorter than this is noise, and no scan to worry about: one that grows with the square takes far longer. */
const TOO_SHORT_MS = 20;
const MIN_ROUNDS = 2;
const MAX_ROUNDS = 5;

/**
 * How many times as long `run(4 * n)` takes as `run(n)`, or 0 when both are too short to compare.
 * A ratio that looks like the square is measured again, up to MAX_ROUNDS, before it is believed.
 */
export function growth(run: (n: number) => void, n: number, now = () => performance.now()): number {
  const time = (size: number) => {
    const from = now();
    run(size);
    return now() - from;
  };
  let small = Infinity;
  let large = Infinity;
  for (let round = 1; ; round++) {
    small = Math.min(small, time(n));
    large = Math.min(large, time(4 * n));
    if (large < TOO_SHORT_MS) return 0;
    const ratio = large / small;
    if (round >= MAX_ROUNDS || (round >= MIN_ROUNDS && ratio < GROWS_WITH_THE_SQUARE)) return ratio;
  }
}

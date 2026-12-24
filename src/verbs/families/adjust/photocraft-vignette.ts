/**
 * The vignette's settings as PhotoCraft's Camera Raw ones, and back. The same numbers make another
 * picture there: PhotoCraft's vignette darkens far nearer the middle, and its midpoint runs the
 * other way (higher is nearer the middle, where the verb's is farther out). These are the
 * PhotoCraft settings whose picture is nearest to the verb's vignette in the other editors, fitted
 * on both falloffs over the whole photo, ordinary amounts first: on mid-gray within 10 levels of
 * 255 up to amount 45 at the default shape.
 *
 * PhotoCraft darkens to a quarter at the most, so a high amount stays lighter than elsewhere, and
 * it can't start as far out for a midpoint over 50: less of it, from where it starts, is the
 * nearest there.
 *
 * MIDPOINT only falls, and AMOUNT and each row of FEATHER only rise, so a filter's settings give
 * back the ones a caller gave: the midpoint first, then the feather by it, then the amount by
 * both, whose share is never 0.
 */

export interface Vignette {
  amount: number;
  midpoint: number;
  feather: number;
}

/** What a new vignette has for the settings a call leaves out. */
export const VIGNETTE_DEFAULTS: Vignette = { amount: 25, midpoint: 50, feather: 50 };

const AMOUNTS = [0, 10, 25, 50, 75, 100] as const;
const MIDPOINTS = [0, 25, 50, 75, 100] as const;
const FEATHERS = [0, 50, 100] as const;

/** PhotoCraft's amount for each of AMOUNTS, at the default shape. */
const AMOUNT = [0, 8.2, 22.6, 47.7, 81.2, 100] as const;
/** PhotoCraft's midpoint for each of MIDPOINTS. From 50 on it is as far out as it goes. */
const MIDPOINT = [74.8, 26.2, 1, 0.5, 0] as const;
/** PhotoCraft's feather: a row for each of MIDPOINTS, a column for each of FEATHERS. */
const FEATHER = [
  [79, 89, 99],
  [4, 83, 100],
  [2, 85, 100],
  [0, 24, 100],
  [0, 39, 100],
] as const;
/** The share of the amount that is given, by the same rows and columns. */
const SHARE = [
  [1, 1, 1],
  [1, 1, 1],
  [1, 1, 0.95],
  [0.35, 0.61, 0.54],
  [0.15, 0.25, 0.38],
] as const;

/** PhotoCraft's settings are kept this fine, so that the ones read back are exact to a tenth. */
const fine = (v: number) => Math.round(v * 1000) / 1000;
const tenth = (v: number) => Math.round(v * 10) / 10;

/** `x` read off the line through the points (xs, ys), in either direction; held at its ends. */
function across(xs: readonly number[], ys: readonly number[], x: number): number {
  const rising = xs[0]! < xs[xs.length - 1]!;
  const past = (at: number) => (rising ? x <= at : x >= at);
  if (past(xs[0]!)) return ys[0]!;
  const i = xs.findIndex(past);
  if (i < 0) return ys[ys.length - 1]!;
  return ys[i - 1]! + ((x - xs[i - 1]!) / (xs[i]! - xs[i - 1]!)) * (ys[i]! - ys[i - 1]!);
}

/** A table's row for a midpoint. */
const row = (table: readonly (readonly number[])[], midpoint: number) =>
  FEATHERS.map((_, column) =>
    across(
      MIDPOINTS,
      table.map((r) => r[column]!),
      midpoint
    )
  );

/** PhotoCraft's settings for the verb's. */
export function vignetteFor({ amount, midpoint, feather }: Vignette): Vignette {
  return {
    amount: fine(across(AMOUNTS, AMOUNT, amount) * across(FEATHERS, row(SHARE, midpoint), feather)),
    midpoint: fine(across(MIDPOINTS, MIDPOINT, midpoint)),
    feather: fine(across(FEATHERS, row(FEATHER, midpoint), feather)),
  };
}

/** The verb's settings for PhotoCraft's, whose own defaults are 0, 50 and 50. */
export function vignetteFrom({ amount = 0, midpoint = 50, feather = 50 }: Partial<Vignette>) {
  const middle = across(MIDPOINT, MIDPOINTS, midpoint);
  const soft = across(row(FEATHER, middle), FEATHERS, feather);
  return {
    amount: tenth(across(AMOUNT, AMOUNTS, amount / across(FEATHERS, row(SHARE, middle), soft))),
    midpoint: tenth(middle),
    feather: tenth(soft),
  };
}

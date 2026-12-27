/** How many points an editor's Curves take, and how a longer curve is brought down to that. */

/** Photoshop's Curves, by channel. One more ends in "a program error" that names no cause. */
export const PS_CURVE_POINTS = 16;
/** PhotoCraft's Curves, by channel. */
export const PC_CURVE_POINTS = 19;

type Point = readonly [number, number];

/** How far `b` lies from the straight line between its neighbors. */
function bend(a: Point, b: Point, c: Point): number {
  const width = c[0] - a[0];
  const along = width === 0 ? 0 : (b[0] - a[0]) / width;
  return Math.abs(b[1] - (a[1] + (c[1] - a[1]) * along));
}

/**
 * The curve with `most` points: the ones that bend it least go, one at a time. Both ends stay.
 * `points` rise.
 */
export function thinned<P extends Point>(points: readonly P[], most: number): P[] {
  const left = [...points];
  while (left.length > Math.max(2, most)) {
    let least = 1;
    for (let i = 2; i < left.length - 1; i++) {
      const [now, best] = [i, least].map((k) => bend(left[k - 1]!, left[k]!, left[k + 1]!));
      if (now! < best!) least = i;
    }
    left.splice(least, 1);
  }
  return left;
}

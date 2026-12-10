/**
 * GIMP's scales for the effects whose numbers differ from the verb's, both ways. A leaf module:
 * the add path, the old-call conversions and the layer reader all use it.
 */

/** Photoshop's shadows/highlights color correction (-100..100, 20 its default) as GIMP's 0-100 kept color. */
export function colorKept(correction: number): number {
  return Math.min(100, Math.max(0, 50 + 2.5 * correction));
}

/** GIMP's kept color back to the correction; undefined past the ends, where it was clamped. */
export function colorCorrection(kept: number): number | undefined {
  const c = (kept - 50) / 2.5;
  return c >= -20 && c <= 20 ? Math.round(c * 1000) / 1000 : undefined;
}

const round = (v: number, places = 4) => Math.round(v * 10 ** places) / 10 ** places;

type Anchors = readonly [number, number][];

/** Interpolate y at x on the points (x rising), holding the ends. */
function across(points: Anchors, x: number, from: 0 | 1): number {
  const to = from === 0 ? 1 : 0;
  const first = points[0];
  const last = points[points.length - 1];
  if (x <= first[from]) return first[to];
  if (x >= last[from]) return last[to];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    if (x <= b[from]) return a[to] + ((x - a[from]) / (b[from] - a[from])) * (b[to] - a[to]);
  }
  return last[to];
}

/*
 * The vignette, fitted to Photoshop's Camera Raw vignette: 75 renders on mid-gray (amount 10-100,
 * feather 0/50/100, midpoint 0-100) against GEGL's vignette, whose falloff the fit models exactly
 * (radius 1 at each edge, blended in linear light). Photoshop's amount sets how dark the outside
 * gets and leaves the shape alone, so in GIMP it is the filter's own opacity (`strength`, which
 * GIMP also blends in linear light); feather and midpoint set the shape. Off by about 4 levels
 * of 255 at the median, worst at feather 100 with a high amount.
 */

/** Amount (0-100) against strength (0-1); both rise, so the read-back is exact. */
export const VIGNETTE_STRENGTH: Anchors = [
  [0, 0],
  [10, 0.21],
  [25, 0.484],
  [50, 0.812],
  [75, 0.958],
  [100, 0.99],
];

/** Feather against softness; both rise. */
export const VIGNETTE_SOFTNESS: Anchors = [
  [0, 0.014],
  [50, 0.575],
  [100, 0.849],
];

/** Feather against a factor on the radius: a softer edge starts a little further out. */
const RADIUS_BY_FEATHER: Anchors = [
  [0, 0.975],
  [50, 1.037],
  [100, 1.092],
];

/** Midpoint against the radius (before the feather's factor); both rise. */
export const VIGNETTE_RADIUS: Anchors = [
  [0, 0.738],
  [25, 0.868],
  [50, 1.021],
  [75, 1.176],
  [100, 1.396],
];

/** Midpoint against gamma. Forward only: the read-back finds the midpoint from the radius. */
const GAMMA_BY_MIDPOINT: Anchors = [
  [0, 0.595],
  [25, 1.434],
  [50, 1.873],
  [75, 2.205],
  [100, 1.958],
];

/** The vignette amount as GIMP's strength. */
export const strengthFor = (amount: number) => round(across(VIGNETTE_STRENGTH, amount, 0));

/** GIMP's shape for a feather and a midpoint (Photoshop's defaults, 50, for either left out). */
export function vignetteShape(feather = 50, midpoint = 50) {
  return {
    softness: round(across(VIGNETTE_SOFTNESS, feather, 0)),
    gamma: round(across(GAMMA_BY_MIDPOINT, midpoint, 0)),
    radius: round(across(VIGNETTE_RADIUS, midpoint, 0) * across(RADIUS_BY_FEATHER, feather, 0)),
  };
}

/** GIMP's softness back to the feather. */
export const featherFor = (softness: number) => round(across(VIGNETTE_SOFTNESS, softness, 1), 2);

/**
 * A vignette made with a strength back to the verb's amount, feather and midpoint. The midpoint
 * comes from the radius, less the feather's factor.
 */
export function vignetteSettings(p: { strength: number; softness?: number; radius?: number }) {
  const feather = p.softness !== undefined ? featherFor(p.softness) : 50;
  return {
    amount: round(across(VIGNETTE_STRENGTH, p.strength, 1), 1),
    feather: round(feather, 1),
    ...(p.radius !== undefined
      ? {
          midpoint: round(
            across(VIGNETTE_RADIUS, p.radius / across(RADIUS_BY_FEATHER, feather, 0), 1),
            1
          ),
        }
      : {}),
  };
}

/**
 * 1.x GIMP's gamma back to the midpoint (2 at 50, 0.5 to 8 across); undefined outside that. Only
 * for old calls and for vignettes made before strength, whose shape was set at full opacity.
 */
export function midpointFor(gamma: number): number | undefined {
  const m = 50 + 25 * Math.log2(gamma / 2);
  return m >= -0.001 && m <= 100.001 ? round(Math.min(100, Math.max(0, m)), 2) : undefined;
}

/**
 * Surface blur's threshold (0-255, higher smooths more) as GIMP's edge preservation (0-1, lower
 * smooths more): Photoshop's default threshold 20 lands on GIMP's default 0.08.
 */
const EDGE: [number, number][] = [
  [0, 1],
  [20, 0.08],
  [255, 0],
];

export function edgePreservation(threshold: number): number {
  for (let i = 1; i < EDGE.length; i++) {
    const [t0, e0] = EDGE[i - 1];
    const [t1, e1] = EDGE[i];
    if (threshold <= t1) return round(e0 + ((threshold - t0) / (t1 - t0)) * (e1 - e0));
  }
  return 0;
}

/** GIMP's edge preservation back to a whole threshold. */
export function thresholdFor(edge: number): number {
  for (let i = 1; i < EDGE.length; i++) {
    const [t0, e0] = EDGE[i - 1];
    const [t1, e1] = EDGE[i];
    if (edge >= e1) return Math.round(t0 + ((edge - e0) / (e1 - e0)) * (t1 - t0));
  }
  return 255;
}

/** Degrees counterclockwise (the verb) to GIMP's clockwise, in -180..180. */
export function clockwise(deg: number): number {
  let d = -deg % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d === 0 ? 0 : d;
}

/**
 * 1.x's vignette amount (0-100) as GIMP's radius (smaller is stronger): 0 none, 25 subtle, 55
 * strong, 100 just short of black corners. Only for old calls and vignettes made before strength.
 */
export function vignetteRadius(amount: number): number {
  const pts: [number, number][] = [
    [0, 3],
    [25, 2],
    [55, 1.5],
    [100, 1.2],
  ];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    if (amount <= x1) return +(y0 + ((amount - x0) / (x1 - x0)) * (y1 - y0)).toFixed(3);
  }
  return 1.2;
}

/** 1.x's GIMP vignette radius back to the amount, where it sits on the verb's scale. */
export function vignetteAmount(radius: number): number | undefined {
  const pts: [number, number][] = [
    [3, 0],
    [2, 25],
    [1.5, 55],
    [1.2, 100],
  ];
  if (!(radius <= 3 && radius >= 1.2)) return undefined;
  for (let i = 1; i < pts.length; i++) {
    const [r0, a0] = pts[i - 1];
    const [r1, a1] = pts[i];
    if (radius >= r1) return +(a0 + ((r0 - radius) / (r0 - r1)) * (a1 - a0)).toFixed(3);
  }
  return undefined;
}

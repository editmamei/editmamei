/**
 * The selection's outline as geometry: read as path anchors, turned into a dense closed polyline,
 * and split into four sides at four corners. transform_layer op=distort takes its corners from it
 * (from_selection), and warp mode=outline its sides.
 *
 * Corners are the outline points extreme along the two diagonals, so a shape turned more than 45°
 * reads its corners one step round.
 */

export interface OPt {
  x: number;
  y: number;
}
export interface OBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
/** One path point as Photoshop reads it: [ax, ay, lx, ly, rx, ry]. */
export type RawPathPoint = [number, number, number, number, number, number];
export interface RawSubpath {
  closed: boolean;
  points: RawPathPoint[];
}
/** What READ_SELECTION_OUTLINE returns. */
export interface OutlineRead {
  subpaths: RawSubpath[];
  selection_bounds: OBounds;
  layer_bounds: OBounds;
  resolution: number;
}

/**
 * Read the selection's edge as path anchors, for a verb binding (an inner script body). It makes a
 * work path from the selection, reads it, then steps the history back (in finally, so a failed
 * read does it too), which restores the selection and leaves the earlier work path untouched.
 * The go-core snippet readSelectionOutline does the same for a tool.
 */
export const READ_SELECTION_OUTLINE = `if(app.documents.length===0)throw new Error('No document is open in Photoshop.');
var doc=app.activeDocument;
var __r=new ActionReference();__r.putProperty(charIDToTypeID('Prpr'),charIDToTypeID('fsel'));__r.putEnumerated(charIDToTypeID('Dcmn'),charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));
if(!executeActionGet(__r).hasKey(charIDToTypeID('fsel')))throw new Error('Nothing is selected: select the shape the corners come from first (a marquee, a lasso, or select mode=object).');
var __before=doc.activeHistoryState;var __units=app.preferences.rulerUnits;app.preferences.rulerUnits=Units.PIXELS;var __out;
try{
var __sb=doc.selection.bounds;var __lb=doc.activeLayer.bounds;
doc.selection.makeWorkPath(1);
var __wp=null;for(var __wi=0;__wi<doc.pathItems.length;__wi++){if(doc.pathItems[__wi].kind==PathKind.WORKPATH){__wp=doc.pathItems[__wi];break;}}
if(!__wp)throw new Error('Photoshop made no work path from the selection.');
var __subs=[];
for(var __si=0;__si<__wp.subPathItems.length;__si++){var __sp=__wp.subPathItems[__si];var __pts=[];
for(var __pi=0;__pi<__sp.pathPoints.length;__pi++){var __pp=__sp.pathPoints[__pi];__pts.push([__pp.anchor[0],__pp.anchor[1],__pp.leftDirection[0],__pp.leftDirection[1],__pp.rightDirection[0],__pp.rightDirection[1]]);}
__subs.push({closed:__sp.closed,points:__pts});}
__out={subpaths:__subs,selection_bounds:{left:__sb[0].as('px'),top:__sb[1].as('px'),right:__sb[2].as('px'),bottom:__sb[3].as('px')},layer_bounds:{left:__lb[0].as('px'),top:__lb[1].as('px'),right:__lb[2].as('px'),bottom:__lb[3].as('px')},resolution:doc.resolution};
}finally{app.preferences.rulerUnits=__units;doc.activeHistoryState=__before;}
return __out;`;

const SAMPLES_PER_SEGMENT = 16;

function cubic(p0: OPt, p1: OPt, p2: OPt, p3: OPt, t: number): OPt {
  const s = 1 - t;
  const a = s * s * s;
  const b = 3 * s * s * t;
  const c = 3 * s * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

export const dist = (a: OPt, b: OPt) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * The outline as a dense closed polyline. Photoshop's left/right direction naming is not tied to
 * path order, so both readings are tried and the one with the shorter control polygon (no loops
 * back through the anchors) wins.
 */
export function outlinePolyline(sub: RawSubpath, scale = 1): OPt[] {
  const pts = sub.points.map((p) => p.map((n) => n * scale) as RawPathPoint);
  const n = pts.length;
  if (n < 3) throw new Error('the selection outline has fewer than three points');
  const anchor = (i: number): OPt => ({ x: pts[i][0], y: pts[i][1] });
  const left = (i: number): OPt => ({ x: pts[i][2], y: pts[i][3] });
  const right = (i: number): OPt => ({ x: pts[i][4], y: pts[i][5] });
  const segs = (outgoing: (i: number) => OPt, incoming: (i: number) => OPt) =>
    Array.from({ length: n }, (_, i) => {
      const j = (i + 1) % n;
      return [anchor(i), outgoing(i), incoming(j), anchor(j)] as const;
    });
  const a = segs(right, left);
  const b = segs(left, right);
  const polyLen = (s: ReturnType<typeof segs>) =>
    s.reduce((acc, [p0, p1, p2, p3]) => acc + dist(p0, p1) + dist(p1, p2) + dist(p2, p3), 0);
  const chosen = polyLen(a) <= polyLen(b) ? a : b;
  const out: OPt[] = [];
  for (const [p0, p1, p2, p3] of chosen) {
    for (let k = 0; k < SAMPLES_PER_SEGMENT; k++)
      out.push(cubic(p0, p1, p2, p3, k / SAMPLES_PER_SEGMENT));
  }
  return out;
}

export function signedArea(poly: OPt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

export function bboxOf(poly: OPt[]): OBounds {
  let l = Infinity;
  let t = Infinity;
  let r = -Infinity;
  let b = -Infinity;
  for (const p of poly) {
    if (p.x < l) l = p.x;
    if (p.y < t) t = p.y;
    if (p.x > r) r = p.x;
    if (p.y > b) b = p.y;
  }
  return { left: l, top: t, right: r, bottom: b };
}

/**
 * Pick the largest closed subpath and the unit scale that matches the selection's pixel bounds
 * (path anchors can come back in points, not pixels, on a document that isn't 72 ppi).
 */
export function pickOutline(
  subpaths: RawSubpath[],
  selection: OBounds,
  resolution: number
): { polyline: OPt[]; ignored: number } {
  const closed = subpaths.filter((s) => s.closed && s.points.length >= 3);
  if (closed.length === 0) throw new Error('the selection has no closed outline to fit');
  const scales = [1];
  if (resolution > 0 && Math.abs(resolution - 72) > 0.5)
    scales.push(resolution / 72, 72 / resolution);
  let best: { polyline: OPt[]; err: number } | null = null;
  // Largest outline first; the scale is the one whose bounds sit closest to the selection's.
  const ranked = closed
    .map((s) => ({ s, area: Math.abs(signedArea(outlinePolyline(s))) }))
    .sort((p, q) => q.area - p.area);
  for (const scale of scales) {
    const poly = outlinePolyline(ranked[0].s, scale);
    const bb = bboxOf(poly);
    const err =
      Math.abs(bb.left - selection.left) +
      Math.abs(bb.top - selection.top) +
      Math.abs(bb.right - selection.right) +
      Math.abs(bb.bottom - selection.bottom);
    if (!best || err < best.err) best = { polyline: poly, err };
  }
  return { polyline: (best as { polyline: OPt[] }).polyline, ignored: closed.length - 1 };
}

export interface OutlineSides {
  corners: { tl: OPt; tr: OPt; br: OPt; bl: OPt };
  top: OPt[];
  right: OPt[];
  bottom: OPt[];
  left: OPt[];
}

/**
 * Split a closed outline into four sides at the points extreme along the two diagonals. `top`
 * and `bottom` run left to right, `left` and `right` top to bottom.
 */
export function outlineSides(polyline: OPt[]): OutlineSides {
  let poly = polyline.slice();
  // Screen coordinates (y down): a positive area is clockwise on screen.
  if (signedArea(poly) < 0) poly.reverse();
  const argBy = (f: (p: OPt) => number) => {
    let bi = 0;
    for (let i = 1; i < poly.length; i++) if (f(poly[i]) > f(poly[bi])) bi = i;
    return bi;
  };
  const tl0 = argBy((p) => -(p.x + p.y));
  poly = poly.slice(tl0).concat(poly.slice(0, tl0));
  const tr = argBy((p) => p.x - p.y);
  const br = argBy((p) => p.x + p.y);
  const bl = argBy((p) => p.y - p.x);
  if (!(0 < tr && tr < br && br < bl)) {
    throw new Error(
      'could not find four distinct corners on the selection; it needs a shape with a top, bottom and two sides'
    );
  }
  const closedPoly = poly.concat([poly[0]]);
  return {
    corners: { tl: poly[0], tr: poly[tr], br: poly[br], bl: poly[bl] },
    top: poly.slice(0, tr + 1),
    right: poly.slice(tr, br + 1),
    bottom: poly.slice(br, bl + 1).reverse(),
    left: closedPoly.slice(bl).reverse(),
  };
}

/** The selection's four corners, top-left first and clockwise, in whole document pixels. */
export function selectionCorners(read: OutlineRead): { corners: number[][]; ignored: number } {
  const { polyline, ignored } = pickOutline(
    read.subpaths ?? [],
    read.selection_bounds,
    read.resolution
  );
  const { tl, tr, br, bl } = outlineSides(polyline).corners;
  return {
    corners: [tl, tr, br, bl].map((p) => [Math.round(p.x), Math.round(p.y)]),
    ignored,
  };
}

/** Projective map of the unit square onto the quad tl, tr, br, bl: straight lines stay straight. */
export function homographyAt(c: OutlineSides['corners'], u: number, v: number): OPt {
  const { tl: p0, tr: p1, br: p2, bl: p3 } = c;
  const sx = p0.x - p1.x + p2.x - p3.x;
  const sy = p0.y - p1.y + p2.y - p3.y;
  let g = 0;
  let h = 0;
  if (Math.abs(sx) > 1e-9 || Math.abs(sy) > 1e-9) {
    const dx1 = p1.x - p2.x;
    const dx2 = p3.x - p2.x;
    const dy1 = p1.y - p2.y;
    const dy2 = p3.y - p2.y;
    const den = dx1 * dy2 - dx2 * dy1;
    if (Math.abs(den) < 1e-9)
      throw new Error('the corners are in a line; no perspective fits them');
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
  }
  const a = p1.x - p0.x + g * p1.x;
  const b = p3.x - p0.x + h * p3.x;
  const d = p1.y - p0.y + g * p1.y;
  const e = p3.y - p0.y + h * p3.y;
  const w = g * u + h * v + 1;
  return { x: (a * u + b * v + p0.x) / w, y: (d * u + e * v + p0.y) / w };
}

/**
 * Sample a surface on the (3n+1) x (3m+1) grid and turn each cell's 4x4 samples into Bezier
 * control points, so the mesh passes through the samples at the thirds as well as at the
 * anchors. Row-major, document pixels: the control grid of a custom warp.
 */
export function meshFromSurface(f: (u: number, v: number) => OPt, ncx: number, ncy: number): OPt[] {
  const ncols = 3 * ncx + 1;
  const nrows = 3 * ncy + 1;
  const g: OPt[][] = [];
  for (let j = 0; j < nrows; j++) {
    const row: OPt[] = [];
    for (let i = 0; i < ncols; i++) row.push(f(i / (ncols - 1), j / (nrows - 1)));
    g.push(row);
  }
  const handles = (s0: OPt, s1: OPt, s2: OPt, s3: OPt): [OPt, OPt] => [
    {
      x: (-5 * s0.x + 18 * s1.x - 9 * s2.x + 2 * s3.x) / 6,
      y: (-5 * s0.y + 18 * s1.y - 9 * s2.y + 2 * s3.y) / 6,
    },
    {
      x: (2 * s0.x - 9 * s1.x + 18 * s2.x - 5 * s3.x) / 6,
      y: (2 * s0.y - 9 * s1.y + 18 * s2.y - 5 * s3.y) / 6,
    },
  ];
  for (let j = 0; j < nrows; j++) {
    for (let c = 0; c < ncx; c++) {
      const i = 3 * c;
      [g[j][i + 1], g[j][i + 2]] = handles(g[j][i], g[j][i + 1], g[j][i + 2], g[j][i + 3]);
    }
  }
  for (let i = 0; i < ncols; i++) {
    for (let r = 0; r < ncy; r++) {
      const j = 3 * r;
      [g[j + 1][i], g[j + 2][i]] = handles(g[j][i], g[j + 1][i], g[j + 2][i], g[j + 3][i]);
    }
  }
  return g.flat();
}

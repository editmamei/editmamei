/**
 * How far a layer's pixels sit from a target rectangle, with Photoshop's one-word verdict, for
 * the editors that measure it here rather than in their own script.
 */
export interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface BoundsDiff {
  verdict: string;
  aligned: boolean;
  deltas: Edges;
  scale: { x: number; y: number };
  center_offset_px: [number, number];
}

export function boundsDiff(actual: Edges, target: Edges, tolerance = 10): BoundsDiff {
  const deltas: Edges = {
    left: actual.left - target.left,
    top: actual.top - target.top,
    right: actual.right - target.right,
    bottom: actual.bottom - target.bottom,
  };
  const [aW, aH] = [actual.right - actual.left, actual.bottom - actual.top];
  const [tW, tH] = [target.right - target.left, target.bottom - target.top];
  const dCx = (actual.left + actual.right) / 2 - (target.left + target.right) / 2;
  const dCy = (actual.top + actual.bottom) / 2 - (target.top + target.bottom) / 2;
  const aligned = Object.values(deltas).every((d) => Math.abs(d) <= tolerance);
  let verdict = 'aligned';
  if (!aligned) {
    // The dominant issue: the larger centre shift, unless the size is off by more.
    let most = 0;
    let which = '';
    if (Math.abs(dCx) > most) {
      most = Math.abs(dCx);
      which = dCx > 0 ? 'shifted right' : 'shifted left';
    }
    if (Math.abs(dCy) > most) {
      most = Math.abs(dCy);
      which = dCy > 0 ? 'shifted down' : 'shifted up';
    }
    const [sx, sy] = [aW - tW, aH - tH];
    if (Math.abs(sx) > most * 1.5 || Math.abs(sy) > most * 1.5) {
      which =
        sx < 0 && sy < 0
          ? 'layer too small'
          : sx > 0 && sy > 0
            ? 'layer too large'
            : 'aspect mismatch';
    }
    verdict = which || 'misaligned';
  }
  return {
    verdict,
    aligned,
    deltas,
    scale: { x: tW > 0 ? aW / tW : 0, y: tH > 0 ? aH / tH : 0 },
    center_offset_px: [dCx, dCy],
  };
}

export function boundsText(d: BoundsDiff): string {
  const e = d.deltas;
  return (
    `Verdict: ${d.verdict}. Deltas (actual−target): left=${e.left.toFixed(0)} top=${e.top.toFixed(0)} ` +
    `right=${e.right.toFixed(0)} bottom=${e.bottom.toFixed(0)} px. ` +
    `Scale ratio: ${d.scale.x.toFixed(2)}×${d.scale.y.toFixed(2)}.`
  );
}

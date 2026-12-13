/** Checks both editors make before a document verb runs, so a bad call fails the same way. */
import { VerbError } from '../../types.js';

type Args = Record<string, unknown>;

/** resize takes long_edge_px, or width and/or height, never both kinds. */
export function checkResize(a: Args): void {
  const long = a.long_edge_px !== undefined;
  const sides = a.width !== undefined || a.height !== undefined;
  if (long && sides) {
    throw new VerbError('Give long_edge_px, or width and height, not both.', 'bad_input');
  }
  if (!long && !sides) {
    throw new VerbError('resize needs long_edge_px, or width and height.', 'bad_input');
  }
}

/** A crop region must start inside the image. */
export function checkCropRegion(r: { x: number; y: number }): void {
  if (r.x < 0 || r.y < 0) {
    throw new VerbError('region must start inside the image: x and y are 0 or more.', 'bad_input');
  }
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** crop takes one of region, aspect or platform (the last two with keep). */
export function checkCropForm(a: Args): void {
  const given = (['region', 'aspect', 'platform'] as const).filter((k) => a[k] !== undefined);
  if (given.length !== 1) {
    throw new VerbError(
      given.length
        ? `Give one of ${given.join(', ')}, not ${given.length === 2 ? 'both' : 'all three'}.`
        : 'crop needs region (the rectangle to keep), aspect (like "4:5") or platform.',
      'bad_input'
    );
  }
  if (a.keep !== undefined && a.region !== undefined) {
    throw new VerbError(
      'keep goes with aspect or platform: region already says what to keep.',
      'bad_input',
      { fields: ['keep'] }
    );
  }
}

/** "4:5", "4x5", "16/9" or a number, as width over height. */
export function parseAspect(v: unknown): number {
  if (typeof v === 'number' && v > 0) return v;
  const m =
    typeof v === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/.exec(v) : null;
  const w = m ? Number(m[1]) : 0;
  const h = m ? Number(m[2]) : 0;
  if (!(w > 0 && h > 0)) {
    throw new VerbError(
      `aspect is width:height like "4:5" or "16:9", or a number; got ${JSON.stringify(v)}.`,
      'bad_input',
      { fields: ['aspect'] }
    );
  }
  return w / h;
}

/**
 * The largest frame of `ratio` (width over height) inside the image that holds every box in
 * `keep`, centered on them (on the image when there are none). Refuses when they can't fit.
 */
export function aspectFrame(
  size: { width: number; height: number },
  ratio: number,
  keep: Box[] = []
): Box {
  const W = size.width;
  const H = size.height;
  const tall = W / H > ratio;
  const fw = Math.min(W, Math.floor(tall ? H * ratio : W));
  const fh = Math.min(H, Math.floor(tall ? H : W / ratio));
  let cx = W / 2;
  let cy = H / 2;
  let hold: Box | undefined;
  if (keep.length) {
    const left = Math.max(0, Math.min(...keep.map((b) => b.x)));
    const top = Math.max(0, Math.min(...keep.map((b) => b.y)));
    const right = Math.min(W, Math.max(...keep.map((b) => b.x + b.width)));
    const bottom = Math.min(H, Math.max(...keep.map((b) => b.y + b.height)));
    if (right - left > fw || bottom - top > fh) {
      throw new VerbError(
        `What keep holds spans ${Math.round(right - left)}×${Math.round(bottom - top)} px, and the largest frame of that aspect in this image is ${fw}×${fh}: pick a ratio closer to the image's, keep less, or give region instead.`,
        'bad_input',
        { fields: ['keep'] }
      );
    }
    cx = (left + right) / 2;
    cy = (top + bottom) / 2;
    hold = { x: left, y: top, width: right - left, height: bottom - top };
  }
  let x = Math.round(Math.min(W - fw, Math.max(0, cx - fw / 2)));
  let y = Math.round(Math.min(H - fh, Math.max(0, cy - fh / 2)));
  if (hold) {
    // Rounding must never shave a pixel off what keep holds.
    x = Math.max(Math.ceil(hold.x + hold.width) - fw, Math.min(x, Math.floor(hold.x)));
    y = Math.max(Math.ceil(hold.y + hold.height) - fh, Math.min(y, Math.floor(hold.y)));
  }
  return { x, y, width: fw, height: fh };
}

/** convert_mode needs something to change, and takes halftone fields only for bitmap. */
export function checkConvert(a: Args): void {
  if (a.color_mode === undefined && a.bit_depth === undefined) {
    throw new VerbError('convert_mode needs color_mode, bit_depth or both.', 'bad_input');
  }
  const halftone = ['screen_lpi', 'screen_angle_degrees', 'dot_shape'].filter(
    (k) => a[k] !== undefined
  );
  if (halftone.length && a.color_mode !== 'bitmap') {
    throw new VerbError(`${halftone.join(', ')} go with color_mode bitmap only.`, 'bad_input', {
      fields: halftone,
    });
  }
  if (a.color_mode === 'bitmap' && a.bit_depth === 16) {
    throw new VerbError('bitmap is one bit per pixel: leave out bit_depth.', 'bad_input');
  }
}

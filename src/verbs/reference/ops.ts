/**
 * The reference renderer: what each `add_adjustment` type and geometry op MEANS, written down
 * as plain, deterministic math on 8-bit sRGB. It is not any editor's formula. It is the yardstick
 * the conformance kit measures every editor against, so a mapping that drifts (a saturation that
 * means something else in GIMP, a curve interpolated differently) shows up as a number.
 *
 * Every function is pure: it returns a new image and never touches its input. An optional mask
 * (0..1 per pixel) confines an adjustment the way a selection does.
 */
import { BW_DEFAULTS } from '../families/fields.js';
import { blank, clone, type RgbaImage } from './image.js';

export type Mask = Float32Array;

export interface AdjustmentArgs {
  type: string;
  [k: string]: unknown;
}

// ── shared color math ───────────────────────────────────────────────────────

export const toLinear = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

export const toSrgb = (l: number): number => {
  const c = l <= 0.0031308 ? l * 12.92 : 1.055 * Math.pow(Math.max(l, 0), 1 / 2.4) - 0.055;
  return c * 255;
};

const LINEAR_LUT = Float64Array.from({ length: 256 }, (_, i) => toLinear(i));

/** Rec. 709 luminance of a gamma-encoded pixel, in linear light. */
const linearLuma = (r: number, g: number, b: number): number =>
  0.2126 * LINEAR_LUT[r] + 0.7152 * LINEAR_LUT[g] + 0.0722 * LINEAR_LUT[b];

/** Rec. 709 luma on gamma-encoded values, 0..255. */
const gammaLuma = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) * 60
      : max === g
        ? ((b - r) / d + 2) * 60
        : ((r - g) / d + 4) * 60;
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    t = ((t % 360) + 360) % 360;
    if (t < 60) return p + (q - p) * (t / 60);
    if (t < 180) return q;
    if (t < 240) return p + (q - p) * ((240 - t) / 60);
    return p;
  };
  return [f(h + 120) * 255, f(h) * 255, f(h - 120) * 255];
}

/** Fritsch–Carlson monotone cubic through the points, sampled to a 256-entry table. */
export function curveLut(points: number[][]): Float64Array {
  const pts = [...points].map(([x, y]) => [x, y] as [number, number]).sort((a, b) => a[0] - b[0]);
  if (pts.length < 2) throw new Error('curves needs at least two points');
  const n = pts.length;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    if (dx <= 0) throw new Error('curves points need strictly ascending inputs');
    d.push((ys[i + 1] - ys[i]) / dx);
  }
  const m = new Array<number>(n);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  const lut = new Float64Array(256);
  let k = 0;
  for (let x = 0; x < 256; x++) {
    if (x <= xs[0]) {
      lut[x] = ys[0];
      continue;
    }
    if (x >= xs[n - 1]) {
      lut[x] = ys[n - 1];
      continue;
    }
    while (x > xs[k + 1]) k++;
    const h = xs[k + 1] - xs[k];
    const t = (x - xs[k]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    lut[x] =
      (2 * t3 - 3 * t2 + 1) * ys[k] +
      (t3 - 2 * t2 + t) * h * m[k] +
      (-2 * t3 + 3 * t2) * ys[k + 1] +
      (t3 - t2) * h * m[k + 1];
  }
  return lut;
}

/** Correlated color temperature to a normalized linear-light RGB white (Planckian fit, 1000-40000 K). */
export function kelvinToRgb(kelvin: number): [number, number, number] {
  const t = kelvin / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g =
    t <= 66
      ? 99.4708025861 * Math.log(t) - 161.1195681661
      : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = (v: number) => toLinear(Math.min(255, Math.max(0, v)));
  return [c(r), c(g), c(b)];
}

// ── the pixel loop ──────────────────────────────────────────────────────────

type PixelFn = (r: number, g: number, b: number) => [number, number, number];

function perPixel(img: RgbaImage, fn: PixelFn, mask?: Mask): RgbaImage {
  const out = clone(img);
  const s = img.data;
  const o = out.data;
  for (let i = 0, p = 0; i < s.length; i += 4, p++) {
    const w = mask ? mask[p] : 1;
    if (w <= 0) continue;
    const [r, g, b] = fn(s[i], s[i + 1], s[i + 2]);
    if (w >= 1) {
      o[i] = r;
      o[i + 1] = g;
      o[i + 2] = b;
    } else {
      o[i] = s[i] + (r - s[i]) * w;
      o[i + 1] = s[i + 1] + (g - s[i + 1]) * w;
      o[i + 2] = s[i + 2] + (b - s[i + 2]) * w;
    }
  }
  return out;
}

function lutFn(lut: ArrayLike<number>, channel: string): PixelFn {
  return (r, g, b) => [
    channel === 'value' || channel === 'red' ? lut[r] : r,
    channel === 'value' || channel === 'green' ? lut[g] : g,
    channel === 'value' || channel === 'blue' ? lut[b] : b,
  ];
}

const num = (a: AdjustmentArgs, k: string, d: number): number =>
  typeof a[k] === 'number' ? (a[k] as number) : d;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Separable box blur, three passes (close to a Gaussian), on a single float channel. */
function blurPlane(src: Float64Array, w: number, h: number, radius: number): Float64Array {
  const a = Float64Array.from(src);
  const b = new Float64Array(src.length);
  const r = Math.max(1, Math.round(radius));
  const pass = (from: Float64Array, to: Float64Array, horizontal: boolean) => {
    const len = horizontal ? w : h;
    const lines = horizontal ? h : w;
    for (let line = 0; line < lines; line++) {
      const at = (i: number) => (horizontal ? line * w + i : i * w + line);
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += from[at(Math.min(len - 1, Math.max(0, i)))];
      for (let i = 0; i < len; i++) {
        to[at(i)] = acc / (2 * r + 1);
        acc += from[at(Math.min(len - 1, i + r + 1))] - from[at(Math.max(0, i - r))];
      }
    }
  };
  for (let k = 0; k < 3; k++) {
    pass(a, b, true);
    pass(b, a, false);
  }
  return a;
}

// ── adjustments ─────────────────────────────────────────────────────────────

/** Apply one `add_adjustment` call, the way the verb defines it. Throws on an unknown type. */
/**
 * Brightness/contrast as one tone table, 0-255 in and out: brightness bends the midpoint (ends
 * fixed, so blacks stay black), then contrast scales around 128.
 */
export function brightnessContrastLut(brightness: number, contrast: number): number[] {
  const bright = curveLut([
    [0, 0],
    [128, Math.min(250, Math.max(5, 128 + brightness * 0.64))],
    [255, 255],
  ]);
  const slope = 1 + contrast / 100;
  return Array.from({ length: 256 }, (_, v) => 128 + (bright[v] - 128) * slope);
}

/** Color balance's per-channel shift in linear light: a slider at 100 moves a channel 0.25. */
export function colorBalanceShift(args: AdjustmentArgs): [number, number, number] {
  return [num(args, 'cyan_red', 0), num(args, 'magenta_green', 0), num(args, 'yellow_blue', 0)].map(
    (x) => (x / 100) * 0.25
  ) as [number, number, number];
}

/** How much of the color balance shift a tone gets, by range; `l` is 0-1. */
export function colorBalanceWeight(range: string, l: number): number {
  if (range === 'all') return 1;
  if (range === 'shadows') return clamp01(1 - l / 0.5);
  if (range === 'highlights') return clamp01((l - 0.5) / 0.5);
  return 1 - Math.abs(l - 0.5) * 2;
}

export function adjust(img: RgbaImage, args: AdjustmentArgs, mask?: Mask): RgbaImage {
  const channel = typeof args.channel === 'string' ? args.channel : 'value';
  switch (args.type) {
    case 'curves': {
      if (!Array.isArray(args.points)) throw new Error('curves needs points');
      return perPixel(img, lutFn(curveLut(args.points as number[][]), channel), mask);
    }
    case 'levels': {
      const inLow = num(args, 'in_low', 0);
      const inHigh = num(args, 'in_high', 255);
      const gamma = num(args, 'gamma', 1);
      const outLow = num(args, 'out_low', 0);
      const outHigh = num(args, 'out_high', 255);
      const lut = Array.from({ length: 256 }, (_, v) => {
        const t = clamp01((v - inLow) / Math.max(1, inHigh - inLow));
        return outLow + (outHigh - outLow) * Math.pow(t, 1 / gamma);
      });
      return perPixel(img, lutFn(lut, channel), mask);
    }
    case 'invert':
      return perPixel(img, (r, g, b) => [255 - r, 255 - g, 255 - b], mask);
    case 'exposure': {
      const k = Math.pow(2, num(args, 'exposure', 0));
      const lut = Array.from({ length: 256 }, (_, v) => toSrgb(LINEAR_LUT[v] * k));
      return perPixel(img, lutFn(lut, 'value'), mask);
    }
    case 'brightness_contrast': {
      const lut = brightnessContrastLut(num(args, 'brightness', 0), num(args, 'contrast', 0));
      return perPixel(img, lutFn(lut, 'value'), mask);
    }
    case 'hue_saturation': {
      const dh = num(args, 'hue', 0);
      const ds = num(args, 'saturation', 0) / 100;
      const dl = num(args, 'lightness', 0) / 100;
      return perPixel(
        img,
        (r, g, b) => {
          let [h, s, l] = rgbToHsl(r, g, b);
          h += dh;
          s = ds >= 0 ? s + (1 - s) * ds * s : s * (1 + ds);
          l = dl >= 0 ? l + (1 - l) * dl : l * (1 + dl);
          return hslToRgb(h, clamp01(s), clamp01(l));
        },
        mask
      );
    }
    case 'saturation': {
      const k = num(args, 'scale', 1);
      return perPixel(
        img,
        (r, g, b) => {
          // Toward the pixel's own luminance gray (the same gray black_and_white gives), mixed
          // in linear light so the luminance itself doesn't move.
          const y = linearLuma(r, g, b);
          return [LINEAR_LUT[r], LINEAR_LUT[g], LINEAR_LUT[b]].map((c) =>
            toSrgb(clamp01(y + (c - y) * k))
          ) as [number, number, number];
        },
        mask
      );
    }
    case 'vibrance': {
      const v = num(args, 'vibrance', 0) / 100;
      return perPixel(
        img,
        (r, g, b) => {
          const y = gammaLuma(r, g, b);
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          // Muted colors move most; saturated ones barely move.
          const k = 1 + v * (1 - sat);
          return [y + (r - y) * k, y + (g - y) * k, y + (b - y) * k];
        },
        mask
      );
    }
    case 'color_balance': {
      const range = typeof args.range === 'string' ? args.range : 'midtones';
      const shift = colorBalanceShift(args);
      const keep = args.preserve_luminosity !== false;
      return perPixel(
        img,
        (r, g, b) => {
          const l = gammaLuma(r, g, b) / 255;
          const w = colorBalanceWeight(range, l);
          const lin = [LINEAR_LUT[r], LINEAR_LUT[g], LINEAR_LUT[b]].map((c, i) =>
            Math.max(0, c + shift[i] * w)
          );
          if (keep) {
            const before = linearLuma(r, g, b);
            const after = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
            if (after > 0) for (let i = 0; i < 3; i++) lin[i] *= before / after;
          }
          return [toSrgb(lin[0]), toSrgb(lin[1]), toSrgb(lin[2])];
        },
        mask
      );
    }
    case 'color_temperature': {
      const from = kelvinToRgb(num(args, 'from_kelvin', 6500));
      const to = kelvinToRgb(num(args, 'to_kelvin', 6500));
      const gain = from.map((f, i) => f / to[i]);
      const norm = gain[1];
      const g3 = gain.map((x) => x / norm);
      return perPixel(
        img,
        (r, g, b) => [
          toSrgb(LINEAR_LUT[r] * g3[0]),
          toSrgb(LINEAR_LUT[g] * g3[1]),
          toSrgb(LINEAR_LUT[b] * g3[2]),
        ],
        mask
      );
    }
    case 'black_and_white': {
      // Photoshop's Black & White: the gray part of a pixel stays, the part only the strongest
      // channel has takes that primary's weight, and the part the two strongest share takes their
      // secondary's (red + green is yellows). Weights are percent; defaults are Photoshop's.
      if (args.tint !== undefined && args.tint !== 'none') {
        throw new Error('the reference has no black_and_white tint yet');
      }
      const given = (args.weights ?? {}) as Record<string, number>;
      const wt = (k: string) => (given[k] ?? BW_DEFAULTS[k]) / 100;
      const primary = [wt('reds'), wt('greens'), wt('blues')];
      // Secondary by the channel left out: blue out is yellows, red out cyans, green out magentas.
      const secondary = [wt('cyans'), wt('magentas'), wt('yellows')];
      return perPixel(
        img,
        (r, g, b) => {
          const c = [r, g, b];
          const order = [0, 1, 2].sort((i, j) => c[j] - c[i]);
          const [hi, mid, lo] = order.map((i) => c[i]);
          const y = lo + (mid - lo) * secondary[order[2]] + (hi - mid) * primary[order[0]];
          const v = Math.max(0, Math.min(255, Math.round(y)));
          return [v, v, v];
        },
        mask
      );
    }
    case 'photo_filter': {
      const hex = typeof args.color === 'string' ? args.color : '#ec8a00';
      const m = /^#?([0-9a-f]{6})$/i.exec(hex);
      if (!m) throw new Error('photo_filter color must be "#rrggbb"');
      const n = parseInt(m[1], 16);
      const tint = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => LINEAR_LUT[c]);
      const d = num(args, 'density', 25) / 100;
      const keep = args.preserve_luminosity !== false;
      return perPixel(
        img,
        (r, g, b) => {
          const lin = [LINEAR_LUT[r], LINEAR_LUT[g], LINEAR_LUT[b]].map(
            (c, i) => c * (1 - d + d * tint[i])
          );
          if (keep) {
            const before = linearLuma(r, g, b);
            const after = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
            if (after > 0) for (let i = 0; i < 3; i++) lin[i] *= before / after;
          }
          return [toSrgb(lin[0]), toSrgb(lin[1]), toSrgb(lin[2])];
        },
        mask
      );
    }
    case 'clarity': {
      const amount = num(args, 'clarity', 0) / 100;
      const { width: w, height: h, data } = img;
      const luma = new Float64Array(w * h);
      for (let p = 0; p < w * h; p++)
        luma[p] = gammaLuma(data[p * 4], data[p * 4 + 1], data[p * 4 + 2]);
      const soft = blurPlane(luma, w, h, Math.max(w, h) / 60);
      let p = -1;
      return perPixel(
        img,
        (r, g, b) => {
          p++;
          const y = luma[p];
          const mid = 1 - Math.pow((y - 127.5) / 127.5, 2);
          const delta = (y - soft[p]) * amount * mid;
          return [r + delta, g + delta, b + delta];
        },
        mask
      );
    }
    default:
      throw new Error(`the reference has no adjustment "${String(args.type)}"`);
  }
}

// ── geometry ────────────────────────────────────────────────────────────────

export function crop(
  img: RgbaImage,
  x: number,
  y: number,
  width: number,
  height: number
): RgbaImage {
  if (
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > img.width ||
    y + height > img.height
  ) {
    throw new Error('crop rectangle is outside the image');
  }
  const out = blank(width, height);
  for (let row = 0; row < height; row++) {
    const s = ((y + row) * img.width + x) * 4;
    out.data.set(img.data.subarray(s, s + width * 4), row * width * 4);
  }
  return out;
}

/** Resize with bilinear sampling in linear light (no gamma darkening on downscale). */
export function resize(img: RgbaImage, width: number, height: number): RgbaImage {
  const out = blank(width, height);
  const sx = img.width / width;
  const sy = img.height / height;
  for (let y = 0; y < height; y++) {
    const fy = Math.min(img.height - 1, Math.max(0, (y + 0.5) * sy - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(img.height - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.min(img.width - 1, Math.max(0, (x + 0.5) * sx - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(img.width - 1, x0 + 1);
      const tx = fx - x0;
      const o = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) {
        const at = (xx: number, yy: number) => {
          const v = img.data[(yy * img.width + xx) * 4 + c];
          return c === 3 ? v / 255 : LINEAR_LUT[v];
        };
        const v =
          (at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) +
          (at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty;
        out.data[o + c] = c === 3 ? v * 255 : toSrgb(v);
      }
    }
  }
  return out;
}

/** Resize so the long edge is `edge` pixels, keeping the aspect ratio. */
export function resizeLongEdge(img: RgbaImage, edge: number): RgbaImage {
  const k = edge / Math.max(img.width, img.height);
  return resize(
    img,
    Math.max(1, Math.round(img.width * k)),
    Math.max(1, Math.round(img.height * k))
  );
}

export function rotate(img: RgbaImage, degrees: 90 | 180 | 270): RgbaImage {
  const quarter = degrees === 180 ? false : true;
  const w = quarter ? img.height : img.width;
  const h = quarter ? img.width : img.height;
  const out = blank(w, h);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      // Clockwise, like every editor's "rotate 90".
      const [nx, ny] =
        degrees === 90
          ? [img.height - 1 - y, x]
          : degrees === 180
            ? [img.width - 1 - x, img.height - 1 - y]
            : [y, img.width - 1 - x];
      out.data.set(
        img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4),
        (ny * w + nx) * 4
      );
    }
  }
  return out;
}

export function flip(img: RgbaImage, direction: 'horizontal' | 'vertical'): RgbaImage {
  const out = blank(img.width, img.height);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const sx = direction === 'horizontal' ? img.width - 1 - x : x;
      const sy = direction === 'vertical' ? img.height - 1 - y : y;
      out.data.set(
        img.data.subarray((sy * img.width + sx) * 4, (sy * img.width + sx) * 4 + 4),
        (y * img.width + x) * 4
      );
    }
  }
  return out;
}

// ── masks ───────────────────────────────────────────────────────────────────

/** A hard-edged rectangle selection, as a mask. */
export function rectMask(
  img: RgbaImage,
  x: number,
  y: number,
  width: number,
  height: number
): Mask {
  const m = new Float32Array(img.width * img.height);
  for (let yy = Math.max(0, y); yy < Math.min(img.height, y + height); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(img.width, x + width); xx++)
      m[yy * img.width + xx] = 1;
  }
  return m;
}

/** An ellipse selection inscribed in the rectangle, as a mask (pixel centers inside are selected). */
export function ellipseMask(
  img: RgbaImage,
  x: number,
  y: number,
  width: number,
  height: number
): Mask {
  const m = new Float32Array(img.width * img.height);
  const cx = x + width / 2;
  const cy = y + height / 2;
  for (let yy = 0; yy < img.height; yy++) {
    for (let xx = 0; xx < img.width; xx++) {
      const dx = (xx + 0.5 - cx) / (width / 2);
      const dy = (yy + 0.5 - cy) / (height / 2);
      if (dx * dx + dy * dy <= 1) m[yy * img.width + xx] = 1;
    }
  }
  return m;
}

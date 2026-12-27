/**
 * Where the sky is, for the segmenter: a few points well inside it. The segmenter cuts out
 * whatever its points are on, so all this has to find is smooth, sky-colored picture that reaches
 * the top of the photo. A pale wall or a studio backdrop up there passes too, so a caller shows
 * what was selected.
 */
import type { DecodedImage } from './runtime.js';

/** The picture is judged at this size, where leaves and wires blur away. */
const LOOK_PX = 128;
/** The neighbors of a smooth pixel differ by less than this in brightness, 0 to 255. */
const SMOOTH = 14;
/** A sky starts within this share of the height from the top. */
const TOP_BAND = 0.05;
/** A patch smaller than this share of the picture is a gap, not a sky. */
const SMALLEST = 0.004;
/** Points sit at least this share of the width apart, so they cover a gradient. */
const APART = 0.15;
/** Patches used, and points in the biggest one; the others get one point each. */
const PATCHES = 4;
const POINTS_IN_BIGGEST = 3;
/** Far enough inside a patch: more is no better. */
const DEEP = 12;

const luma = (d: ArrayLike<number>, p: number) => 0.3 * d[p] + 0.59 * d[p + 1] + 0.11 * d[p + 2];

/** The picture at LOOK_PX on its long side, each pixel the mean of what it covers. */
function shrink(img: DecodedImage): { width: number; height: number; data: Float32Array } {
  const k = Math.min(1, LOOK_PX / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * k));
  const height = Math.max(1, Math.round(img.height * k));
  const data = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * img.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * img.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * img.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * img.width) / width));
      const at = (y * width + x) * 3;
      for (let j = y0; j < y1; j++) {
        for (let i = x0; i < x1; i++) {
          const p = (j * img.width + i) * 4;
          for (let c = 0; c < 3; c++) data[at + c] += img.data[p + c];
        }
      }
      for (let c = 0; c < 3; c++) data[at + c] /= (y1 - y0) * (x1 - x0);
    }
  }
  return { width, height, data };
}

/**
 * Clearly blue, or bright and nearly gray, or the warm light of a low sun in the upper half. A
 * hillside in haze is a dull blue-gray, so neither of the first two takes it.
 */
function skyColored(r: number, g: number, b: number, light: number, upperHalf: boolean): boolean {
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  const blue = b - r >= 40 && b >= g * 0.98 && light > 35;
  const pale = spread < 28 && light > 115;
  const warm = upperHalf && r >= g && g >= b * 0.8 && light > 150;
  return blue || pale || warm;
}

/** Points inside the sky, in the picture's own pixels; none when nothing up there looks like one. */
export function skyPoints(img: DecodedImage): [number, number][] {
  const { width: w, height: h, data } = shrink(img);
  const sky = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = (y * w + x) * 3;
      const light = luma(data, p);
      const step = Math.max(
        ...[p - 3, p + 3, p - w * 3, p + w * 3].map((q) => Math.abs(luma(data, q) - light))
      );
      if (step < SMOOTH && skyColored(data[p], data[p + 1], data[p + 2], light, y < h / 2)) {
        sky[y * w + x] = 1;
      }
    }
  }

  const patchOf = new Int32Array(w * h).fill(-1);
  const patches: { id: number; top: number; size: number }[] = [];
  for (let start = 0; start < sky.length; start++) {
    if (!sky[start] || patchOf[start] >= 0) continue;
    const patch = { id: patches.length, top: h, size: 0 };
    const todo = [start];
    patchOf[start] = patch.id;
    while (todo.length) {
      const at = todo.pop()!;
      patch.size++;
      patch.top = Math.min(patch.top, Math.floor(at / w));
      // The picture's edge is never sky here, so a neighbor is never on another row's far side.
      for (const next of [at - 1, at + 1, at - w, at + w]) {
        if (sky[next] && patchOf[next] < 0) {
          patchOf[next] = patch.id;
          todo.push(next);
        }
      }
    }
    patches.push(patch);
  }

  const points: [number, number][] = [];
  const depth = (x: number, y: number, id: number) => {
    let v = 0;
    const inside = (at: number) => patchOf[at] === id;
    while (v < DEEP && x - v > 0 && x + v < w - 1 && y - v > 0 && y + v < h - 1) {
      const at = y * w + x;
      if (!(inside(at - v) && inside(at + v) && inside(at - v * w) && inside(at + v * w))) break;
      v++;
    }
    return v;
  };
  const skies = patches
    .filter((p) => p.top < h * TOP_BAND && p.size > w * h * SMALLEST)
    .sort((a, b) => b.size - a.size)
    .slice(0, PATCHES);
  skies.forEach((patch, i) => {
    for (let n = 0; n < (i === 0 ? POINTS_IN_BIGGEST : 1); n++) {
      let best: [number, number] | undefined;
      let deepest = 0;
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          if (patchOf[y * w + x] !== patch.id) continue;
          const d = depth(x, y, patch.id);
          if (d <= deepest) continue;
          if (points.some(([px, py]) => Math.hypot(px - x, py - y) < w * APART)) continue;
          deepest = d;
          best = [x, y];
        }
      }
      if (!best) break;
      points.push(best);
    }
  });
  return points.map(([x, y]) => [((x + 0.5) * img.width) / w, ((y + 0.5) * img.height) / h]);
}

/** A mask with less than this share of sky-colored picture in it is of something else. */
const MOSTLY = 0.5;

/** Whether what the segmenter took for the sky is mostly sky-colored: from a hazy hill it takes the hill. */
export function looksLikeSky(mask: Uint8Array, img: DecodedImage): boolean {
  let all = 0;
  let sky = 0;
  // A sample is plenty: some ten thousand pixels.
  const step = Math.max(1, Math.round(Math.sqrt(mask.length / 10_000)));
  for (let y = 0; y < img.height; y += step) {
    for (let x = 0; x < img.width; x += step) {
      if (!mask[y * img.width + x]) continue;
      const p = (y * img.width + x) * 4;
      const d = img.data;
      all++;
      if (skyColored(d[p], d[p + 1], d[p + 2], luma(d, p), y < img.height / 2)) sky++;
    }
  }
  return all > 0 && sky / all >= MOSTLY;
}

/** How far the segmenter's edge can be off around leaves and wires, as a share of the long side. */
const EDGE_BAND = 0.014;
/** How far out the sky's color is averaged, in bands: wide enough to see past a tree. */
const AROUND = 3;
/** Color distances, 0 to 441: closer to the sky than the first is sky, farther than the second is not. */
const SAME = 22;
const OTHER = 70;

/** Sums over any box in constant time. */
function summed(values: ArrayLike<number>, w: number, h: number): Float64Array {
  const s = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += values[y * w + x];
      s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1] + row;
    }
  }
  return s;
}

/**
 * Clears what is newly sky, bigger than a gap between leaves, and out of the sky's reach: a white
 * roof edge has a pale sky's color, but the roof's dark line lies between them.
 */
function dropApart(out: Uint8Array, mask: Uint8Array, w: number, h: number, gap: number): void {
  const seen = new Uint8Array(w * h);
  for (let start = 0; start < out.length; start++) {
    if (seen[start] || mask[start] || out[start] < 128) continue;
    const patch = [start];
    seen[start] = 1;
    let reached = false;
    for (let n = 0; n < patch.length; n++) {
      const at = patch[n];
      const x = at % w;
      for (const next of [
        x > 0 ? at - 1 : -1,
        x < w - 1 ? at + 1 : -1,
        at - w,
        at + w < out.length ? at + w : -1,
      ]) {
        if (next < 0 || out[next] < 128) continue;
        if (mask[next]) reached = true;
        else if (!seen[next]) {
          seen[next] = 1;
          patch.push(next);
        }
      }
    }
    if (!reached && patch.length > gap) for (const at of patch) out[at] = 0;
  }
}

/**
 * The sky's mask with its edge taken from the photo: near the segmenter's edge, a pixel is as much
 * sky as its color is like the sky around it. Away from that edge the segmenter's word stands.
 * `mask` is 0 or 1 in `img`'s own pixels; the answer is 0 to 255.
 */
export function refineSky(mask: Uint8Array, img: DecodedImage): Uint8Array {
  const { width: w, height: h, data } = img;
  const band = Math.max(2, Math.round(Math.max(w, h) * EDGE_BAND));
  const count = summed(mask, w, h);
  const box = (s: Float64Array, x: number, y: number, r: number) => {
    const [x0, x1] = [Math.max(0, x - r), Math.min(w, x + r + 1)];
    const [y0, y1] = [Math.max(0, y - r), Math.min(h, y + r + 1)];
    const at = (yy: number, xx: number) => s[yy * (w + 1) + xx];
    return { sum: at(y1, x1) - at(y0, x1) - at(y1, x0) + at(y0, x0), area: (x1 - x0) * (y1 - y0) };
  };
  // Surely sky: no edge within half a band.
  const core = new Uint8Array(w * h);
  const half = Math.ceil(band / 2);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!mask[y * w + x]) continue;
      const { sum, area } = box(count, x, y, half);
      if (sum === area) core[y * w + x] = 1;
    }
  }
  const cores = summed(core, w, h);
  const channels = [0, 1, 2].map((c) => {
    const v = new Float32Array(w * h);
    for (let i = 0; i < v.length; i++) if (core[i]) v[i] = data[i * 4 + c];
    return summed(v, w, h);
  });
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const near = box(count, x, y, band);
      if (near.sum === 0 || near.sum === near.area) {
        out[i] = mask[i] ? 255 : 0;
        continue;
      }
      const sky = box(cores, x, y, band * AROUND).sum;
      if (!sky) {
        out[i] = mask[i] ? 255 : 0;
        continue;
      }
      const off = Math.hypot(
        ...channels.map((s, c) => box(s, x, y, band * AROUND).sum / sky - data[i * 4 + c])
      );
      const t = Math.min(1, Math.max(0, (OTHER - off) / (OTHER - SAME)));
      out[i] = Math.round(255 * t * t * (3 - 2 * t));
    }
  }
  dropApart(out, mask, w, h, band * band);
  return out;
}

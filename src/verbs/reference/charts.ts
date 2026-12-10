/**
 * Test charts the conformance kit edits. Generated, not photographed, so there is no license or
 * privacy question and every run starts from identical pixels. Each one stresses something a
 * photo would: smooth tone (ramps), every hue at several saturations, skin-like and sky-like
 * colors, and fine detail for local-contrast ops.
 */
import { blank, type RgbaImage } from './image.js';

function put(img: RgbaImage, x: number, y: number, r: number, g: number, b: number): void {
  const o = (y * img.width + x) * 4;
  img.data[o] = r;
  img.data[o + 1] = g;
  img.data[o + 2] = b;
  img.data[o + 3] = 255;
}

function hsv(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/**
 * The tone-and-color chart, 512 x 384:
 * - top band: a 0-255 gray ramp, one value every 2 px;
 * - middle: 12 hues x 4 saturation steps, as patches;
 * - bottom-left: skin, foliage, sky and neutral patches at three brightnesses;
 * - bottom-right: a fine checker and a soft radial gradient for clarity and resampling.
 */
export function toneChart(): RgbaImage {
  const W = 512;
  const H = 384;
  const img = blank(W, H);
  for (let y = 0; y < 48; y++) for (let x = 0; x < W; x++) put(img, x, y, x >> 1, x >> 1, x >> 1);
  const pw = W / 12;
  const sats = [1, 0.7, 0.4, 0.15];
  for (let hi = 0; hi < 12; hi++) {
    for (let si = 0; si < 4; si++) {
      const [r, g, b] = hsv(hi * 30, sats[si], si % 2 === 0 ? 0.85 : 0.6);
      for (let y = 48 + si * 40; y < 88 + si * 40; y++) {
        for (let x = Math.round(hi * pw); x < Math.round((hi + 1) * pw); x++)
          put(img, x, y, r, g, b);
      }
    }
  }
  const memory: [number, number, number][] = [
    [224, 172, 138],
    [141, 85, 54],
    [86, 120, 54],
    [92, 142, 204],
    [128, 128, 128],
    [200, 200, 196],
  ];
  const levels = [1, 0.7, 0.4];
  for (let ci = 0; ci < memory.length; ci++) {
    for (let li = 0; li < 3; li++) {
      const [r, g, b] = memory[ci].map((c) => Math.round(c * levels[li]));
      for (let y = 208 + li * 58; y < 266 + li * 58 && y < H; y++) {
        for (let x = ci * 42; x < ci * 42 + 42; x++) put(img, x, y, r, g, b);
      }
    }
  }
  for (let y = 208; y < H; y++) {
    for (let x = 256; x < W; x++) {
      if (x < 384) {
        const v = ((x >> 2) + (y >> 2)) % 2 === 0 ? 40 : 215;
        put(img, x, y, v, v, v);
      } else {
        const dx = (x - 448) / 64;
        const dy = (y - 296) / 88;
        const t = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy));
        put(
          img,
          x,
          y,
          Math.round(30 + 200 * t),
          Math.round(50 + 150 * t),
          Math.round(90 + 120 * t)
        );
      }
    }
  }
  return img;
}

/** A small, asymmetric image for geometry ops: an arrow-like corner mark shows orientation. */
export function geometryChart(): RgbaImage {
  const W = 300;
  const H = 200;
  const img = blank(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++)
      put(img, x, y, Math.round((x / W) * 255), Math.round((y / H) * 255), 128);
  }
  for (let y = 10; y < 60; y++) for (let x = 10; x < 30; x++) put(img, x, y, 255, 255, 255);
  for (let y = 10; y < 30; y++) for (let x = 30; x < 80; x++) put(img, x, y, 0, 0, 0);
  return img;
}

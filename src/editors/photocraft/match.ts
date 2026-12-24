/**
 * match_layer in PhotoCraft: a pasted layer's color and tone pulled toward the pixels around or
 * below it, as one Curves adjustment layer clipped to it ("Match (<layer>)"), with the same
 * arithmetic as GIMP's match (a mean and spread transfer per channel, at a strength). Measured on
 * a throwaway duplicate: once with only the layer showing, once with it and what is above hidden.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import type { DecodedImage } from '../../detection/runtime.js';
import { exactComposite } from './image.js';
import { readActive } from './inspect.js';
import { findWorkLayer, flatten, layerState, type FoundLayer, type RawLayer } from './layers.js';
import { inThrowaway } from './look.js';
import { layer as adjustment, layers, masks, select, step, type Step } from './steps.js';

export const MATCH_DEFAULT_STRENGTH = 70;
export const MATCH_MIN_PIXELS = 500;
const GAIN_MIN = 0.5;
const GAIN_MAX = 2.0;
const FLAT_SD = 0.5;
const SURROUND_MIN = 16;
const SURROUND_MAX = 400;
/** PhotoCraft's Curves takes 2 to 19 points. */
const MAX_POINTS = 19;

export type MatchMode = 'both' | 'color' | 'tone';
export type MatchReference = 'surround' | 'below';

/** About 12% of the layer's longer side, 16-400 px. */
export function defaultSurround(width: number, height: number): number {
  return Math.max(SURROUND_MIN, Math.min(SURROUND_MAX, Math.round(0.12 * Math.max(width, height))));
}

export interface Transfer {
  gain: number;
  shift: number;
  meanAfter: number;
  sdAfter: number;
}

/**
 * The linear map moving the source's mean and spread toward the reference's, by `s` (0-1):
 * out = (in - muSrc) * gain + muSrc + shift. A flat source or reference keeps gain 1.
 */
export function matchTransfer(
  muSrc: number,
  sdSrc: number,
  muRef: number,
  sdRef: number,
  s: number
): Transfer {
  const ratio = sdSrc < FLAT_SD || sdRef < FLAT_SD ? 1 : sdRef / sdSrc;
  const gain = Math.max(GAIN_MIN, Math.min(GAIN_MAX, 1 + (ratio - 1) * s));
  const shift = (muRef - muSrc) * s;
  return { gain, shift, meanAfter: muSrc + shift, sdAfter: sdSrc * gain };
}

/**
 * The map as Curves points, clamped to 0-255. Unclamped it is its two endpoints; where it meets
 * the clamp, a point goes there and helpers along the sloped part keep the spline straight.
 */
export function matchCurvePoints(muSrc: number, gain: number, shift: number): number[][] {
  const yAt = (x: number) => gain * (x - muSrc) + muSrc + shift;
  const clamp = (y: number) => Math.max(0, Math.min(255, y));
  const [y0, y1] = [yAt(0), yAt(255)];
  const build = (stepPx: number) => {
    const xs = new Set([0, 255]);
    if (y0 < 0 || y1 > 255) {
      const low = y0 >= 0 ? 0 : muSrc - (muSrc + shift) / gain;
      const high = y1 <= 255 ? 255 : muSrc + (255 - muSrc - shift) / gain;
      for (const k of [low, high]) if (k > stepPx / 4 && k < 255 - stepPx / 4) xs.add(k);
      for (let x = stepPx * (Math.floor(low / stepPx) + 1); x < 255; x += stepPx) {
        if (x > low + stepPx / 4 && x < high - stepPx / 4 && x > stepPx / 4) xs.add(x);
      }
    }
    return [...xs]
      .sort((a, b) => a - b)
      .map((x) => [Math.round(x * 100) / 100, Math.round(clamp(yAt(x)) * 100) / 100]);
  };
  let stepPx = 16;
  let points = build(stepPx);
  while (points.length > MAX_POINTS) points = build((stepPx += 4));
  return points;
}

type Channel = 'red' | 'green' | 'blue' | 'value';

/** Mean and spread of a channel over the pixels `take` keeps; and how many it kept. */
export function channelStats(
  img: DecodedImage,
  take: (i: number) => boolean,
  channel: Channel
): { mean: number; sd: number; n: number } {
  let n = 0,
    sum = 0,
    sq = 0;
  const d = img.data;
  const at = { red: 0, green: 1, blue: 2 } as const;
  for (let i = 0, p = 0; i < img.width * img.height; i++, p += 4) {
    if (!take(i)) continue;
    const v = channel === 'value' ? Math.max(d[p], d[p + 1], d[p + 2]) : d[p + at[channel]];
    n++;
    sum += v;
    sq += v * v;
  }
  const mean = n ? sum / n : 0;
  return { mean, sd: n ? Math.sqrt(Math.max(0, sq / n - mean * mean)) : 0, n };
}

/**
 * The pixels within `radius` of `inside` and not in it: a ring around it. Distances by a two-pass
 * chamfer (1 and 1.4), close to round.
 */
export function ringAround(
  inside: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const far = 1e9;
  const dist = new Float32Array(width * height);
  for (let i = 0; i < dist.length; i++) dist[i] = inside[i] ? 0 : far;
  const D = 1.4;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let v = dist[i];
      if (x > 0) v = Math.min(v, dist[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, dist[i - width] + 1);
        if (x > 0) v = Math.min(v, dist[i - width - 1] + D);
        if (x < width - 1) v = Math.min(v, dist[i - width + 1] + D);
      }
      dist[i] = v;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      let v = dist[i];
      if (x < width - 1) v = Math.min(v, dist[i + 1] + 1);
      if (y < height - 1) {
        v = Math.min(v, dist[i + width] + 1);
        if (x < width - 1) v = Math.min(v, dist[i + width + 1] + D);
        if (x > 0) v = Math.min(v, dist[i + width - 1] + D);
      }
      dist[i] = v;
    }
  }
  const ring = new Uint8Array(width * height);
  for (let i = 0; i < ring.length; i++) ring[i] = !inside[i] && dist[i] <= radius ? 1 : 0;
  return ring;
}

export interface MatchRequest {
  layer?: string;
  reference: MatchReference;
  match: MatchMode;
  /** 0-100. */
  strength: number;
  surroundPx?: number;
  edgeContractPx: number;
  edgeFeatherPx: number;
}

export interface ChannelMatch {
  before: { mean: number; std: number };
  after: { mean: number; std: number };
  reference: { mean: number; std: number };
  gain: number;
}

export interface Matched {
  layer: string;
  curves: string;
  replaced: boolean;
  surroundPx: number | null;
  measured: { layer_pixels: number; reference_pixels: number };
  channels: Record<string, ChannelMatch>;
  edge: { contract_px: number; feather_px: number } | null;
}

const matchName = (l: FoundLayer) => `Match (${l.name})`;

/** The layer's own pixels and what it is matched to, from a throwaway duplicate. */
async function measure(
  pc: PhotoCraftBackend,
  index: number,
  target: FoundLayer,
  all: FoundLayer[]
): Promise<{ source: DecodedImage; reference: DecodedImage }> {
  const pos = all.findIndex((l) => l.id === target.id);
  return inThrowaway(
    pc,
    index,
    () => pc.command('image.duplicate', { name: 'Editmamei match' }),
    async () => {
      // The duplicate's layers walk in the same order; its ids are its own.
      const copy = flatten((await readActive(pc)).layers as RawLayer[] | undefined);
      const t = copy[pos];
      if (!t || t.name !== target.name) {
        throw new PhotoCraftError('The working copy did not match the layers.', 'command_failed');
      }
      const ancestors = new Set<number>();
      for (let p = t.parent; p !== null; p = copy.find((l) => l.id === p)?.parent ?? null) {
        ancestors.add(p);
      }
      const others = copy.filter((l) => l.id !== t.id && !ancestors.has(l.id) && l.visible);
      const ids = (ls: FoundLayer[]) => ls.map((l) => l.id);
      if (others.length) {
        await pc.command('layer.setProps', { layers: ids(others), visible: false });
      }
      for (const a of ancestors) await pc.command('layer.setProps', { layer: a, visible: true });
      await pc.command('layer.setProps', {
        layer: t.id,
        visible: true,
        opacity: 1,
        blend: 'Normal',
      });
      const source = await exactComposite(pc);
      // The reference: everything below the layer, as it shows.
      const below = others.filter((l) => copy.indexOf(l) > pos);
      if (!below.some((l) => !l.group)) {
        throw new PhotoCraftError(
          'There are no visible layers below this layer to match against.',
          'bad_input'
        );
      }
      await pc.command('layer.setProps', { layer: t.id, visible: false });
      await pc.command('layer.setProps', { layers: ids(below), visible: true });
      return { source, reference: await exactComposite(pc) };
    }
  );
}

export async function matchLayer(
  pc: PhotoCraftBackend,
  index: number,
  r: MatchRequest
): Promise<Matched> {
  const target = await findWorkLayer(pc, index, r.layer);
  if (target.group) {
    throw new PhotoCraftError(
      `${target.name} is a group: it has no pixels of its own; match a layer inside it.`,
      'bad_input'
    );
  }
  if (target.kind === 'Type') {
    throw new PhotoCraftError(
      `${target.name} is a text layer: layer op=rasterize it first.`,
      'bad_input'
    );
  }
  const state = await layerState(pc);
  if (state.hasSelection) {
    throw new PhotoCraftError(
      'match_layer changes the whole layer and a selection is current: select op=none first.',
      'bad_input'
    );
  }
  const b = target.bounds;
  if (!b || b[2] <= 0 || b[3] <= 0) {
    throw new PhotoCraftError(`${target.name} has no pixels to match.`, 'bad_input');
  }
  const surround = r.surroundPx ?? defaultSurround(b[2], b[3]);
  const { source, reference } = await measure(pc, index, target, state.all);
  const w = source.width;
  const visible = new Uint8Array(w * source.height);
  for (let i = 0; i < visible.length; i++) visible[i] = source.data[i * 4 + 3] >= 128 ? 1 : 0;
  let refArea: Uint8Array;
  if (r.reference === 'surround') {
    refArea = ringAround(visible, w, source.height, surround);
  } else {
    refArea = new Uint8Array(visible.length);
    for (let y = Math.max(0, b[1]); y < Math.min(source.height, b[1] + b[3]); y++) {
      for (let x = Math.max(0, b[0]); x < Math.min(w, b[0] + b[2]); x++) refArea[y * w + x] = 1;
    }
  }
  const channels: Channel[] = r.match === 'tone' ? ['value'] : ['red', 'green', 'blue'];
  const s = r.strength / 100;
  const out: Record<string, ChannelMatch> = {};
  const curves: Record<string, number[][]> = {};
  let layerPixels = Infinity,
    refPixels = Infinity;
  for (const c of channels) {
    const src = channelStats(source, (i) => visible[i] === 1, c);
    const ref = channelStats(reference, (i) => refArea[i] === 1, c);
    layerPixels = Math.min(layerPixels, src.n);
    refPixels = Math.min(refPixels, ref.n);
    const t = matchTransfer(src.mean, src.sd, ref.mean, ref.sd, s);
    curves[c === 'value' ? 'points' : c] = matchCurvePoints(src.mean, t.gain, t.shift);
    const two = (v: number) => Math.round(v * 100) / 100;
    out[c] = {
      before: { mean: two(src.mean), std: two(src.sd) },
      after: { mean: two(t.meanAfter), std: two(t.sdAfter) },
      reference: { mean: two(ref.mean), std: two(ref.sd) },
      gain: Math.round(t.gain * 1000) / 1000,
    };
  }
  if (layerPixels < MATCH_MIN_PIXELS) {
    throw new PhotoCraftError(
      `The layer has only ${layerPixels} visible pixels to measure (need at least ${MATCH_MIN_PIXELS}).`,
      'bad_input'
    );
  }
  if (refPixels < MATCH_MIN_PIXELS) {
    throw new PhotoCraftError(
      `Only ${refPixels} reference pixels were found around the layer (need at least ${MATCH_MIN_PIXELS}); ` +
        "raise surround_px or use reference 'below'.",
      'bad_input'
    );
  }
  const name = matchName(target);
  const previous = state.all.find((l) => l.name === name && l.adjustment !== undefined);
  const edge = r.edgeContractPx > 0 || r.edgeFeatherPx > 0;
  const steps: Step[] = [
    ...(previous ? [layers.remove(previous.id)] : []),
    layers.target(target.id),
    adjustment.newAdjustment('curves', curves, { name, clipToPrevious: true }),
  ];
  if (edge) {
    steps.push(
      select.layerPixels(target.id),
      ...(target.hasMask
        ? [
            step('select.loadSelection', {
              layer: target.id,
              channel: 'mask',
              operation: 'intersect',
            }),
          ]
        : []),
      ...(r.edgeContractPx > 0 ? [select.modify('contract', r.edgeContractPx, false)] : []),
      ...(r.edgeFeatherPx > 0 ? [select.featherAt(r.edgeFeatherPx, false)] : []),
      ...(target.hasMask ? [masks.remove(target.id)] : []),
      // Making the mask uses the selection up, as Photoshop's does.
      masks.create(target.id, 'revealSelection')
    );
  }
  await pc.run('Match layer', steps);
  return {
    layer: target.name,
    curves: name,
    replaced: previous !== undefined,
    surroundPx: r.reference === 'surround' ? surround : null,
    measured: { layer_pixels: layerPixels, reference_pixels: refPixels },
    channels: out,
    edge: edge ? { contract_px: r.edgeContractPx, feather_px: r.edgeFeatherPx } : null,
  };
}

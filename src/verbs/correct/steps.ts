/**
 * What a call asked for, done another way where an editor can't do it as asked (needs.ts, fix
 * `step`). Each returns true when it changed the call. A step without an entry here is refused, as
 * is one whose document can't be read.
 */
import type { Unmet } from '../needs.js';
import type { VerbSpec } from '../types.js';
import { withPathSelected } from './aside.js';
import { freeName, pictureUnder, type DocReader } from './read.js';
import { without, type Args, type SideCall, type Work } from './work.js';

type Point = readonly [number, number];
type Step = (w: Work, read: DocReader, broken: Unmet) => Promise<boolean> | boolean;

const INVERT: SideCall = { verb: 'select', op: 'invert', args: {} };
/** The selection inverted for the call, and put back after it. */
const INVERTED: SideCall = { ...INVERT, undo: INVERT };

/** The fields of a new adjustment that place it: a second one beside it takes the same. */
const placing = (a: Args): Args =>
  Object.fromEntries(
    ['layer', 'mask_from_selection'].filter((k) => a[k] !== undefined).map((k) => [k, a[k]])
  );

const round = (n: number, by = 1): number => Math.round(n * by) / by;

/** from and to for a fade across the whole photo, or the part of it the fade form names. */
async function fadeAsPoints(w: Work, read: DocReader): Promise<boolean> {
  const size = await read.size();
  if (!size) return false;
  const side = String(w.args.fade_to ?? 'bottom');
  const across = side === 'left' || side === 'right';
  const span = across ? size.width : size.height;
  const back = side === 'left' || side === 'top';
  const at = (share: number): Point => {
    const v = Math.round((back ? 1 - share : share) * span);
    return across ? [v, 0] : [0, v];
  };
  // Which way it fades is fade_to's to say, so the smaller share is always the start.
  const [start, end] = [Number(w.args.fade_start ?? 0), Number(w.args.fade_end ?? 1)];
  if (start === end) return false;
  const from = at(Math.min(start, end));
  const to = at(Math.max(start, end));
  w.replace(
    { ...without(w.args, ['fade_to', 'fade_start', 'fade_end', 'fade_extent']), from, to },
    `from ${JSON.stringify(from)} to ${JSON.stringify(to)} (the fade to the ${side} of the photo)`
  );
  return true;
}

/** Photoshop places a gradient by its angle, length and offset from the middle. */
async function gradientByAngle(w: Work, read: DocReader): Promise<boolean> {
  const { start, end, center, radius_px } = w.args as {
    start?: Point;
    end?: Point;
    center?: Point;
    radius_px?: number;
  };
  const size = await read.size();
  if (!size) return false;
  const share = (p: Point): Point => [
    round(((p[0] - size.width / 2) / size.width) * 100, 10),
    round(((p[1] - size.height / 2) / size.height) * 100, 10),
  ];
  let to: Args;
  if (start && end) {
    const [dx, dy] = [end[0] - start[0], end[1] - start[1]];
    const length = Math.hypot(dx, dy);
    if (!length) return false;
    const angle = Math.atan2(-dy, dx);
    const full = Math.abs(size.width * Math.cos(angle)) + Math.abs(size.height * Math.sin(angle));
    to = {
      style: 'linear',
      angle_degrees: round((angle * 180) / Math.PI, 10),
      scale_percent: Math.min(150, Math.max(10, Math.round((length / full) * 100))),
      offset_percent: share([(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]),
    };
  } else if (center && radius_px) {
    to = {
      style: 'radial',
      angle_degrees: 90,
      scale_percent: Math.min(150, Math.max(10, Math.round((radius_px / (size.height / 2)) * 100))),
      offset_percent: share(center),
    };
  } else return false;
  w.replace(
    { ...without(w.args, ['start', 'end', 'center', 'radius_px']), ...to },
    `placed by angle_degrees ${String(to.angle_degrees)}, scale_percent ${String(to.scale_percent)} and offset_percent ${JSON.stringify(to.offset_percent)}`
  );
  return true;
}

const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** One list of stops with both colors and opacities, from two lists. */
export function mergedStops(
  stops: readonly { color: string; at: number }[],
  opacity: readonly { at: number; opacity: number }[]
): Args[] {
  const between = (list: readonly { at: number; v: number[] }[], at: number): number[] => {
    const next = list.findIndex((s) => s.at >= at);
    if (next === -1) return list.at(-1)!.v;
    const b = list[next]!;
    const a = list[next - 1];
    if (!a || b.at === a.at) return b.v;
    const t = (at - a.at) / (b.at - a.at);
    return b.v.map((v, i) => a.v[i]! + (v - a.v[i]!) * t);
  };
  const colors = stops.map((s) => ({ at: s.at, v: channels(s.color) }));
  const alphas = opacity.map((s) => ({ at: s.at, v: [s.opacity] }));
  const ats = [...new Set([...stops, ...opacity].map((s) => s.at))].sort((a, b) => a - b);
  return ats.map((at) => ({
    color: `#${between(colors, at)
      .map((c) => Math.round(c).toString(16).padStart(2, '0'))
      .join('')}`,
    at,
    opacity: round(between(alphas, at)[0]!, 10),
  }));
}

/**
 * An effect on a copy of its layer, at an opacity: what an effect that can't fade does instead.
 * The copy gets a name nothing else has, so what is deleted if the effect fails is the copy.
 * An adjustment has no pixels to copy: the picture under it is the layer meant.
 */
async function onCopy(w: Work, read: DocReader): Promise<boolean> {
  if (w.args.edit !== undefined) return false;
  const layers = await read.layers();
  if (!layers) return false;
  const named = w.args.layer ?? (await read.active());
  const under = pictureUnder(named, layers);
  const layer = under ?? w.args.layer;
  const of = under ?? named;
  const copy = freeName(
    typeof of === 'string' ? `${of} copy` : 'Effect copy',
    layers.map((l) => l.name)
  );
  const { opacity } = w.args;
  w.before.push({
    verb: 'layer',
    op: 'duplicate',
    args: { ...(layer === undefined ? {} : { layer }), name: copy },
    undo: { verb: 'layer', op: 'delete', args: { layer: copy }, onlyIfFailed: true },
  });
  const faded = opacity !== undefined && opacity !== 100;
  if (faded) {
    w.after.push({
      verb: 'layer',
      op: 'set',
      args: { layer: copy, opacity },
      told: {
        done: `opacity ${String(opacity)} set on the copy`,
        lost: `opacity ${String(opacity)} (the copy is at 100)`,
      },
    });
  }
  w.replace(
    { ...without(w.args, ['on_copy', 'opacity']), layer: copy },
    `the effect went on a copy of ${under === undefined ? 'the layer' : under}, "${copy}"`
  );
  return true;
}

/** Steps by verb, op ("*": any) and the field that broke the rule. */
const STEPS: Readonly<Record<string, Step>> = {
  'layer group layers': (w) => {
    w.set('layers', [...new Set(w.args.layers as string[])], 'each layer once');
    return true;
  },
  'layer_mask gradient from': fadeAsPoints,
  'layer_mask gradient fade_to': fadeAsPoints,
  'layer_mask gradient fade_start': fadeAsPoints,
  'layer_mask gradient fade_end': fadeAsPoints,
  'layer_mask gradient fade_extent': fadeAsPoints,
  'layer_mask create kind': (w) => w.leaveOut(['kind'], 'this editor makes a pixel mask'),
  'layer_mask create source': async (w, read) => {
    if (w.args.source !== 'path' || !(await withPathSelected(w, read))) return false;
    w.set('source', 'selection', 'the path as a selection');
    return true;
  },
  'retouch heal offset_px': (w) => {
    const points = w.args.points as Point[] | undefined;
    if (!points?.length) return false;
    const radius_px = Math.max(1, Number(w.args.size_px ?? 24) / 2);
    const same = ['layer', 'in_place', 'document', 'editor'];
    const used = [...same, 'op', 'points', 'size_px', 'offset_px'];
    w.leaveOut(
      Object.keys(w.args).filter((k) => !used.includes(k)),
      'spot_heal has no such setting'
    );
    const kept = Object.fromEntries(
      same.filter((k) => w.args[k] !== undefined).map((k) => [k, w.args[k]])
    );
    w.replace(
      { ...kept, op: 'spot_heal', spots: points.map(([x, y]) => ({ x, y, radius_px })) },
      'healed with spot_heal at those points (heal needs offset_px, where the clean pixels are)'
    );
    return true;
  },
  // subtracting everything outside a shape keeps what is inside it, and the other way round.
  'select * invert': (w) => {
    const how = String(w.args.combine);
    if (how === 'subtract' || how === 'intersect') {
      const combine = how === 'subtract' ? 'intersect' : 'subtract';
      w.replace(
        { ...without(w.args, ['invert']), combine },
        `invert with combine ${how} done as combine ${combine}, which is the same`
      );
      return true;
    }
    if (how !== 'add') return false;
    w.before.push(INVERTED);
    w.replace(
      { ...without(w.args, ['invert']), combine: 'intersect' },
      'everything outside the shape added to the selection'
    );
    return true;
  },
  'select magic_wand contiguous': async (w, read) => {
    const point = w.args.point as Point | undefined;
    const color = point && (await read.colorAt(point));
    if (!color) return false;
    const fuzziness = Math.min(200, Number(w.args.tolerance ?? 32));
    w.replace(
      {
        ...without(w.args, ['point', 'contiguous', 'tolerance', 'anti_alias', 'sample_all_layers']),
        mode: 'color_range',
        color,
        fuzziness,
      },
      `selected with color_range ${color}, the color at that point`
    );
    return true;
  },
  'add_adjustment * invert_mask': async (w, read) => {
    if (w.args.invert_mask !== true || !(await read.selection())?.has) return false;
    w.before.push(INVERTED);
    w.replace(without(w.args, ['invert_mask']), 'the selection was inverted for this');
    return true;
  },
  'add_adjustment exposure gamma': (w) => {
    const gamma = Number(w.args.gamma);
    if (w.args.edit !== undefined || !(gamma > 0)) return false;
    // As far as a levels gamma goes.
    const same = Math.min(9.99, Math.max(0.1, round(1 / gamma, 100)));
    if (w.args.exposure === undefined && w.args.offset === undefined) {
      const args = { ...without(w.args, ['type']), type: 'levels', gamma: same };
      w.replace(args, `gamma done by a levels adjustment, where the same is gamma ${same}`);
      return true;
    }
    w.later(without(w.args, ['gamma']), {
      verb: 'add_adjustment',
      op: 'levels',
      args: { ...placing(w.args), gamma: same },
      told: {
        done: `gamma done by a levels adjustment after it, where the same is gamma ${same}`,
        lost: `gamma ${gamma}`,
      },
    });
    return true;
  },
  'add_effect * opacity': onCopy,
  'add_effect * on_copy': onCopy,
  'fill gradient_layer start': gradientByAngle,
  'fill gradient_layer end': gradientByAngle,
  'fill gradient_layer center': gradientByAngle,
  'fill gradient_layer radius_px': gradientByAngle,
  'fill gradient_layer opacity_stops': (w) => {
    const { stops, opacity_stops } = w.args as {
      stops?: { color: string; at: number; opacity?: number }[];
      opacity_stops?: { at: number; opacity: number }[];
    };
    if (!stops?.length || !opacity_stops?.length) return false;
    if (stops.some((s) => s.opacity !== undefined))
      return w.drop(['opacity_stops'], 'the stops have theirs');
    w.replace(
      { ...without(w.args, ['opacity_stops']), stops: mergedStops(stops, opacity_stops) },
      'opacity_stops put on the color stops'
    );
    return true;
  },
  // The file's name is the person's own, so this ends as a call to send (guard.ts).
  'export_photo default .ext': (w) => {
    const name = String(w.args.file_path);
    const type = w.args.quality === undefined || w.args.transparent === true ? 'png' : 'jpg';
    w.set('file_path', name.replace(/\.[^./\\]*$/, `.${type}`), 'a type this editor writes');
    return true;
  },
  'transform_image rotate expand': async (w, read) => {
    const size = await read.size();
    if (!size) return false;
    w.later(without(w.args, ['expand']), {
      verb: 'crop',
      op: 'default',
      args: async (_r, now) => {
        const big = await now.size();
        if (!big) return undefined;
        const width = Math.min(size.width, big.width);
        const height = Math.min(size.height, big.height);
        return {
          region: {
            x: Math.round((big.width - width) / 2),
            y: Math.round((big.height - height) / 2),
            width,
            height,
          },
        };
      },
      told: {
        done: 'cropped back to the first size after the turn',
        lost: 'expand false (the photo is larger after the turn)',
      },
    });
    return true;
  },
};

/** Steps that only rewrite the call's own fields, so they need no document. */
const READS_NOTHING = new Set([
  'export_photo default .ext',
  'fill gradient_layer opacity_stops',
  'layer group layers',
]);

export const readsNothing = (verb: VerbSpec, op: string, broken: Unmet): boolean =>
  broken.fields.some((f) => READS_NOTHING.has(`${verb.name} ${op} ${f}`));

/**
 * Does what a step says, if the editor can run everything it comes down to. `read` may be absent
 * for a step that reads nothing.
 */
export async function step(
  verb: VerbSpec,
  op: string,
  broken: Unmet,
  w: Work,
  read: DocReader | undefined
): Promise<boolean> {
  for (const f of broken.fields) {
    const own = STEPS[`${verb.name} ${op} ${f}`] ?? STEPS[`${verb.name} * ${f}`];
    if (!own) continue;
    const back = w.mark();
    const { args } = w;
    const first = w.before.length + w.after.length;
    if (!(await own(w, read!, broken))) return false;
    const now = verb.opField ? String(w.args[verb.opField]) : 'default';
    const runs = [
      { verb: verb.name, op: now },
      ...w.before.flatMap((s) => [s, ...(s.undo ? [s.undo] : [])]),
      ...w.after,
    ];
    if (!read || runs.every((s) => read.can(s.verb, s.op))) {
      if (w.before.length + w.after.length > first) w.asked ??= args;
      return true;
    }
    back();
    return false;
  }
  return false;
}

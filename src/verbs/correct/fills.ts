/** The values a call left out, found the way each rule says (needs.ts, Filler). */
import type { Filler } from '../needs.js';
import type { Schema } from '../schema-check.js';
import type { VerbSpec } from '../types.js';
import { freeName, type DocReader } from './read.js';
import type { Args } from './work.js';

/** A size that looks the same on every photo: a share of its long edge, 1 over this. */
const PHOTO_SHARE: Record<string, number> = {
  'add_effect gaussian_blur': 400,
  'add_effect box_blur': 400,
  'add_effect lens_blur': 200,
  'add_effect high_pass': 1000,
  'add_effect median': 2500,
  'add_effect dust_and_scratches': 2500,
  'add_effect sharpen': 2500,
  'add_effect motion_blur': 100,
  paint: 60,
};

/** The same for a selection: a share of its short side. */
const SELECTION_SHARE: Record<string, number> = {
  feather: 30,
  expand: 100,
  contract: 100,
  border: 100,
  smooth: 100,
};

/** Names for what a call makes, when it gives none. */
const NEW_NAME: Record<string, string> = {
  layer: 'Group',
  path: 'Path',
  saved_selection: 'Selection',
};

export interface Found {
  value: unknown;
  why: string;
}

function sized(value: number, s: Schema | undefined): number {
  const lo = Math.max(s?.minimum ?? 0, 0.3);
  const v = Math.min(Math.max(value, lo), s?.maximum ?? Infinity);
  const whole = [s?.type ?? []].flat().includes('integer') || v >= 10;
  return whole ? Math.max(Math.round(v), 1) : Math.round(v * 10) / 10;
}

const only = <T>(xs: readonly T[] | undefined): T | undefined =>
  xs?.length === 1 ? xs[0] : undefined;

/** Luminance ranges by the bounds given: an upper one alone means the dark part. */
function rangeOf(a: Args): string | undefined {
  const lower = a.lower_limit !== undefined;
  const upper = a.upper_limit !== undefined;
  if (lower && upper) return 'midtones';
  if (lower) return 'highlights';
  return upper ? 'shadows' : undefined;
}

export async function find(
  verb: VerbSpec,
  op: string,
  field: string,
  from: Filler,
  args: Args,
  read: DocReader
): Promise<Found | undefined> {
  const s = (verb.input.properties as Record<string, Schema>)[field];
  const got = (value: unknown, why: string): Found | undefined =>
    value === undefined ? undefined : { value, why: `was missing; ${why}` };
  const key = `${verb.name} ${op}`;
  switch (from) {
    case 'photo_size': {
      const size = await read.size();
      const share = PHOTO_SHARE[key] ?? PHOTO_SHARE[verb.name];
      if (!size || !share) return undefined;
      return got(sized(Math.max(size.width, size.height) / share, s), 'from the size of the photo');
    }
    case 'selection_size': {
      const selected = await read.selection();
      if (!selected?.has) return undefined;
      const area = selected.box ?? (await read.size());
      const share = SELECTION_SHARE[op];
      if (!area || !share) return undefined;
      const px = Math.max(1, Math.min(area.width, area.height) / share);
      return got(Math.min(sized(px, s), 200), 'from the size of the selection');
    }
    case 'newest':
      return field === 'checkpoint_id'
        ? got((await read.checkpoints())?.at(-1), 'the newest checkpoint')
        : undefined;
    case 'free_name': {
      const base = NEW_NAME[verb.name];
      if (!base) return undefined;
      const taken =
        verb.name === 'saved_selection'
          ? await read.savedSelections()
          : verb.name === 'path'
            ? await read.paths()
            : (await read.layers())?.map((l) => l.name);
      return taken && got(freeName(base, taken), 'a name nothing here has');
    }
    case 'measured': {
      if (key === 'add_adjustment threshold') {
        const m = await read.median();
        return m === undefined
          ? undefined
          : got(Math.min(Math.max(Math.round(m), 1), 255), 'the middle brightness of the photo');
      }
      const p = args.point;
      if (key === 'select color_range' && Array.isArray(p) && p.length === 2) {
        return got(await read.colorAt(p as [number, number]), 'the color at that point');
      }
      return undefined;
    }
    case 'other_fields': {
      if (key === 'layer reorder' && args.relative_to !== undefined) {
        return got('above', 'above the layer it names');
      }
      if (key === 'select luminance_range') return got(rangeOf(args), 'from the limits given');
      const b = args.region as { x: number; y: number; width: number; height: number } | undefined;
      if (key === 'select magic_wand' && b?.width && b.height) {
        const mid = [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)];
        return got(mid, 'the middle of the area');
      }
      return undefined;
    }
    case 'unchanged': {
      const size = await read.size();
      if (args.width === undefined && args.height === undefined) return undefined;
      return size && got(size[field as 'width'], 'as it is');
    }
    case 'completes':
      if (field === 'handles') {
        const [points, handles] = [args.points, args.handles] as (unknown[] | undefined)[];
        if (!points || !handles || handles.length > points.length) return undefined;
        const rest = Array.from({ length: points.length - handles.length }, () => ({}));
        return { value: [...handles, ...rest], why: 'the points without one are sharp corners' };
      }
      if (field === 'size_px') {
        const box = args.box as { height?: number } | undefined;
        const most = Math.min(box?.height ?? 0, s?.maximum ?? Infinity);
        return got(most || undefined, 'the most the box can hold');
      }
      if (field === 'box') {
        const size = await read.size();
        const at = args.at as [number, number] | undefined;
        const box = args.box as { width?: number; height?: number } | undefined;
        if (!size || !Array.isArray(at)) return undefined;
        const width = box?.width ?? Math.round(size.width - at[0]);
        const height = box?.height ?? Math.round(size.height - at[1]);
        if (width <= 0 || height <= 0) return undefined;
        return { value: { width, height }, why: 'to the edge of the photo' };
      }
      if (verb.name !== 'new_canvas') return undefined;
      if (args.width === undefined && args.height === undefined) {
        return got(field === 'width' ? 1080 : 1350, 'a portrait post');
      }
      return got(args.width ?? args.height, 'a square');
    case 'only_one': {
      if (field === 'filter_id') {
        return got(only(await read.filters(args.layer)), 'the only effect');
      }
      if (field === 'style') return got(only(await read.styles(args.layer)), 'the only style');
      if (field === 'path') return got(only(await read.paths()), 'the only path');
      if (verb.name === 'saved_selection' || /^selection_name/.test(field)) {
        return got(only(await read.savedSelections()), 'the only saved selection');
      }
      const layers = await read.layers();
      const group = field === 'group' || op === 'ungroup';
      const fits = layers?.filter((l) =>
        group ? l.kind === 'group' : op === 'layer_pixels' ? l.kind === 'pixel' : l.kind !== 'group'
      );
      return got(only(fits)?.name, group ? 'the only group' : 'the only layer');
    }
    case 'current':
    case 'file_name':
      return undefined;
  }
}

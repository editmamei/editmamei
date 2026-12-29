/**
 * What must be true of the photo (needs.ts, kind `photo`), looked at only after an editor refused
 * a call. The document says which one is not, never the wording of the refusal; the call is then
 * put right and run once more.
 */
import { applies, type PhotoState, type VerbNeeds } from '../needs.js';
import type { EditorId, VerbSpec } from '../types.js';
import { withoutSelection } from './aside.js';
import { opIsGuarded } from './guard.js';
import { freeName, pictureUnder, type Box, type DocReader, type LayerRead } from './read.js';
import { without, type Work } from './work.js';

const loose = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
    .trim();

/** What Photoshop and PhotoCraft call the Background once an edit has made it a normal layer. */
const WAS_BACKGROUND = 'Layer 0';

/** Where PhotoCraft cuts the name it gives a text layer from its words. */
const NAME_CUT = 40;

/**
 * The one name that differs only in case, spaces or accents, when `name` itself isn't there; the
 * start of its words, for a text named by all of them; for the Background, the layer it has become.
 */
function meant(
  name: unknown,
  names: readonly string[],
  texts: readonly string[]
): string | undefined {
  if (typeof name !== 'string' || names.includes(name)) return undefined;
  const same = [...new Set(names)].filter((n) => loose(n) === loose(name));
  if (same.length === 1) return same[0];
  if (name.length > NAME_CUT && !/ copy( \d+)?$/.test(name)) {
    const start = texts.filter((n) => n === name.slice(0, NAME_CUT).trimEnd());
    if (start.length === 1) return start[0];
  }
  const was = loose(name) === 'background' && names.filter((n) => n === WAS_BACKGROUND);
  return was && was.length === 1 ? WAS_BACKGROUND : undefined;
}

function cut(box: Box, size: { width: number; height: number }): Box | undefined {
  const x = Math.max(0, Math.round(box.x));
  const y = Math.max(0, Math.round(box.y));
  const width = Math.min(size.width, Math.round(box.x + box.width)) - x;
  const height = Math.min(size.height, Math.round(box.y + box.height)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

const isBox = (v: unknown): v is Box =>
  typeof v === 'object' && v !== null && 'x' in v && 'width' in v && 'height' in v;

function ratioOf(aspect: unknown): number | undefined {
  if (typeof aspect === 'number') return aspect > 0 ? aspect : undefined;
  const [w, h = 1] = String(aspect).split(/[:/x]/).map(Number);
  const r = w! / h;
  return Number.isFinite(r) && r > 0 ? r : undefined;
}

/** The box around all of them. */
function around(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x, y, width: right - x, height: bottom - y };
}

/** How much of `a` lies in `b`, in square pixels. */
function shared(a: Box, b: Box): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return Math.max(0, width) * Math.max(0, height);
}

/** The largest frame of a shape inside the photo, as near the middle of `keep` as it goes. */
export function frameAround(
  keep: Box,
  ratio: number,
  size: { width: number; height: number }
): Box {
  const width = Math.floor(Math.min(size.width, size.height * ratio));
  const height = Math.floor(Math.min(size.height, size.width / ratio));
  const at = (mid: number, span: number, max: number) =>
    Math.round(Math.min(Math.max(mid - span / 2, 0), max - span));
  return {
    x: at(keep.x + keep.width / 2, width, size.width),
    y: at(keep.y + keep.height / 2, height, size.height),
    width,
    height,
  };
}

type Look = (w: Work, read: DocReader, field: string | undefined) => Promise<boolean>;

/** Point a field at the layer or group it names in other letters. */
const nameIn =
  (fits: (l: LayerRead) => boolean): Look =>
  async (w, read, field) => {
    const v = field && w.args[field];
    if (!field || v === undefined) return false;
    const layers = (await read.layers())?.filter(fits);
    if (!layers) return false;
    const names = layers.map((l) => l.name);
    const texts = layers.filter((l) => l.kind === 'text').map((l) => l.name);
    const to = Array.isArray(v)
      ? v.map((n) => meant(n, names, texts) ?? n)
      : meant(v, names, texts);
    if (to === undefined || JSON.stringify(to) === JSON.stringify(v)) return false;
    w.set(field, to, `the layer ${JSON.stringify(v)} names`);
    return true;
  };

const LOOKS: Partial<Record<PhotoState, Look>> = {
  layer_exists: nameIn(() => true),
  group_exists: nameIn((l) => l.kind === 'group'),
  async area_in_photo(w, read, field) {
    const box = field && w.args[field];
    if (!field || !isBox(box)) return false;
    const size = await read.size();
    const kept = size && cut(box, size);
    if (!kept || JSON.stringify(kept) === JSON.stringify(box)) return false;
    // A few percent of what was asked for is another place, not the same one cut at the edge.
    if (kept.width * kept.height < box.width * box.height * 0.1) return false;
    w.set(field, kept, 'cut at the edge of the photo');
    return true;
  },
  async fits_photo(w, read) {
    const { keep, aspect } = w.args;
    const ratio = aspect === undefined ? undefined : ratioOf(aspect);
    const size = await read.size();
    if (!Array.isArray(keep) || !keep.length || !keep.every(isBox) || !ratio || !size) return false;
    const all = around(keep);
    const region = frameAround(all, ratio, size);
    if (all.width <= region.width && all.height <= region.height) return false;
    // Two things at two ends: a frame between them would show neither.
    if (!keep.every((b) => 2 * shared(b, region) >= b.width * b.height)) return false;
    w.replace(
      { ...without(w.args, ['keep', 'aspect']), region },
      `region ${JSON.stringify(region)} (the largest ${String(aspect)} frame, which can't hold all of keep)`
    );
    return true;
  },
  async free_name(w, read, field) {
    const name = field && w.args[field];
    if (!field || typeof name !== 'string') return false;
    const taken = (await read.layers())?.map((l) => l.name);
    if (!taken?.includes(name)) return false;
    w.set(field, freeName(name, taken), 'that name is taken');
    return true;
  },
  async selection(w, read, field) {
    if (field !== 'selected_only' || w.args.selected_only !== true) return false;
    if ((await read.selection())?.has !== false) return false;
    return w.drop(['selected_only'], 'nothing is selected, so this is the whole photo');
  },
  async no_selection(w, read) {
    if (w.before.length || !(await read.selection())?.has) return false;
    return withoutSelection(w, read);
  },
  async whole_setting(w, _read, field) {
    if (field === 'opacity_stops') {
      const stops = w.args.stops as { opacity?: number }[] | undefined;
      if (!stops?.some((s) => s.opacity !== undefined)) return false;
      return w.drop(['opacity_stops'], 'the stops have theirs');
    }
    // GIMP starts an image white, black or transparent only.
    const color = w.args.fill;
    if (field !== 'fill' || typeof color !== 'string' || !color.startsWith('#')) return false;
    w.later(without(w.args, ['fill']), {
      verb: 'fill',
      op: 'color',
      args: { color },
      told: { done: `filled with ${color} after it was made`, lost: `fill ${color}` },
    });
    return true;
  },
  async pixel_layer(w, read) {
    // The layer is a copy made for this call: another one is not what was asked for.
    if (w.before.some((s) => s.verb === 'layer' && s.op === 'duplicate')) return false;
    const layers = await read.layers();
    const name = w.args.layer ?? (await read.active());
    const under = layers && pictureUnder(name, layers);
    if (under === undefined) return false;
    w.set('layer', under, `the picture under ${String(name)}, which has no pixels`);
    return true;
  },
};

/** The states a refused call is worth a look for, the most likely first. */
const ORDER = Object.keys(LOOKS) as PhotoState[];

/** Codes of a call that was refused before it changed anything. */
const REFUSED = /^(bad_input|unsupported_)/;

/**
 * What is also worth a look after an edit that failed part way: what the call named was never
 * there, and nothing the failed call did can have made it look so. A crop is the exception for the
 * area: one that did land leaves a smaller photo behind.
 */
const AFTER_A_FAILURE = new Set<PhotoState>(['layer_exists', 'group_exists', 'area_in_photo']);

/** States put right by the name's own letters, whoever has to say which one when it isn't there. */
const BY_NAME = new Set<PhotoState>(['layer_exists', 'group_exists']);

/** Puts a refused call right from what the document shows. False when nothing there explains it. */
export async function correctPhoto(
  verb: VerbSpec,
  op: string,
  needs: VerbNeeds | undefined,
  editor: EditorId | undefined,
  w: Work,
  read: DocReader,
  code: string | undefined
): Promise<boolean> {
  if (opIsGuarded(verb, op)) return false;
  const refused = code !== undefined && REFUSED.test(code);
  for (const state of ORDER) {
    if (!refused && !(AFTER_A_FAILURE.has(state) && !w.before.length)) continue;
    if (!refused && state === 'area_in_photo' && verb.name === 'crop') continue;
    for (const n of needs?.rules ?? []) {
      if (n.kind !== 'photo' || n.state !== state || !applies(n, op, editor)) continue;
      if (n.fix.do === 'ask' && !BY_NAME.has(state)) continue;
      if (await LOOKS[state]!(w, read, n.field)) return true;
    }
  }
  return false;
}

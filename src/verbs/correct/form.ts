/**
 * The form of a call put right, before its rules are read: a field or an op under another name,
 * settings one level too deep, and a value written another way where only one meaning is possible.
 */
import { fieldsOfOp, LAYER_FIELDS } from '../check-args.js';
import { listsOpFields } from '../define.js';
import { schemaProblems, type Schema } from '../schema-check.js';
import type { VerbSpec } from '../types.js';
import { GUARDED_FIELDS, opIsGuarded } from './guard.js';
import { COLORS, FIELD_NAMES, OP_NAMES, OWN_NAMES, WRAPPERS } from './names.js';
import { show, without, type Args, type Work } from './work.js';

const isObject = (v: unknown): v is Args =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const plain = (s: string): string =>
  s
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');

/** Lift the fields `wanted` out of a field that holds them one level too deep. */
function lift(w: Work, k: string, wanted: (f: string) => boolean): void {
  const inner = w.args[k];
  if (!isObject(inner)) return;
  const lifted = Object.keys(inner).filter((f) => w.args[f] === undefined && wanted(f));
  if (!lifted.length) return;
  const rest = without(inner, lifted);
  w.replace(
    {
      ...without(w.args, [k]),
      ...Object.fromEntries(lifted.map((f) => [f, inner[f]])),
      ...(Object.keys(rest).length ? { [k]: rest } : {}),
    },
    `${lifted.join(', ')} taken out of ${k}`
  );
}

/** Find the op under another field or another word. */
function nameOp(verb: VerbSpec, w: Work): void {
  const field = verb.opField;
  if (!field) return;
  const ops = verb.ops.map((o) => o.name);
  const read = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined;
    const word = plain(v);
    const op = ops.includes(word) ? word : OP_NAMES[verb.name]?.[word];
    return op !== undefined && ops.includes(op) ? op : undefined;
  };
  const props = verb.input.properties ?? {};
  if (w.args[field] === undefined) {
    const other = ['op', 'type', 'mode', 'what', 'action', 'operation'].find(
      (k) => k !== field && !(k in props) && read(w.args[k]) !== undefined
    );
    if (!other) return;
    const op = read(w.args[other])!;
    w.replace({ ...without(w.args, [other]), [field]: op }, `${other} read as ${field}=${op}`);
    return;
  }
  const given = w.args[field];
  const op = read(given);
  if (op !== undefined && op !== given) {
    w.replace({ ...w.args, [field]: op }, `${field} ${show(given)} read as ${op}`);
  }
}

/** A name's own entry: a field called "constructor" has none. */
const own_ = <T>(of: Readonly<Record<string, T>> | undefined, k: string): T | undefined =>
  of && Object.hasOwn(of, k) ? of[k] : undefined;

/** Whether a size can only be meant in percent: "150%", or a number no one uses as a factor. */
const isPercent = (v: unknown): boolean =>
  typeof v === 'string' ? /^\s*\d+(\.\d+)?\s*%$/.test(v) : typeof v === 'number' && v > 10;

/** One layer named in the list of an op that takes one, or alone where the op takes a list. */
function oneOrMany(taken: ReadonlySet<string>, w: Work): void {
  const { layer, layers } = w.args;
  if (taken.has('layer') && !taken.has('layers') && layer === undefined) {
    if (!Array.isArray(layers) || layers.length !== 1 || typeof layers[0] !== 'string') return;
    w.replace({ ...without(w.args, ['layers']), layer: layers[0] }, 'layers read as layer');
  } else if (taken.has('layers') && !taken.has('layer') && layers === undefined) {
    if (typeof layer !== 'string' || !layer) return;
    w.replace({ ...without(w.args, ['layer']), layers: [layer] }, 'layer read as layers');
  }
}

/** Give each field the op doesn't take the name of the one it means. */
function nameFields(verb: VerbSpec, op: string, w: Work): void {
  const taken = new Set([...fieldsOfOp(verb, op), ...LAYER_FIELDS]);
  if (!opIsGuarded(verb, op)) oneOrMany(taken, w);
  for (const k of Object.keys(w.args)) {
    if (taken.has(k) || w.args[k] === undefined) continue;
    if (k === 'scale' && !isPercent(w.args[k])) continue;
    const own = own_(OWN_NAMES[`${verb.name} ${op}`], k);
    const to = [...(own ? [own] : []), ...(own_(FIELD_NAMES, k) ?? [])].find(
      (f) => taken.has(f) && w.args[f] === undefined
    );
    if (to) w.rename(k, to);
  }
}

const COLOR = /#\[0-9a-fA-F\]\{6\}/;

/** A color as people write it, as `#rrggbb`. */
export function asColor(v: string): string | undefined {
  const s = v.trim().toLowerCase();
  if (Object.hasOwn(COLORS, s)) return COLORS[s];
  const hex = /^#?([0-9a-f]+)$/.exec(s)?.[1] ?? '';
  if (hex.length === 3) return `#${[...hex].map((c) => c + c).join('')}`;
  // An alpha of ff is no alpha; any other would be lost here.
  return hex.length === 6 || (hex.length === 8 && hex.endsWith('ff'))
    ? `#${hex.slice(0, 6)}`
    : undefined;
}

/** Sizes the person chose: past the limit, another size is not what they asked for. */
const EXACT = new Set([
  'width',
  'height',
  'long_edge_px',
  'steps',
  'width_px',
  'height_px',
  'percent',
  'scale_percent',
  'width_percent',
  'height_percent',
]);

/** A number written with a unit, when it is the unit the field counts in. */
function counted(field: string, v: string, s: Schema): number | undefined {
  const m = /^([+-]?\d+(?:\.\d+)?) ?(px|pixels?|%|percent|deg|degrees|°|k)?$/i.exec(v.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  const unit = m[2]?.toLowerCase();
  if (!unit) return n;
  const px = /_px$|^(px|width|height)$/.test(field);
  if (unit.startsWith('px') || unit.startsWith('pixel')) return px ? n : undefined;
  if (unit === '%' || unit === 'percent') {
    const says =
      s.maximum === 100 || /percent|pct|opacity/i.test(`${field} ${s.description ?? ''}`);
    return says && !px ? n : undefined;
  }
  // 5.5k is 5500 kelvin, and so is 5500k.
  if (unit === 'k') return /kelvin/.test(field) ? (n < 100 ? n * 1000 : n) : undefined;
  return /degrees|angle|hue/.test(field) ? n : undefined;
}

/** An angle past its range as the same angle inside it, where the range is a whole turn. */
export function turned(field: string, v: number, s: Schema): number {
  const { minimum: lo = -Infinity, maximum: hi = Infinity } = s;
  // More than a turn each way counts turns, as a twirl does.
  const whole = lo >= -360 && hi <= 360 && hi - lo >= 360;
  if (!whole || !/degrees|angle|hue/.test(field)) return v;
  if (v >= lo && v <= hi) return v;
  const left = v % 360;
  return left < lo ? left + 360 : left > hi ? left - 360 : left;
}

/** Pairs of keys a point is written with. */
const PAIRS = [
  ['x', 'y'],
  ['input', 'output'],
  ['in', 'out'],
] as const;

function asPair(v: unknown): unknown {
  if (!isObject(v)) return v;
  const keys = PAIRS.find(
    ([a, b]) => typeof v[a] === 'number' && typeof v[b] === 'number' && Object.keys(v).length === 2
  );
  return keys ? [v[keys[0]], v[keys[1]]] : v;
}

/** {left, top, right, bottom}, {x, y, w, h} or [x, y, width, height] as {x, y, width, height}. */
function asBox(v: unknown): unknown {
  if (Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number')) {
    return { x: v[0], y: v[1], width: v[2], height: v[3] };
  }
  if (!isObject(v)) return v;
  const n = (...ks: string[]): number | undefined => {
    const k = ks.find((x) => typeof v[x] === 'number');
    return k ? (v[k] as number) : undefined;
  };
  const x = n('x', 'left', 'x1');
  const y = n('y', 'top', 'y1');
  const right = n('right', 'x2');
  const bottom = n('bottom', 'y2');
  const width = n('width', 'w') ?? (right !== undefined && x !== undefined ? right - x : undefined);
  const height =
    n('height', 'h') ?? (bottom !== undefined && y !== undefined ? bottom - y : undefined);
  return [x, y, width, height].includes(undefined) ? v : { x, y, width, height };
}

/** A list or an object sent as its JSON text, read, where the field takes no text. */
function unquoted(v: unknown, s: Schema): unknown {
  const types = [s.type ?? []].flat();
  if (typeof v !== 'string' || !/^\s*[[{]/.test(v) || types.includes('string')) return v;
  if (!types.includes('array') && !types.includes('object')) return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return v;
  }
}

/** What the sides of a box are called. */
const SIDES = /^([xywh]|[xy][12]|left|top|right|bottom|width|height)$/;

/** A text box that also says where it goes: its corner is the text's place, its size the box. */
function placedBox(w: Work): void {
  const { box: given } = w.args;
  const box = asBox(given);
  if (!isObject(box) || (isObject(given) && !Object.keys(given).every((k) => SIDES.test(k))))
    return;
  const { x, y, width, height } = box;
  if (![x, y, width].every((n) => typeof n === 'number')) return;
  if (height !== undefined && typeof height !== 'number') return;
  if (w.args.on_object !== undefined) return;
  const at = [x, y];
  const { at: own } = w.args;
  if (own !== undefined && JSON.stringify(own) !== JSON.stringify(at)) return;
  const size = Object.fromEntries(
    Object.entries({ width, height })
      .filter(([, n]) => n !== undefined)
      .map(([k, n]) => [k, Math.round(Number(n))])
  );
  w.replace({ ...w.args, at, box: size }, `box read as at ${show(at)} and box ${show(size)}`);
}

/** One value in the form its schema asks for, or as given when no single meaning fits. */
export function inForm(field: string, v: unknown, s: Schema): unknown {
  const types = [s.type ?? []].flat();
  if (typeof v === 'string') {
    if (types.includes('number') || types.includes('integer')) {
      const n = counted(field, v, s);
      if (n === undefined) return v;
      v = n;
    } else if (s.enum && !s.enum.includes(v)) {
      const same = s.enum.find((e) => typeof e === 'string' && plain(e) === plain(v as string));
      return same ?? v;
    } else if (s.pattern && COLOR.test(s.pattern) && !new RegExp(s.pattern).test(v)) {
      return asColor(v) ?? v;
    } else if (types.includes('array') && !types.includes('string')) {
      return s.items?.type === 'string' && !v.trim().startsWith('[') ? [v] : v;
    }
  }
  if (typeof v === 'number') {
    if (EXACT.has(field)) return v;
    const kept = Math.min(
      s.maximum ?? Infinity,
      Math.max(s.minimum ?? -Infinity, turned(field, v, s))
    );
    if (types.includes('integer') && !types.includes('number')) return Math.round(kept);
    return types.includes('number') || types.includes('integer') ? kept : v;
  }
  const p = s.properties;
  if (p && 'x' in p && 'y' in p && 'width' in p && 'height' in p) return asBox(v);
  if (types.includes('array') && s.items) {
    if (s.items.type === 'number' && s.maxItems === 2) return asPair(v);
    if (s.items.type === 'array' && Array.isArray(v)) return v.map(asPair);
  }
  if (types.includes('array') && Array.isArray(v) && s.items?.properties) {
    const items = s.items.properties;
    return v.map((e) =>
      isObject(e)
        ? Object.fromEntries(
            Object.entries(e).map(([k, x]) => [k, items[k] ? inForm(k, x, items[k]) : x])
          )
        : e
    );
  }
  return v;
}

/** Verbs that show at once where a box went, and change no pixels of the photo. */
const DRAWS = new Set(['select', 'shape', 'text']);

/** Four numbers that can be left, top, right, bottom as well as x, y, width, height. */
const maybeCorners = (v: unknown): boolean =>
  Array.isArray(v) && v.length === 4 && Number(v[2]) > Number(v[0]) && Number(v[3]) > Number(v[1]);

/** A name that says there is none. */
const NO_NAME = /^\s*(none|null|no group)?\s*$/i;

/** An amount of -100 to 100, as hue_saturation takes it, as the factor. A small one above 0 could be a factor itself. */
function saturationScale(w: Work): void {
  const amount = Number(w.args.saturation);
  if (w.args.scale !== undefined || w.args.saturation === undefined) return;
  if (!(Math.abs(amount) <= 100) || (amount >= 0 && amount < 5)) return;
  const scale = Math.round(100 + amount) / 100;
  w.replace(
    { ...without(w.args, ['saturation']), scale },
    `saturation ${amount} read as scale ${scale}`
  );
}

function formValues(verb: VerbSpec, op: string, w: Work): void {
  const props = (verb.input.properties ?? {}) as Record<string, Schema>;
  if (verb.name === 'add_adjustment' && op === 'saturation') saturationScale(w);
  const names = (k: string): boolean => {
    const v = w.args[k];
    return typeof v !== 'string' || !NO_NAME.test(v);
  };
  // A new layer goes where it would without a group.
  if (verb.name !== 'layer' && !names('group')) w.drop(['group'], 'it names no group');
  if (verb.editField === 'edit' && !names('edit')) w.drop(['edit'], 'it names nothing to re-tune');
  if (verb.name === 'text' && props.box) {
    const box = unquoted(w.args.box, props.box);
    if (box !== w.args.box) w.args = { ...w.args, box };
    placedBox(w);
  }
  const { box, min_size_px } = w.args as { box?: { height?: number }; min_size_px?: number };
  if (verb.name === 'text' && Number(min_size_px) >= Number(box?.height))
    w.drop(['min_size_px'], 'no line that tall fits the box');
  for (const k of fieldsOfOp(verb, op)) {
    const s = props[k];
    const given = w.args[k];
    if (!s || given === undefined || given === null || k === verb.opField) continue;
    const v = unquoted(given, s);
    if (!schemaProblems(v, s, k).length) {
      if (v !== given) w.args = { ...w.args, [k]: v };
      continue;
    }
    if (verb.activity === 'mutate' && !DRAWS.has(verb.name) && maybeCorners(v)) continue;
    const to = inForm(k, v, s);
    if (JSON.stringify(to) === JSON.stringify(v) || schemaProblems(to, s, k).length) continue;
    // A number sent as text has always been read as its number: nothing to tell.
    if (typeof v === 'string' && typeof to === 'number' && String(to) === v.trim()) continue;
    w.set(k, to, `from ${show(v)}`);
  }
}

/** A field that says where the edit goes: without it the edit would land somewhere else. */
const PLACES = new Set([
  'all',
  'area',
  'around',
  'at',
  'by',
  'center',
  'channel',
  'channel2',
  'corners',
  'edit',
  'end',
  'filter_id',
  'filter_ids',
  'from',
  'from_selection',
  'group',
  'image',
  'in_place',
  'invert_mask',
  'layer',
  'layers',
  'mask',
  'mask_from_selection',
  'not_on',
  'object',
  'on',
  'on_object',
  'only',
  'path',
  'point',
  'points',
  'region',
  'relative_to',
  'selected_only',
  'selection',
  'selection_name',
  'selection_name2',
  'source2',
  'source_layer',
  'spots',
  'start',
  'to',
]);

/** The same in one verb: what a selection is of, and what holds an edit back to a part of it. */
const PLACES_IN: Readonly<Record<string, readonly string[]>> = {
  add_adjustment: ['range'],
  apply_image: ['name'],
  compare: ['a', 'b'],
  fill: ['blend_mode', 'name', 'opacity'],
  layer: ['name'],
  layer_mask: ['fade_to', 'source'],
  path: ['blend_mode', 'combine', 'name', 'opacity'],
  retouch: ['blend_mode', 'opacity', 'respect_transparency'],
  saved_selection: ['combine'],
  select: [
    'color',
    'combine',
    'faces',
    'in_focus_px',
    'invert',
    'label',
    'lower_limit',
    'range',
    'upper_limit',
    'which',
  ],
};

/** Whether a field of the verb decides where its edit goes, or how much it changes there. */
export const isPlace = (verb: VerbSpec, k: string): boolean =>
  PLACES.has(k) || GUARDED_FIELDS.has(k) || (PLACES_IN[verb.name]?.includes(k) ?? false);

/** Words in a name no verb has that may say where the edit goes, or what must not happen. */
const MAY_SAY_WHERE =
  /layer|doc|image|photo|picture|file|mask|select|region|area|box|rect|bound|coord|point|target|where|only|channel|group|index|id$|^(x|y|left|top|right|bottom|at|to|from|on|in|apply_to)$|preview|dry|copy|keep|delete|discard|save|merge|flatten|replace|destruct|original|backup/i;

/** Whether an edit without this field could land somewhere else, or do more than was asked. */
export const namesAPlace = (verb: VerbSpec, k: string): boolean =>
  isPlace(verb, k) || (!Object.hasOwn(verb.input.properties ?? {}, k) && MAY_SAY_WHERE.test(k));

/** What an AI writes beside a call for a reader: it asks for nothing. */
const REMARKS = new Set(['comment', 'description', 'explanation', 'note', 'notes', 'reason']);

/** Ops that make a layer and take no name for it. */
const MAKES_A_LAYER = new Set(['shape ellipse', 'shape line', 'shape rectangle', 'text create']);

/** Where the editors' answers name the layer a call made. */
const MADE = ['layer_name', 'layerName', 'target_layer_name', 'layer'];

/** A name given to such an op goes on the new layer afterwards, when it can be told from the rest. */
function nameTheNew(name: string, w: Work): void {
  w.asked ??= w.args;
  w.later(without(w.args, ['name']), {
    verb: 'layer',
    op: 'set',
    args: async (made, read) => {
      const layer = MADE.map((k) => made[k]).find((v) => typeof v === 'string');
      const same = (await read.layers())?.filter((l) => l.name === layer);
      return same?.length === 1 ? { layer, name } : undefined;
    },
    told: {
      done: `the new layer named ${show(name)} after it was made`,
      lost: `name ${show(name)} (the new layer kept its own)`,
    },
  });
}

/** A layer named beside a new one says where the new one goes: it is moved to just above that one. */
function aboveThat(beside: string, w: Work): void {
  w.asked ??= w.args;
  w.later(without(w.args, ['layer']), {
    verb: 'layer',
    op: 'reorder',
    args: async (made, read) => {
      const layer = MADE.map((k) => made[k]).find((v) => typeof v === 'string');
      const names = (await read.layers())?.map((l) => l.name) ?? [];
      const one = (n: unknown): boolean => names.filter((x) => x === n).length === 1;
      return layer !== beside && one(layer) && one(beside)
        ? { layer, position: 'above', relative_to: beside }
        : undefined;
    },
    told: {
      done: `the new layer moved to just above ${show(beside)}`,
      lost: `layer ${show(beside)} (the new layer is where the editor puts one)`,
    },
  });
}

/** Where text sits across a box `width` wide from `at`, by how its lines are aligned. */
function inBox(at: readonly number[], width: number | undefined, align: unknown): Args {
  const [x, y] = at as [number, number];
  if (width !== undefined && align === 'center')
    return { to: [x + Math.round(width / 2), y], anchor: 'top' };
  if (width !== undefined && align === 'right') return { to: [x + width, y], anchor: 'top_right' };
  return { to: at, anchor: 'top_left' };
}

/** A place given with a change to a text that is there: it is changed, then moved to that place. */
function textTo(at: readonly number[], w: Work): void {
  const { layer: named, align } = w.args;
  const { width } = (w.args.box ?? {}) as { width?: number };
  w.asked ??= w.args;
  w.later(without(w.args, ['at']), {
    verb: 'transform_layer',
    op: 'move',
    args: async (made) => {
      const layer = MADE.map((k) => made[k]).find((v) => typeof v === 'string') ?? named;
      // Lines aligned earlier keep that, so the layer says how they are, not only the call.
      const place = inBox(at, width, made.align ?? align);
      return { ...(layer === undefined ? {} : { layer }), ...place };
    },
    moves: true,
    told: {
      done: `the text moved to ${show(at)}`,
      lost: `at ${show(at)} (the text is where it was)`,
    },
  });
}

/** Fields that place a thing on a layer, in ops whose result is on none. */
const ON_NO_LAYER: Readonly<Record<string, readonly string[]>> = { 'path create': ['layer'] };

/** Whether a stray field holds a value that names no place: the form filled in with nothing. */
function saysNothing(verb: VerbSpec, op: string, k: string, args: Args): boolean {
  const v = args[k];
  if (v === '' || (Array.isArray(v) && v.length === 0)) return true;
  // What selecting does anyway.
  if (verb.name === 'select' && k === 'combine' && v === 'replace') return true;
  // A color laid on in full, as it is where it can't be thinner.
  if (verb.name === 'fill' && k === 'opacity' && v === 100) return true;
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  // A fade needs two ends that differ.
  if (`${verb.name} ${op}` === 'layer_mask create' && (k === 'from' || k === 'to')) {
    const other = args[k === 'from' ? 'to' : 'from'];
    return other === undefined ? same(v, [0, 0]) : same(v, other);
  }
  // The corners of a layer that stays as it is, as shares of its size.
  const square = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  return verb.name === 'transform_layer' && k === 'corners' && same(v, square);
}

/**
 * Leave out settings of the verb's other ops, and say so. What decides where the edit goes, and a
 * name no op has, stays refused: nobody can tell what is lost with it.
 */
function strayFields(verb: VerbSpec, op: string, w: Work): void {
  const { layer } = w.args;
  if (`${verb.name} ${op}` === 'layer create' && typeof layer === 'string' && layer)
    aboveThat(layer, w);
  const taken = new Set([...fieldsOfOp(verb, op), ...LAYER_FIELDS]);
  const changes = verb.ops
    .find((o) => o.name === op)
    ?.fields?.some((k) => k !== 'layer' && w.args[k] !== undefined);
  const { at } = w.args;
  if (`${verb.name} ${op}` === 'text set' && changes && Array.isArray(at) && at.length === 2)
    textTo(at, w);
  const stray = Object.keys(w.args).filter((k) => !taken.has(k) && w.args[k] !== undefined);
  const props = verb.input.properties ?? {};
  const { name } = w.args;
  const named = typeof name === 'string' && MAKES_A_LAYER.has(`${verb.name} ${op}`);
  // A checkpoint is known by its id, so a name for one changes nothing.
  const label = `${verb.name} ${op}` === 'history checkpoint' ? ['name', 'label'] : [];
  const real = stray.filter((k) => !(named && k === 'name'));
  // An edge softened by 0 is a hard one, whichever verb it is sent to.
  const hardEdge = (k: string): boolean => k === 'feather_px' && w.args[k] === 0;
  const nothing = real.filter(
    (k) => hardEdge(k) || (Object.hasOwn(props, k) && saysNothing(verb, op, k, w.args))
  );
  const nowhere = ON_NO_LAYER[`${verb.name} ${op}`] ?? [];
  const harmless = (k: string): boolean =>
    REMARKS.has(k) ||
    label.includes(k) ||
    nothing.includes(k) ||
    nowhere.includes(k) ||
    (Object.hasOwn(props, k) && !isPlace(verb, k));
  if (!real.every(harmless) || real.some((k) => Object.hasOwn(FIELD_NAMES, k))) return;
  if (named && stray.includes('name')) nameTheNew(name, w);
  const why = verb.opField ? `${op} has no such setting` : `${verb.name} has none`;
  // Asking for nothing leaves nothing undone.
  const empty = real.filter((k) => w.args[k] === '' || nothing.includes(k));
  w.drop(empty, why);
  w.leaveOut(
    real.filter((k) => !empty.includes(k)),
    why
  );
}

/** The first half of a correction: everything that doesn't depend on the editor. */
export function correctForm(verb: VerbSpec, w: Work): void {
  if (!listsOpFields(verb)) return;
  const props = verb.input.properties ?? {};
  for (const k of WRAPPERS) if (!(k in props)) lift(w, k, () => true);
  nameOp(verb, w);
  const op = verb.opField ? w.args[verb.opField] : 'default';
  const spec = verb.ops.find((o) => o.name === op);
  if (typeof op !== 'string' || !spec) return;
  // editor_options has its own use, so only what the op can't run without is taken out of it.
  lift(w, 'editor_options', (f) => spec.requires?.includes(f) ?? false);
  // null reads as left out, as it always has for a needed field.
  w.args = without(
    w.args,
    Object.keys(w.args).filter((k) => w.args[k] === null)
  );
  nameFields(verb, op, w);
  if (opIsGuarded(verb, op)) return;
  formValues(verb, op, w);
}

/** The last half of the form: after the rules had their say about the action itself. */
export function correctStray(verb: VerbSpec, op: string, w: Work): void {
  if (listsOpFields(verb) && !opIsGuarded(verb, op)) strayFields(verb, op, w);
}

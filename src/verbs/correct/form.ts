/**
 * The form of a call put right, before its rules are read: a field or an op under another name,
 * settings one level too deep, and a value written another way where only one meaning is possible.
 */
import { fieldsOfOp, LAYER_FIELDS } from '../check-args.js';
import { listsOpFields } from '../define.js';
import { schemaProblems, type Schema } from '../schema-check.js';
import type { VerbSpec } from '../types.js';
import { opIsGuarded } from './guard.js';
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

/** Give each field the op doesn't take the name of the one it means. */
function nameFields(verb: VerbSpec, op: string, w: Work): void {
  const taken = new Set([...fieldsOfOp(verb, op), ...LAYER_FIELDS]);
  for (const k of Object.keys(w.args)) {
    if (taken.has(k) || w.args[k] === undefined) continue;
    const own = OWN_NAMES[`${verb.name} ${op}`]?.[k];
    const to = [...(own ? [own] : []), ...(FIELD_NAMES[k] ?? [])].find(
      (f) => taken.has(f) && w.args[f] === undefined
    );
    if (to) w.rename(k, to);
  }
}

const COLOR = /#\[0-9a-fA-F\]\{6\}/;

function asColor(v: string): string | undefined {
  const s = v.trim().toLowerCase();
  if (Object.hasOwn(COLORS, s)) return COLORS[s];
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s)?.[1];
  if (!hex) return undefined;
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
}

/** Sizes the person chose: past the limit, another size is not what they asked for. */
const EXACT = new Set(['width', 'height', 'long_edge_px', 'steps', 'width_px', 'height_px']);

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

/** One value in the form its schema asks for, or as given when no single meaning fits. */
export function inForm(field: string, v: unknown, s: Schema): unknown {
  const types = [s.type ?? []].flat();
  if (typeof v === 'string') {
    if (types.includes('number') || types.includes('integer')) {
      const n = /^\s*([+-]?\d+(?:\.\d+)?)\s*(?:px|pixels?|%|percent|deg|degrees|°|k)?\s*$/i.exec(v);
      if (n) v = Number(n[1]);
      else return v;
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
    const kept = Math.min(s.maximum ?? Infinity, Math.max(s.minimum ?? -Infinity, v));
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

function formValues(verb: VerbSpec, op: string, w: Work): void {
  const props = (verb.input.properties ?? {}) as Record<string, Schema>;
  for (const k of fieldsOfOp(verb, op)) {
    const s = props[k];
    const v = w.args[k];
    if (!s || v === undefined || v === null || k === verb.opField) continue;
    if (!schemaProblems(v, s, k).length) continue;
    const to = inForm(k, v, s);
    if (JSON.stringify(to) === JSON.stringify(v) || schemaProblems(to, s, k).length) continue;
    // A number sent as text has always been read as its number: nothing to tell.
    if (typeof v === 'string' && typeof to === 'number' && String(to) === v.trim()) continue;
    w.set(k, to, `from ${show(v)}`);
  }
}

/** A field that says where the edit goes: without it the edit would land somewhere else. */
const PLACES = new Set([
  'area',
  'channel',
  'edit',
  'group',
  'image',
  'layer',
  'layers',
  'mask',
  'mask_from_selection',
  'only',
  'region',
  'relative_to',
  'selected_only',
  'selection',
  'selection_name',
  'target',
  'where',
  'preview_only',
  'dry_run',
]);

/** Ops that make a layer and take no name for it. */
const MAKES_A_LAYER = new Set([
  'layer copy_selection',
  'shape ellipse',
  'shape line',
  'shape rectangle',
  'text create',
]);

/** Where the editors' answers name the layer a call made. */
const MADE = ['layer_name', 'layerName', 'target_layer_name', 'layer'];

/** A name given to such an op goes on the new layer afterwards, when it can be told from the rest. */
function nameTheNew(name: string, w: Work): void {
  w.args = without(w.args, ['name']);
  w.after.push({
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

/** Leave out what the op doesn't take, and say so; what decides where the edit goes stays refused. */
function strayFields(verb: VerbSpec, op: string, w: Work): void {
  const taken = new Set([...fieldsOfOp(verb, op), ...LAYER_FIELDS]);
  const stray = Object.keys(w.args).filter((k) => !taken.has(k) && w.args[k] !== undefined);
  const empty = stray.filter((k) => w.args[k] === null || w.args[k] === '' || w.args[k] === false);
  w.args = without(w.args, empty);
  const { name } = w.args;
  const named = typeof name === 'string' && MAKES_A_LAYER.has(`${verb.name} ${op}`);
  const real = stray.filter((k) => !empty.includes(k) && !(named && k === 'name'));
  if (real.some((k) => PLACES.has(k) || FIELD_NAMES[k])) return;
  if (named && stray.includes('name')) nameTheNew(name, w);
  if (real.length)
    w.leaveOut(real, verb.opField ? `${op} has no such setting` : `${verb.name} has none`);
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

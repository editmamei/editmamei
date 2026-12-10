/**
 * No setting an existing user relies on is dropped without a word. For every old tool a verb in
 * the new form replaces, each field (beyond its op field and document) must be carried one of
 * these ways:
 *   - an exact conversion of a sample call keeps it as a verb field;
 *   - the op the old call reaches has a field of the same name, or of a known rename (RENAMES
 *     below). Op-aware: a field prefixed with an old op's short name (`bw_reds`, `vib_saturation`)
 *     counts only against that op's fields, and any other field only against the ops the old
 *     tool reaches, so a name another op happens to use doesn't pass;
 *   - a ledger line in the family's `oldFields` says where it went, that it comes later, or why
 *     it was retired.
 * Anything else must be on UNREVIEWED_FIELDS, which only shrinks: a field that gains a home has to
 * come off it, and a new unhomed field fails until it gets a line.
 *
 * Set EDITMAMEI_WRITE_UNREVIEWED=1 to rewrite unreviewed-fields.ts from the current state (only
 * when deliberately resetting the list).
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CORE_VERBS, ESCAPE_HATCHES } from '@editmamei/verbs/catalog.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { fieldsOfOp } from '@editmamei/verbs/check-args.ts';
import { listsOpFields } from '@editmamei/verbs/define.ts';
import { coveringVerb } from '@editmamei/verbs/legacy.ts';
import { OLD_FIELDS, OLD_VALUES, discriminatorOf } from '@editmamei/verbs/old-values.ts';
import type { VerbSpec } from '@editmamei/verbs/types.ts';
import { realSpecs } from './real-specs.ts';
import { UNREVIEWED_FIELDS } from './unreviewed-fields.ts';

const SPECS = realSpecs();
const DOC_KEYS = new Set(['image', 'document', 'id', 'document_id', 'doc_id']);

type Prop = {
  type?: string | string[];
  enum?: unknown[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  items?: Prop;
  properties?: Record<string, Prop>;
  anyOf?: Prop[];
  oneOf?: Prop[];
};

/** Old field name to the verb field names that take it. */
const RENAMES: Record<string, string[]> = {
  feather: ['feather_px'],
  feather_radius: ['feather_px'],
  x: ['at', 'to', 'by', 'region'],
  y: ['at', 'to', 'by', 'region'],
  left: ['region'],
  top: ['region'],
  right: ['region'],
  bottom: ['region'],
  width: ['region', 'width_px'],
  height: ['region', 'height_px'],
  angle: ['angle_degrees'],
  degrees: ['angle_degrees'],
  rotation: ['angle_degrees'],
  orientation: ['direction'],
  axis: ['direction'],
  layer_name: ['layer'],
  layer_id: ['layer'],
  target_layer: ['layer'],
  layer_index: ['layer'],
  font_size: ['size_px'],
  size: ['size_px'],
  font_name: ['font'],
  content: ['text'],
  color_hex: ['color'],
  hex: ['color'],
  fill_color: ['fill', 'color'],
  stroke_color: ['stroke'],
  stroke_width: ['stroke_px'],
  path: ['file_path'],
  output_path: ['file_path'],
  file: ['file_path'],
  long_edge: ['long_edge_px'],
  selection_type: ['combine'],
  combine_mode: ['combine'],
  blend: ['blend_mode'],
  mode: ['blend_mode'],
  radius: ['radius_px'],
  distance: ['distance_px'],
  alignment: ['align'],
  red: ['color'],
  green: ['color'],
  blue: ['color'],
  max_dimension: ['max_px'],
  max_size: ['max_px'],
  gradient_type: ['style'],
  format: ['file_path'],
  absolute_x: ['to'],
  absolute_y: ['to'],
  center_on_x: ['to', 'anchor'],
  center_on_y: ['to', 'anchor'],
  offset_x: ['by'],
  offset_y: ['by'],
  width_percent: ['scale_percent', 'percent'],
  height_percent: ['scale_percent', 'percent'],
  convert_to_srgb: ['color_profile'],
  transparent_background: ['transparent'],
  weight: ['stroke_px'],
};

const norm = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();

function typeOf(p: Prop): string {
  if (p.enum) return 'enum';
  const t = Array.isArray(p.type) ? p.type.find((x) => x !== 'null') : p.type;
  if (t) return t;
  const alt = p.anyOf ?? p.oneOf;
  return alt ? alt.map(typeOf).join('|') : 'unknown';
}

/** A sample value for a field, or undefined when it's an array or object. */
function sample(name: string, p: Prop): unknown {
  if (p.enum) return p.enum.find((v) => v !== p.default) ?? p.enum[0];
  const t = typeOf(p);
  if (t === 'boolean') return p.default !== true;
  if (t === 'number' || t === 'integer') {
    const lo = p.minimum ?? 0;
    const hi = p.maximum ?? lo + 20;
    let v = t === 'integer' ? Math.round((lo + hi) / 2) : (lo + hi) / 2;
    if (v === p.default) v = t === 'integer' ? Math.min(hi, v + 1) : v + (hi - lo) / 10;
    return v;
  }
  if (t === 'string') {
    if (/color/.test(name)) return '#336699';
    if (/path|file|folder|dir/.test(name)) return 'C:/x/sample.png';
    return 'Sample';
  }
  return undefined;
}

function contains(v: unknown, needle: unknown): boolean {
  if (v === needle) return true;
  if (typeof v === 'string' && typeof needle === 'string')
    return v.toLowerCase() === needle.toLowerCase();
  if (v && typeof v === 'object') return Object.values(v).some((x) => contains(x, needle));
  return false;
}

function vocab(verb: VerbSpec, ops?: Iterable<string>): Set<string> {
  const out = new Set<string>();
  const walk = (node: Prop | undefined) => {
    if (!node || typeof node !== 'object') return;
    for (const [k, p] of Object.entries(node.properties ?? {})) {
      out.add(norm(k));
      walk(p);
    }
    for (const c of [node.items, ...(node.anyOf ?? []), ...(node.oneOf ?? [])]) walk(c);
  };
  const input = verb.input as Prop;
  if (!ops) {
    walk(input);
    for (const o of verb.ops) out.add(norm(o.name));
    return out;
  }
  for (const op of ops) {
    out.add(norm(op));
    for (const f of fieldsOfOp(verb, op)) {
      out.add(norm(f));
      walk(input.properties?.[f]);
    }
  }
  return out;
}

/**
 * The verb op each value of an old tool's op field reaches: its ledger line, else what an exact
 * conversion of a sample call sets, else the verb's op of the same name. A tool without an op
 * field maps under ''.
 */
function reachedOps(
  tool: string,
  verb: VerbSpec,
  disc: string | undefined,
  discValues: unknown[],
  bases: Record<string, unknown>[]
): Map<string, string> {
  const out = new Map<string, string>();
  const opNames = new Set(verb.ops.map((o) => o.name));
  discValues.forEach((dv, i) => {
    const key = dv === undefined ? '' : String(dv);
    const home = disc && dv !== undefined ? OLD_VALUES[`${tool}.${disc}=${key}`] : undefined;
    if (home && 'verb' in home) {
      if (home.verb === verb.name) out.set(key, home.op);
      return;
    }
    const c = convertCall(tool, bases[i]);
    if (c.exact && c.verb === verb.name) {
      const op = verb.opField ? c.args[verb.opField] : 'default';
      if (typeof op === 'string' && opNames.has(op)) {
        out.set(key, op);
        return;
      }
    }
    if (opNames.has(norm(key))) out.set(key, norm(key));
  });
  return out;
}

/**
 * The old op values a prefixed field belongs to: `bw_reds` to black_and_white, `cb_...` to
 * color_balance, `vib_...` to vibrance. The prefix is the value's initials (`and` left out) or
 * the start of one of its words.
 */
function prefixOwners(field: string, values: string[]): string[] {
  const m = norm(field).match(/^([a-z]{1,5})_(.+)$/);
  if (!m) return [];
  const p = m[1];
  return values.filter((v) => {
    const words = norm(v).split('_');
    const initials = words
      .filter((w) => w !== 'and')
      .map((w) => w[0])
      .join('');
    return (
      (words.length > 1 && initials === p) || (p.length >= 3 && words.some((w) => w.startsWith(p)))
    );
  });
}

function names(field: string): string[] {
  const n = norm(field);
  const out = [n, `${n}_px`, `${n}_degrees`, `${n}_percent`, ...(RENAMES[n] ?? [])];
  const m = n.match(/^([a-z]{1,5})_(.+)$/);
  if (m) out.push(m[2], `${m[2]}_px`, ...(RENAMES[m[2]] ?? []));
  return out;
}

type Verdict = 'ledger' | 'converted' | 'on verb' | 'unreviewed';

/** Every old field of every tool a new-form verb replaces, with how it's carried. */
function verdicts(): Map<string, Verdict> {
  const out = new Map<string, Verdict>();
  const newForm = new Map(CORE_VERBS.filter((v) => listsOpFields(v)).map((v) => [v.name, v]));
  for (const [tool, spec] of [...SPECS].sort(([a], [b]) => a.localeCompare(b))) {
    if (ESCAPE_HATCHES.includes(tool)) continue;
    const verb = newForm.get(coveringVerb(tool) ?? '');
    if (!verb) continue;
    const props = (spec.inputSchema.properties ?? {}) as Record<string, Prop>;
    const required = (spec.inputSchema.required ?? []) as string[];
    const disc = discriminatorOf(tool, props);
    const discValues = disc && props[disc]?.enum ? props[disc].enum : [undefined];
    const bases = discValues.map((dv) => {
      const args: Record<string, unknown> = {};
      for (const r of required) {
        if (r === disc || DOC_KEYS.has(r)) continue;
        const v = sample(r, props[r] ?? {});
        if (v !== undefined) args[r] = v;
      }
      if (disc && dv !== undefined) args[disc] = dv;
      return args;
    });
    const reached = reachedOps(tool, verb, disc, discValues, bases);
    const allOps = new Set(reached.values());
    const words = allOps.size ? vocab(verb, allOps) : vocab(verb);
    const valueNames = [...reached.keys()].filter((k) => k !== '');
    for (const [field, p] of Object.entries(props)) {
      if (field === disc || DOC_KEYS.has(field)) continue;
      const key = `${tool}.${field}`;
      if (OLD_FIELDS[key]) {
        out.set(key, 'ledger');
        continue;
      }
      const v = sample(field, p);
      const converted =
        v !== undefined &&
        bases.some((b) => {
          const c = convertCall(tool, { ...b, [field]: v });
          if (!c.exact) return false;
          const opts = c.args.editor_options as Record<string, unknown> | undefined;
          return !(opts && field in opts) && contains({ ...c.args, editor_options: undefined }, v);
        });
      const owners = prefixOwners(field, valueNames);
      const fieldWords = owners.length
        ? vocab(verb, new Set(owners.map((o) => reached.get(o)!)))
        : words;
      if (converted) out.set(key, 'converted');
      else if (names(field).some((n) => fieldWords.has(n))) out.set(key, 'on verb');
      else out.set(key, 'unreviewed');
    }
  }
  return out;
}

describe('old fields', () => {
  const all = verdicts();
  const unreviewed = [...all].filter(([, v]) => v === 'unreviewed').map(([k]) => k);

  if (process.env.EDITMAMEI_WRITE_UNREVIEWED === '1') {
    const file = fileURLToPath(new URL('./unreviewed-fields.ts', import.meta.url));
    writeFileSync(
      file,
      [
        '/**',
        ' * Old fields not yet given a home (old-fields.test.ts). This list only shrinks: give each a',
        " * ledger line in its family's `oldFields`, or a verb field, and take it off.",
        ' */',
        'export const UNREVIEWED_FIELDS = new Set<string>([',
        ...unreviewed.map((k) => `  '${k}',`),
        ']);',
        '',
      ].join('\n')
    );
  }

  it('gives every old field a home, or lists it as unreviewed', () => {
    const missing = unreviewed.filter((k) => !UNREVIEWED_FIELDS.has(k));
    expect(missing, 'fields with no home: add a ledger line in the family').toEqual([]);
  });

  it('keeps the unreviewed list honest', () => {
    const homed = [...UNREVIEWED_FIELDS].filter((k) => all.get(k) !== 'unreviewed');
    expect(homed, 'these have a home now (or are gone): take them off the list').toEqual([]);
  });

  it('points ledger lines at real old fields and real verb fields', () => {
    const newForm = new Map(CORE_VERBS.map((v) => [v.name, v]));
    for (const [key, home] of Object.entries(OLD_FIELDS)) {
      const [tool, field] = key.split('.');
      const props = SPECS.get(tool)?.inputSchema.properties as Record<string, unknown> | undefined;
      if (props) expect(field in props, `${key}: no such old field`).toBe(true);
      if ('verb' in home) {
        const verb = newForm.get(home.verb);
        expect(verb, `${key}: no verb ${home.verb}`).toBeDefined();
        expect(
          vocab(verb!).has(norm(home.field)),
          `${key}: ${home.verb} has no ${home.field}`
        ).toBe(true);
      }
      if ('later' in home) expect(home.note.length, key).toBeGreaterThan(0);
      if ('retired' in home) expect(home.retired.length, key).toBeGreaterThan(20);
    }
  });
});

/**
 * The surface lint: every verb checked against itself, so a rename can't leave a stale name behind.
 * tests/verbs/surface-lint.test.ts runs it over the whole catalog; a problem fails the build.
 *
 * For each verb:
 *   - every field has a description, and every number field states its unit or its range;
 *   - when ops list their fields: every field belongs to some op, every op's fields exist, every op
 *     has a one-line summary, and every op an editor can run has an example;
 *   - every example is a call the verb layer would accept for its op;
 *   - every snake_case name and every `name=` in the description and field descriptions is one of
 *     this verb's fields, ops or values, or a verb's name (and `verb field=` a field of that verb);
 *   - no old per-editor tool name except the escape hatches;
 *   - the description and each field description stay under their length caps, and a guided
 *     verb's (decision 97) under the tighter ones, as served.
 */
import { checkVerbArgs } from './check-args.js';
import { listsOpFields } from './define.js';
import { GUIDED_DESCRIPTION_CAP, GUIDED_FIELD_CAP, takersIn } from './guide-text.js';
import { servedProperties } from './guide.js';
import type { Schema } from './schema-check.js';
import { VerbError, type VerbSpec } from './types.js';

export const DESCRIPTION_CAP = 2000;
export const FIELD_DESCRIPTION_CAP = 400;

/** snake_case words a description may use that are no field, op or verb: codes and settings. */
const ALLOWED_WORDS = new Set([
  'needs_pro',
  'not_supported_here',
  'unsupported_field',
  'unsupported_op',
  'editor_unavailable',
  'no_document',
  'ambiguous_document',
  'edit_failed',
  'bad_input',
  'not_on_this_host',
  'editor_options',
  'checkpoint_id',
  'filter_ids',
  'filter_id',
]);

/** A number field must say what its number means: a unit, a scale or a range. */
const UNIT_WORDS =
  /(px|pixel|percent|%|degree|°|stops?\b|kelvin|\bK\b|0-255|0\.\.|-100|0-100|0-1\b|0 to|1 =|seconds?|\bms\b|ppi|dpi|count|index|times|steps?\b|bits?\b|quality|ratio|scale|multiplier|points\b|1-|\d\s*(to|-|\.\.)\s*\d)/i;

export interface LintContext {
  /** Every verb, by name, for cross-verb references (`select mode=subject`). */
  verbs: ReadonlyMap<string, VerbSpec>;
  /** Old names that stay on the surface (execute_script). */
  escapeHatches: readonly string[];
  /** Verbs a host serves itself (request_upload), which hosted text may name. */
  hostVerbs?: readonly string[];
  /** Ops with no binding in any editor: they need no example. */
  unbound?: (verb: string, op: string) => boolean;
}

function propsOf(verb: VerbSpec): Record<string, Schema> {
  return (verb.input.properties ?? {}) as Record<string, Schema>;
}

/** Every word a description of `verb` may use: its fields, ops and values, verbs, and codes. */
function vocabulary(verb: VerbSpec, ctx: LintContext): Set<string> {
  const words = new Set<string>([
    ...ALLOWED_WORDS,
    ...ctx.verbs.keys(),
    ...ctx.escapeHatches,
    ...(ctx.hostVerbs ?? []),
  ]);
  for (const o of verb.ops) words.add(o.name);
  const visit = (name: string, s: Schema | undefined): void => {
    if (!s) return;
    words.add(name);
    for (const v of s.enum ?? []) if (typeof v === 'string') words.add(v);
    for (const [k, sub] of Object.entries(s.properties ?? {})) visit(k, sub);
    if (s.items) visit(name, s.items);
    for (const alt of s.oneOf ?? []) visit(name, alt);
  };
  for (const [k, s] of Object.entries(propsOf(verb))) visit(k, s);
  return words;
}

/** Problems in one text that describes `verb`. */
function textProblems(where: string, text: string, verb: VerbSpec, ctx: LintContext): string[] {
  const out: string[] = [];
  const words = vocabulary(verb, ctx);
  for (const m of text.matchAll(/\b(ps|gimp|pc)_[a-z0-9_]+\b/g)) {
    if (!ctx.escapeHatches.includes(m[0])) out.push(`${where}: old tool name ${m[0]}`);
  }
  // A value in `other_verb field=value` belongs to that verb's words.
  const theirs = new Set<string>();
  for (const m of text.matchAll(/\b([a-z][a-z0-9_]*)\s+[a-z][a-z0-9_]*=([a-z][a-z0-9_]*)/g)) {
    const named = ctx.verbs.get(m[1]);
    if (named && named !== verb && vocabulary(named, ctx).has(m[2])) theirs.add(m[2]);
  }
  // Every snake_case word: a field, op, value or verb.
  for (const m of text.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g)) {
    if (/^(ps|gimp|pc)_/.test(m[0]) || theirs.has(m[0])) continue;
    if (!words.has(m[0])) out.push(`${where}: "${m[0]}" is no field, op, value or verb here`);
  }
  // `field=value`, optionally after a verb name: a field of that verb (or of this one).
  for (const m of text.matchAll(/(?:\b([a-z][a-z0-9_]*)\s+)?\b([a-z][a-z0-9_]*)=/g)) {
    const named = m[1] ? ctx.verbs.get(m[1]) : undefined;
    const target = named ?? verb;
    if (!(m[2] in propsOf(target))) {
      out.push(`${where}: "${m[2]}=" is no field of ${target.name}`);
    }
  }
  return out;
}

export function lintVerb(verb: VerbSpec, ctx: LintContext): string[] {
  const out: string[] = [];
  const props = propsOf(verb);
  const at = (what: string) => `${verb.name} ${what}`;

  const cap = verb.guide ? GUIDED_DESCRIPTION_CAP : DESCRIPTION_CAP;
  if (verb.description.length > cap) {
    out.push(at(`description is ${verb.description.length} chars (cap ${cap})`));
  }
  if (verb.guide) {
    for (const [k, s] of Object.entries(servedProperties(verb, props))) {
      const text = String((s as Schema).description ?? '');
      const takers = takersIn(
        text,
        verb.ops.map((o) => o.name)
      ).join(', ');
      const d = takers ? text.slice(takers.length + 2) : text;
      if (d.length > GUIDED_FIELD_CAP) {
        out.push(at(`field ${k} serves ${d.length} chars (cap ${GUIDED_FIELD_CAP})`));
      }
    }
    for (const k of Object.keys(verb.guide.short ?? {})) {
      if (!(k in props)) out.push(at(`guide short line for ${k}, which is no field`));
    }
  }
  out.push(...textProblems(at('description'), verb.description, verb, ctx));

  for (const [k, s] of Object.entries(props)) {
    const desc = typeof s.description === 'string' ? s.description : '';
    if (k !== verb.opField && !desc) out.push(at(`field ${k} has no description`));
    if (desc.length > FIELD_DESCRIPTION_CAP) {
      out.push(at(`field ${k} description is ${desc.length} chars (cap ${FIELD_DESCRIPTION_CAP})`));
    }
    out.push(...textProblems(at(`field ${k}`), desc, verb, ctx));
    const types = [s.type ?? []].flat();
    const numeric = types.includes('number') || types.includes('integer');
    const bounded = s.minimum !== undefined && s.maximum !== undefined;
    if (numeric && !s.enum && !bounded && !UNIT_WORDS.test(desc)) {
      out.push(at(`field ${k} is a number with no unit or range`));
    }
  }

  if (verb.opField && !(verb.opField in props))
    out.push(at(`op field ${verb.opField} not in schema`));

  if (listsOpFields(verb)) {
    const used = new Set<string>([...(verb.opField ? [verb.opField] : []), ...(verb.common ?? [])]);
    for (const c of verb.common ?? []) {
      if (!(c in props)) out.push(at(`common field ${c} not in schema`));
    }
    for (const o of verb.ops) {
      if (!o.summary) out.push(at(`op ${o.name} has no summary`));
      if (o.summary?.includes('{'))
        out.push(at(`op ${o.name} summary has an example; use example`));
      for (const f of o.fields ?? []) {
        used.add(f);
        if (!(f in props)) out.push(at(`op ${o.name} field ${f} not in schema`));
      }
      for (const r of o.requires ?? []) {
        if (!o.fields?.includes(r) && !verb.common?.includes(r)) {
          out.push(at(`op ${o.name} requires ${r}, which it doesn't take`));
        }
      }
      if (!o.example && !(ctx.unbound?.(verb.name, o.name) ?? false)) {
        out.push(at(`op ${o.name} has no example`));
      }
    }
    for (const k of Object.keys(props)) {
      if (!used.has(k)) out.push(at(`field ${k} belongs to no op`));
    }
  }

  for (const o of verb.ops) {
    if (!o.example) continue;
    if (verb.opField && o.example[verb.opField] !== o.name) {
      out.push(at(`op ${o.name} example sets ${verb.opField}=${String(o.example[verb.opField])}`));
      continue;
    }
    try {
      checkVerbArgs(verb, o.name, o.example);
    } catch (e) {
      if (!(e instanceof VerbError)) throw e;
      out.push(at(`op ${o.name} example refused: ${e.message}`));
    }
  }
  return out;
}

export function lintCatalog(ctx: LintContext): string[] {
  return [...ctx.verbs.values()].flatMap((v) => lintVerb(v, ctx));
}

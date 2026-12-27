/**
 * The verb as the editors that are here can do it. A binding names the fields and the values its
 * editor has no control for (Binding.unsupportedFields, unsupportedValues), and the rules (needs/)
 * name more (withRuled); one that every editor here lacks is left out of what the verb offers, so
 * nobody asks for what is always refused.
 */
import { listsOpFields, opsTaking } from './define.js';
import { withoutNames } from './lean.js';
import { applies, type Fix } from './needs.js';
import { NEEDS } from './needs/index.js';
import type { Binding, EditorId, OpSpec, VerbSpec } from './types.js';

/** The fixes after which what was asked is not done. Under any other, asking for it works. */
const NOT_DONE: ReadonlySet<Fix['do']> = new Set(['drop', 'leave_out', 'ask']);

/**
 * `binding` with what the rules say `editor` can't do on this op whatever else the call holds,
 * beside what it declares itself: the `lacks` rules without a `when`. (No `takes` rule narrows
 * an editor's values without a condition.)
 */
export function withRuled(
  binding: Binding,
  verb: string,
  op: string,
  editor: EditorId | undefined
): Binding {
  const fields = new Set(binding.unsupportedFields);
  const values = new Map(Object.entries(binding.unsupportedValues ?? {}));
  for (const rule of NEEDS[verb]?.rules ?? []) {
    if (rule.kind !== 'lacks' || rule.when || !NOT_DONE.has(rule.fix.do)) continue;
    if (!applies(rule, op, editor)) continue;
    for (const f of rule.fields ?? []) fields.add(f);
    for (const [f, vs] of Object.entries(rule.values ?? {})) {
      if (!vs.some((v) => typeof v === 'boolean')) {
        values.set(f, [...new Set([...(values.get(f) ?? []), ...vs])]);
      }
      // A switch refused on one side has no use left, unless the call has to give it.
      else if (!vs.includes(undefined)) fields.add(f);
    }
  }
  if (!fields.size && !values.size) return binding;
  return {
    ...binding,
    unsupportedFields: [...fields],
    unsupportedValues: Object.fromEntries(values),
  };
}

/** `bindingsFor` gives an op's bindings in the editors that are here. */
export function withoutUnsupported(
  verb: VerbSpec,
  bindingsFor: (op: string) => readonly Binding[]
): VerbSpec {
  const bindings = new Map(verb.ops.map((o) => [o.name, bindingsFor(o.name)]));
  const runs = (op: string) => bindings.get(op)!.length > 0;
  const every = (op: string, test: (b: Binding) => boolean | undefined) => {
    const here = bindings.get(op)!;
    return here.length > 0 && here.every(test);
  };
  if (![...bindings.values()].flat().some((b) => b.unsupportedFields || b.unsupportedValues)) {
    return verb;
  }
  const byOp = listsOpFields(verb);
  const lacks = (op: string, field: string) =>
    every(op, (b) => b.unsupportedFields?.includes(field));
  const takers = (v: Pick<VerbSpec, 'ops' | 'common'>, field: string) =>
    byOp ? opsTaking(v, field) : v.ops;

  const ops: OpSpec[] = verb.ops.map((o) =>
    o.fields ? { ...o, fields: o.fields.filter((f) => !lacks(o.name, f)) } : o
  );
  const properties: Record<string, unknown> = {};
  const goneValues: Record<string, unknown[]> = {};
  for (const [field, value] of Object.entries(verb.input.properties ?? {})) {
    const p = value as Record<string, unknown>;
    if (field === verb.opField) {
      properties[field] = p;
      continue;
    }
    const before = takers(verb, field).map((o) => o.name);
    const after = takers({ ops, common: verb.common }, field)
      .map((o) => o.name)
      .filter((op) => !lacks(op, field));
    // An op no editor here runs says nothing about what a field is good for.
    if (before.some(runs) && !after.some(runs)) continue;
    if (before.length > 0 && after.length === 0) continue;
    const next = { ...p };
    // The text names the ops that take the field (defineVerb): those that are left. A common field's
    // names none, so it gets the few that don't.
    if (byOp && after.length < before.length && verb.common?.includes(field)) {
      const not = before.filter((op) => !after.includes(op)).join(', ');
      next.description = `${String(p.description ?? '')} Not for ${not}.`.trim();
    } else if (byOp && after.length < before.length) {
      const [was, now] = [before, after].map((names) => `${names.join(', ')}: `);
      const text = String(p.description ?? '');
      const rest = text.startsWith(was!) ? text.slice(was!.length) : text;
      next.description = rest.startsWith(now!) ? rest : now + rest;
    }
    const able = after.filter(runs);
    if (Array.isArray(p.enum) && able.length > 0) {
      const gone = p.enum.filter((v) =>
        able.every((op) => every(op, (b) => b.unsupportedValues?.[field]?.includes(v)))
      );
      if (gone.length > 0) {
        goneValues[field] = gone;
        next.enum = p.enum.filter((v) => !gone.includes(v));
      }
    }
    properties[field] = next;
  }

  // A field that is gone leaves the ops no editor here runs as well.
  const listed = ops.map((o) =>
    o.fields ? { ...o, fields: o.fields.filter((f) => f in properties) } : o
  );

  const kept = (op: string, field: string, v: unknown) =>
    (field === verb.opField || field in properties) &&
    !lacks(op, field) &&
    !goneValues[field]?.includes(v);
  return withoutMentions(verb, {
    ...verb,
    ops: listed.map((o) =>
      o.example
        ? {
            ...o,
            example: Object.fromEntries(
              Object.entries(o.example).flatMap(([f, v]) => {
                if (kept(o.name, f, v)) return [[f, v]];
                // One the op can't go without takes a value that is left.
                const left = (properties[f] as { enum?: unknown[] } | undefined)?.enum?.[0];
                return o.requires?.includes(f) && left !== undefined ? [[f, left]] : [];
              })
            ),
          }
        : o
    ),
    input: { ...verb.input, properties },
  });
}

/** Every action, field and value a verb has. */
function namesOf(verb: VerbSpec): Set<string> {
  return new Set([
    ...verb.ops.map((o) => o.name),
    ...Object.entries(verb.input.properties ?? {}).flatMap(([f, p]) => [
      f,
      ...(f === verb.opField ? [] : ((p as { enum?: unknown[] }).enum ?? []).map(String)),
    ]),
  ]);
}

interface Described {
  description?: unknown;
  properties?: Record<string, Described>;
}

/** `verb` with no words left about `gone`: in its text, its fields' and its actions'. */
function unsaid(verb: VerbSpec, gone: ReadonlySet<string>): VerbSpec {
  if (!gone.size) return verb;
  const clean = (p: Described): Described => ({
    ...p,
    ...(typeof p.description === 'string'
      ? { description: withoutNames(p.description, gone) }
      : {}),
    ...(p.properties
      ? {
          properties: Object.fromEntries(
            Object.entries(p.properties).map(([f, x]) => [f, clean(x)])
          ),
        }
      : {}),
  });
  const { properties } = clean({
    properties: (verb.input.properties ?? {}) as Described['properties'],
  });
  return {
    ...verb,
    description: withoutNames(verb.description, gone),
    ops: verb.ops.map((o) => (o.summary ? { ...o, summary: withoutNames(o.summary, gone) } : o)),
    input: { ...verb.input, properties },
  };
}

/** `now`, what is left of `was`, with no words about what isn't. */
export function withoutMentions(was: VerbSpec, now: VerbSpec): VerbSpec {
  const left = namesOf(now);
  return unsaid(now, new Set([...namesOf(was)].filter((name) => !left.has(name))));
}

export type Limits = Pick<Binding, 'unsupportedFields' | 'unsupportedValues'>;

/** The bindings with what each can't do on them, by verb and op. */
export function withLimits<B extends Partial<Record<string, Partial<Record<string, Binding>>>>>(
  bindings: B,
  limits: Record<string, Record<string, Limits>>
): B {
  const out = { ...bindings } as Record<string, Partial<Record<string, Binding>> | undefined>;
  for (const [verb, ops] of Object.entries(limits)) {
    const own = { ...out[verb] };
    for (const [op, limit] of Object.entries(ops)) {
      const b = own[op];
      if (!b) throw new Error(`limits name ${verb} ${op}, which has no binding`);
      own[op] = { ...b, ...limit };
    }
    out[verb] = own;
  }
  return out as B;
}

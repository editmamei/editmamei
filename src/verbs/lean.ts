/**
 * The last step of a served tool: say each thing once. A client puts the whole tool list in front
 * of the AI on every message, so whatever the schema already says is left out of the words, and
 * whatever the words say is left out of the schema. Nothing here changes what a call may contain:
 * calls are checked against the verb's own spec, and tool_guide gives every range in full.
 *
 * A pure function of the served tool, so a host that rewrites a tool's texts runs it on its own.
 */
import { takersIn } from './guide-text.js';
import type { Schema } from './schema-check.js';

export interface ServedTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

const OP_FIELDS = ['op', 'type', 'mode', 'what'];
/** "0-100", "-5 to 5", "-100 (cyan) to 100 (red)". */
const RANGE = /-?\d(?:[\d.,]*\d)?\s*(?:\([^)]*\)\s*)?(?:to|-|–)\s*-?\d(?:[\d.,]*\d)?/;
const POINT = /\[[a-z]\w*, [a-z]\w*\]/;
const HEX = /#(?:rrggbb|[0-9a-f]{6})/i;
/** What an op field says that its list of values doesn't. */
const OP_TEXT =
  /^(?:What to (?:do|read|select|fill|compare)|The (?:adjustment|effect))\. One per call\.$/;

const without = (s: Schema, ...keys: string[]): Schema =>
  Object.fromEntries(Object.entries(s).filter(([k]) => !keys.includes(k))) as Schema;

const isBox = (s: Schema): boolean => {
  const keys = Object.keys(s.properties ?? {});
  return keys.length === 4 && ['x', 'y', 'width', 'height'].every((k) => keys.includes(k));
};

/** The words of a text, a range counted as one: "0-100 percent." is "0-100" and "percent". */
const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/(-?\d[\d.,]*)\s*(?:to|–)\s*(-?\d)/g, '$1-$2')
    .split(/[^\w.-]+/)
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter(Boolean);

/**
 * Whether a nested field's text only gives a range the field around it gives already. Where that
 * one gives several ranges, it has to name the field, or nothing says which range is whose.
 */
function saidAround(name: string, text: string, told: string): boolean {
  if (!RANGE.test(text)) return false;
  const around = new Set([...wordsOf(told), ...wordsOf(name.replace(/_/g, ' ')), name]);
  const ranges = new Set(told.match(new RegExp(RANGE, 'g')));
  const which = ranges.size === 1 || new RegExp(`\\b${name}\\b`).test(told);
  return which && wordsOf(text).every((w) => around.has(w));
}

/** One field, at any depth. `told` is the text of the field around it. */
function leanField(field: Schema, told = ''): Schema {
  let s = field;
  const text = typeof s.description === 'string' ? s.description : '';
  const said = `${told} ${text}`;

  // A limit in the schema makes a strict client refuse what the engine would have put right.
  const wide = (s.minimum ?? 0) >= 0 && (s.minimum ?? 0) <= 1 && (s.maximum ?? Infinity) >= 1000;
  if (RANGE.test(said) || wide) s = without(s, 'minimum', 'maximum', 'exclusiveMinimum');
  if (s.pattern && HEX.test(said)) s = without(s, 'pattern');
  if ((s as { minLength?: number }).minLength === 1) s = without(s, 'minLength');

  if (s.properties) {
    const box = isBox(s);
    const nested = (k: string, v: Schema): Schema =>
      typeof v.description === 'string' && saidAround(k, v.description, text)
        ? without(v, 'description')
        : v;
    s = {
      ...s,
      properties: Object.fromEntries(
        Object.entries(s.properties).map(([k, v]) => [
          k,
          box ? without(v, 'description', 'minimum') : nested(k, leanField(v, said)),
        ])
      ),
    };
  }
  if (s.items) {
    const items = POINT.test(said) ? without(s.items, 'description') : s.items;
    s = { ...s, items: leanField(items, said) };
  }
  if (s.oneOf) s = { ...s, oneOf: s.oneOf.map((x) => leanField(x, said)) };
  return s;
}

/** The field that picks a tool's action, and its values. */
export function actionsOf(tool: ServedTool): { field: string; ops: string[] } | undefined {
  const props = (tool.inputSchema.properties ?? {}) as Record<string, Schema>;
  for (const field of OP_FIELDS) {
    const values = props[field]?.enum;
    if (Array.isArray(values)) return { field, ops: values.map(String) };
  }
  return undefined;
}

/** A list of values this long is given once in a tool: a later field with the same list names the first. */
const LONG_LIST = 8;

function listedOnce(properties: Record<string, Schema>): Record<string, Schema> {
  const seen = new Map<string, string>();
  return Object.fromEntries(
    Object.entries(properties).map(([k, s]) => {
      if (!s.enum || s.enum.length < LONG_LIST) return [k, s];
      const list = JSON.stringify(s.enum);
      const first = seen.get(list);
      if (first === undefined) {
        seen.set(list, k);
        return [k, s];
      }
      const text = typeof s.description === 'string' ? `${s.description} ` : '';
      return [k, { ...without(s, 'enum'), description: `${text}One of the values of ${first}.` }];
    })
  );
}

/** Which actions take a field, said the short way: once, and by the few that don't when most do. */
function takersOnce(text: string, { field, ops }: { field: string; ops: string[] }): string {
  const takers = takersIn(text, ops);
  if (!takers.length) return text;
  const lead = `${takers.join(', ')}: `;
  const rest = text.slice(lead.length);
  if (takers.length === 1 && new RegExp(`^${takers[0]}[:,] `).test(rest)) return rest;
  const others = ops.filter((op) => !takers.includes(op));
  const but = `every ${field} but ${others.join(', ')}: `;
  return others.length > 0 && but.length < lead.length ? but + rest : text;
}

/** An object whose text names every key and whose values are all alike gives that value once. */
function alikeOnce(s: Schema): Schema {
  const entries = Object.entries(s.properties ?? {});
  const text = String(s.description ?? '');
  const [first] = entries.map(([, v]) => JSON.stringify(v));
  const alike =
    entries.length > 3 &&
    !s.required &&
    entries.every(([k, v]) => JSON.stringify(v) === first && new RegExp(`\\b${k}\\b`).test(text));
  if (!alike) return s;
  return { ...without(s, 'properties'), additionalProperties: entries[0]![1] } as Schema;
}

/** The tool as served: its texts and its schema without what the other already says. */
export function leanTool<T extends ServedTool>(tool: T): T {
  const actions = actionsOf(tool);
  const properties = listedOnce(
    Object.fromEntries(
      Object.entries((tool.inputSchema.properties ?? {}) as Record<string, Schema>).map(
        ([k, v]) => {
          const s = alikeOnce(leanField(v));
          if (k === actions?.field)
            return [k, OP_TEXT.test(String(s.description)) ? without(s, 'description') : s];
          return typeof s.description === 'string' && actions
            ? [k, { ...s, description: takersOnce(s.description, actions) }]
            : [k, s];
        }
      )
    )
  );
  // A line that only lists the actions is the op field's own list of values.
  const listed = actions && `${actions.field}: ${actions.ops.join(', ')}.`;
  const description = tool.description
    ?.split('\n')
    .filter((l) => l !== listed)
    .join('\n');
  return {
    ...tool,
    ...(description === undefined ? {} : { description }),
    inputSchema: { ...tool.inputSchema, properties },
  };
}

/** The end of a sentence, or of a clause set off by a semicolon. */
const CLAUSE = /(?<=[.;])\s+/;

/**
 * A text without the sentences and clauses that name something a tool no longer has: a field, a
 * value or an action an editor or a host leaves out. Only names with an underscore are looked for:
 * the others are ordinary words too. An example loses the fields it can no longer give.
 */
export function withoutNames(text: string, gone: ReadonlySet<string>): string {
  const names = [...gone].filter((n) => n.includes('_'));
  if (!names.length) return text;
  const says = new RegExp(`\\b(?:${names.join('|')})\\b`);
  return text
    .split('\n')
    .map((line) => {
      if (!says.test(line)) return line;
      const example = /^Example: (\{.*\})$/.exec(line)?.[1];
      if (example) {
        const args = Object.entries(JSON.parse(example) as Record<string, unknown>);
        return `Example: ${JSON.stringify(Object.fromEntries(args.filter(([k]) => !gone.has(k))))}`;
      }
      const lead = /^- \w+: /.exec(line)?.[0] ?? '';
      const left = line
        .slice(lead.length)
        .split(CLAUSE)
        .filter((part) => !says.test(part));
      return left.length ? lead + left.join(' ').replace(/;$/, '.') : line;
    })
    .join('\n');
}

/** Every field and value a schema has, at any depth, added to `into`. */
export function namesIn(schema: unknown, into: Set<string>): void {
  const s = schema as Schema;
  for (const v of s.enum ?? []) into.add(String(v));
  for (const [field, p] of Object.entries(s.properties ?? {})) {
    into.add(field);
    namesIn(p, into);
  }
  if (s.items) namesIn(s.items, into);
  for (const one of s.oneOf ?? []) namesIn(one, into);
}

/** The tool with no words left about `gone`, in its text and its fields'. */
export function toolWithoutNames<T extends ServedTool>(tool: T, gone: ReadonlySet<string>): T {
  if (![...gone].some((n) => n.includes('_'))) return tool;
  const clean = (s: Schema): Schema => ({
    ...s,
    ...(typeof s.description === 'string'
      ? { description: withoutNames(s.description, gone) }
      : {}),
    ...(s.properties
      ? {
          properties: Object.fromEntries(
            Object.entries(s.properties).map(([f, p]) => [f, clean(p)])
          ),
        }
      : {}),
    ...(s.items ? { items: clean(s.items) } : {}),
  });
  return {
    ...tool,
    ...(tool.description === undefined
      ? {}
      : { description: withoutNames(tool.description, gone) }),
    inputSchema: clean(tool.inputSchema as Schema) as Record<string, unknown>,
  };
}

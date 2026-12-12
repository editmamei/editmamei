/**
 * Generated verbs (catalog.ts GENERATED): the schema of the tool they replace in their primary
 * editor, with that editor's own document field swapped for `document`. The primary editor runs
 * it as a passthrough. Another editor runs it only where its tool has the same discriminator value,
 * and every call there is checked field by field: a field that editor's tool lacks is refused,
 * never silently dropped.
 */
import type { ObjectSchema, ToolSpec } from '../core/tool-registry.js';
import type { GeneratedVerb } from './catalog.js';
import { refuseFields } from './adapters/util.js';
import { guidePointer } from './guide-text.js';
import { legacyToVerb } from './legacy.js';
import { SHARED_ARGS } from './shared-args.js';
import type { Binding, BindContext, EditorId, VerbSpec } from './types.js';

/** The field each editor's tools use for the document, when they take it directly. */
export const DOC_FIELD: Partial<Record<EditorId, string>> = {
  gimp: 'image',
  photocraft: 'document',
};

const DISCRIMINATORS = ['op', 'mode', 'type', 'what', 'kind', 'method'];

export interface GeneratedResult {
  verb: VerbSpec;
  bindings: Partial<Record<EditorId, Record<string, Binding>>>;
}

function stripDocField(schema: ObjectSchema, editor: EditorId): ObjectSchema {
  const field = DOC_FIELD[editor];
  const properties = { ...(schema.properties ?? {}) };
  if (field) delete properties[field];
  const required = (schema.required ?? []).filter((r) => r !== field);
  const { required: _drop, ...rest } = schema;
  return { ...rest, type: 'object', properties, ...(required.length ? { required } : {}) };
}

function discriminator(schema: ObjectSchema): { field: string; values: string[] } | undefined {
  const props = (schema.properties ?? {}) as Record<string, { enum?: unknown[]; type?: unknown }>;
  for (const f of DISCRIMINATORS) {
    const p = props[f];
    if (
      p?.enum &&
      p.enum.every((v) => typeof v === 'string') &&
      (schema.required ?? []).includes(f)
    ) {
      return { field: f, values: p.enum as string[] };
    }
  }
  return undefined;
}

/** The schema with one property renamed (and in `required`). */
function renameField(schema: ObjectSchema, from: string, to: string): ObjectSchema {
  const properties = { ...(schema.properties ?? {}) };
  properties[to] = properties[from];
  delete properties[from];
  const required = schema.required?.map((r) => (r === from ? to : r));
  return { ...schema, properties, ...(required ? { required } : {}) };
}

/** The primary's discriminator field in a secondary tool, when it holds a string enum there. */
function sameField(
  schema: ObjectSchema,
  field: string
): { field: string; values: string[] } | undefined {
  const p = (schema.properties ?? {})[field] as { enum?: unknown[] } | undefined;
  return p?.enum && p.enum.every((v) => typeof v === 'string')
    ? { field, values: p.enum as string[] }
    : undefined;
}

/** Make a description neutral: drop editor prefixes and name verbs instead of legacy tools. */
export function neutralDescription(text: string): string {
  return text
    .replace(/^Headless GIMP:\s*/i, '')
    .replace(/\b(ps|gimp|pc)_[a-z_]+\b/g, (name) => legacyToVerb(name) ?? name);
}

function passthrough(
  editor: EditorId,
  tool: string,
  schema: ObjectSchema,
  verb: string,
  rename?: { from: string; to: string }
): Binding {
  const field = DOC_FIELD[editor];
  const shared = SHARED_ARGS[verb]?.[editor];
  const allowed = Object.keys(schema.properties ?? {})
    .filter((k) => k !== field)
    .map((k) => (rename && k === rename.to ? rename.from : k))
    .concat(Object.keys(shared?.accepts ?? {}));
  return {
    tool,
    async run(a: Record<string, unknown>, ctx: BindContext) {
      refuseFields(editor, verb, a, allowed);
      const args = shared ? await shared.run({ ...a }, ctx) : { ...a };
      if (rename && rename.from in args) {
        args[rename.to] = args[rename.from];
        delete args[rename.from];
      }
      if (field && ctx.doc) args[field] = Number(ctx.doc.id);
      return ctx.invoke(tool, args);
    },
  };
}

/**
 * Build a generated verb from the tool specs registered now. Undefined when no editor's tool is
 * registered yet (a Pro tool before the module loads): `refresh` tries again later.
 */
export function buildGenerated(
  g: GeneratedVerb,
  spec: (tool: string) => ToolSpec | undefined
): GeneratedResult | undefined {
  const editors = Object.keys(g.from) as EditorId[];
  const primaryEditor = editors.find((e) => spec(g.from[e]!) !== undefined);
  if (!primaryEditor) return undefined;
  const primaryTool = g.from[primaryEditor]!;
  const primarySpec = spec(primaryTool)!;
  let input = stripDocField(primarySpec.inputSchema, primaryEditor);
  const named = g.opFields?.[primaryEditor];
  const own = (named ? sameField(input, named) : undefined) ?? discriminator(input);
  // The op field is the first editor's (catalog opFields), so the verb keeps one shape whichever
  // editor is loaded; a primary that names it otherwise is bound with the field renamed.
  const field = g.opFields?.[editors[0]] ?? own?.field;
  const disc = own && field ? { field, values: own.values } : undefined;
  const primaryRename =
    own && field && own.field !== field ? { from: field, to: own.field } : undefined;
  if (primaryRename) input = renameField(input, primaryRename.to, primaryRename.from);
  const opNames = disc ? disc.values : ['default'];

  const scope: VerbSpec['scope'] =
    g.scope ??
    (g.name === 'new_canvas'
      ? 'opens'
      : DOC_FIELD[primaryEditor] &&
          !(primarySpec.inputSchema.properties ?? {})[DOC_FIELD[primaryEditor]!]
        ? 'none'
        : 'document');

  const neutral = neutralDescription(primarySpec.description ?? g.title);
  const verb: VerbSpec = {
    name: g.name,
    family: g.family,
    title: g.title,
    description: g.guide
      ? (g.description ?? neutral) + guidePointer(g.name)
      : (g.description ?? neutral),
    // A guided verb's short description is written by hand; the tool's own full text moves into
    // its guide, so nothing it says is lost.
    ...(g.guide
      ? {
          guide: {
            ...g.guide,
            notes: [...(g.description ? [neutral] : []), ...(g.guide.notes ?? [])],
          },
        }
      : {}),
    opField: disc?.field,
    ops: opNames.map((name) => ({ name, consistency: g.consistency ?? 'n/a' })),
    input,
    scope,
    readOnly: primarySpec.annotations?.readOnlyHint === true,
    // Absent unless the tool said true: the verb's hint then reads destructive unless read-only.
    ...(primarySpec.annotations?.destructiveHint === true ? { destructive: true } : {}),
    activity: g.activity,
    replaces: [...Object.values(g.from), ...(g.alsoReplaces ?? [])] as string[],
  };

  // Every editor's tool contributes: values only a secondary editor has become native ops (that
  // editor's own meaning), and its fields join the schema, so nothing a current tool does is
  // lost. A secondary whose discriminator has another name is bound with the field renamed.
  const bindings: GeneratedResult['bindings'] = {};
  const properties: Record<string, unknown> = { ...(input.properties ?? {}) };
  for (const editor of editors) {
    const tool = g.from[editor]!;
    const s = spec(tool);
    if (!s) continue;
    const schema = stripDocField(s.inputSchema, editor);
    const ops: Record<string, Binding> = {};
    let rename: { from: string; to: string } | undefined;
    if (editor === primaryEditor || !disc) {
      if (editor !== primaryEditor && discriminator(schema)) continue;
      rename = editor === primaryEditor ? primaryRename : undefined;
      for (const op of opNames) ops[op] = passthrough(editor, tool, schema, g.name, rename);
      for (const [k, v] of Object.entries(schema.properties ?? {})) {
        if (k !== rename?.to && !(k in properties)) properties[k] = v;
      }
    } else {
      const named2 = g.opFields?.[editor];
      const theirs =
        (named2 ? sameField(schema, named2) : undefined) ??
        sameField(schema, disc.field) ??
        discriminator(schema);
      if (!theirs) continue;
      rename = theirs.field !== disc.field ? { from: disc.field, to: theirs.field } : undefined;
      for (const value of theirs.values) {
        ops[value] = passthrough(editor, tool, schema, g.name, rename);
        if (!verb.ops.some((o) => o.name === value)) {
          verb.ops.push({ name: value, consistency: 'n/a', native: true });
        }
      }
      for (const [k, v] of Object.entries(schema.properties ?? {})) {
        if (k === theirs.field || k in properties) continue;
        properties[k] = v;
      }
    }
    // Shared ops this editor runs through an adapter (shared-args.ts), on its own tool. They are
    // shared meaning, not native, even when the editor that defines them isn't loaded.
    if (disc) {
      for (const value of SHARED_ARGS[g.name]?.[editor]?.ops ?? []) {
        ops[value] ??= passthrough(editor, tool, schema, g.name, rename);
        if (!verb.ops.some((o) => o.name === value)) {
          verb.ops.push({ name: value, consistency: g.consistency ?? 'n/a' });
        }
      }
    }
    if (Object.keys(ops).length) bindings[editor] = ops;
  }
  if (disc && properties[disc.field]) {
    properties[disc.field] = {
      ...(properties[disc.field] as Record<string, unknown>),
      enum: verb.ops.map((o) => o.name),
    };
  }
  // Shared fields (shared-args.ts) are part of the verb whichever editor is primary, so the
  // schema doesn't change with the editors that happen to be loaded.
  let required = input.required;
  for (const [editor, shared] of Object.entries(SHARED_ARGS[g.name] ?? {})) {
    if (!shared || !bindings[editor as EditorId]) continue;
    for (const [k, v] of Object.entries(shared.accepts)) if (!(k in properties)) properties[k] = v;
    if (required && shared.optional)
      required = required.filter((r) => !shared.optional!.includes(r));
  }
  const { required: _primaryRequired, ...base } = input;
  verb.input = { ...base, properties, ...(required?.length ? { required } : {}) };
  return { verb, bindings };
}

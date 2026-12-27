/**
 * Editor-native ops (catalog `native`): what a replaced tool can do that the verb doesn't
 * normalize yet. Each value of that tool's own discriminator becomes an op on the verb, run as a
 * passthrough with the tool's own fields. Nothing a current tool does is lost on the verb
 * surface; the op is marked native, so the catalog says it means one editor's thing, not a shared
 * one. Normalized ops win a name clash, and Phase 3 turns natives into normalized ops one by one.
 */
import type { ObjectSchema, ToolSpec } from '../core/tool-registry.js';
import { refuseFields } from './adapters/util.js';
import { DOC_FIELD } from './generate.js';
import type { Binding, BindContext, EditorId, NativeSource, OpSpec, VerbSpec } from './types.js';

const snake = (v: string) => v.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export interface NativeResult {
  /** The verb with native ops and their tools' fields added. */
  verb: VerbSpec;
  bindings: Partial<Record<EditorId, Record<string, Binding>>>;
}

function opName(src: NativeSource, value: string): string {
  return `${src.prefix ?? ''}${src.snake ? snake(value) : value}`;
}

function nativeBinding(
  verb: VerbSpec,
  op: string,
  src: NativeSource,
  value: string | undefined,
  schema: ObjectSchema
): Binding {
  const docField = DOC_FIELD[src.editor];
  const allowed = Object.keys(schema.properties ?? {}).filter(
    (k) => k !== docField && k !== src.field
  );
  return {
    tool: src.tool,
    run(a: Record<string, unknown>, ctx: BindContext) {
      const args: Record<string, unknown> = { ...a };
      if (verb.opField) delete args[verb.opField];
      refuseFields(src.editor, `${verb.name} ${op}`, args, allowed);
      if (src.field && value !== undefined) args[src.field] = value;
      if (docField && ctx.doc) args[docField] = Number(ctx.doc.id);
      return ctx.invoke(src.tool, args);
    },
  };
}

/**
 * Add the native ops of `verb` from the tools registered now. Returns the verb unchanged when it
 * declares none or none of their tools is registered.
 */
export function withNativeOps(
  verb: VerbSpec,
  spec: (tool: string) => ToolSpec | undefined
): NativeResult {
  const bindings: NativeResult['bindings'] = {};
  if (!verb.native?.length || !verb.opField) return { verb, bindings };
  const ops: OpSpec[] = [...verb.ops];
  const taken = new Set(ops.map((o) => o.name));
  const properties: Record<string, unknown> = { ...(verb.input.properties ?? {}) };

  for (const src of verb.native) {
    const s = spec(src.tool);
    if (!s) continue;
    const schema = s.inputSchema;
    const props = (schema.properties ?? {}) as Record<string, { enum?: unknown[] }>;
    const values: (string | undefined)[] = src.field
      ? ((props[src.field]?.enum ?? []) as string[]).filter((v) => !src.exclude?.includes(v))
      : [undefined];
    let added = false;
    for (const value of values) {
      const name = value === undefined ? src.op! : opName(src, value);
      const own = (bindings[src.editor] ??= {});
      if (own[name]) continue;
      if (taken.has(name) && !ops.find((o) => o.name === name)?.native) continue;
      own[name] = nativeBinding(verb, name, src, value, schema);
      if (!taken.has(name)) {
        ops.push({ name, consistency: 'n/a', native: true });
        taken.add(name);
      }
      added = true;
    }
    if (!added) continue;
    const docField = DOC_FIELD[src.editor];
    for (const [k, v] of Object.entries(props)) {
      if (k === src.field || k === docField || k in properties) continue;
      properties[k] = v;
    }
  }

  const opProp = properties[verb.opField] as Record<string, unknown> | undefined;
  if (opProp) {
    properties[verb.opField] = {
      ...opProp,
      enum: ops.map((o) => o.name),
      description:
        `${typeof opProp.description === 'string' ? `${opProp.description} ` : ''}` +
        'Values past the shared ones run one editor’s own tool with that tool’s fields; tool_guide says which editor has each.',
    };
  }
  return {
    verb: { ...verb, ops, input: { ...verb.input, properties } },
    bindings,
  };
}

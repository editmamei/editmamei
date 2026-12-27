/**
 * Runs one verb call through the verb layer's checks and an editor's binding, against stand-in
 * editors, and says how it was refused. Used to try many calls quickly (needs.test.ts): what an
 * editor refuses because of the call itself shows up here, before anything reaches an editor.
 */
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { checkVerbArgs, normalizeCall } from '@editmamei/verbs/check-args.ts';
import { gimpAdapter, resetGimpSelections } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { schemaProblems, type Schema } from '@editmamei/verbs/schema-check.ts';
import { EditmameiServer } from '@editmamei/core/server.ts';
import {
  VerbError,
  type BindContext,
  type EditorAdapter,
  type VerbSpec,
} from '@editmamei/verbs/types.ts';
import { resolvePlaces } from '@editmamei/verbs/places.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { looksLikePath } from '@editmamei/utils/local-path.ts';
import { withBeside, withPhotoCraftBeside } from '../fixtures/beside.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';
import { BEFORE, LAYERS, SETUP } from '../fixtures/photocraft-examples.ts';

export const PROBED: readonly EditorAdapter[] = [photoshopAdapter, gimpAdapter, photocraftAdapter];

export type Args = Record<string, unknown>;

export interface Refusal {
  code: string;
  message: string;
  fields?: readonly string[];
}

export function verbNamed(name: string): VerbSpec {
  const verb = CORE_VERBS.find((v) => v.name === name);
  if (!verb) throw new Error(`no verb ${name}`);
  return verb;
}

/** An op's example, as a computer's own editor is shown it. */
export function exampleOf(verb: VerbSpec, op: string): Args {
  const example = verb.ops.find((o) => o.name === op)?.example ?? {};
  return structuredClone(resolvePlaces(example, { places: new Set(['desktop'] as const) }) as Args);
}

/** One usable value for a field: from an example that sets it, else made from its schema. */
export function sampleOf(verb: VerbSpec, op: string, field: string): unknown {
  const own = exampleOf(verb, op)[field];
  if (own !== undefined) return own;
  for (const o of verb.ops) {
    const v = exampleOf(verb, o.name)[field];
    if (v !== undefined) return v;
  }
  return fromSchema((verb.input.properties as Record<string, Schema>)[field]!, field);
}

function fromSchema(s: Schema, field: string): unknown {
  if (s.enum) return s.enum[0];
  if (s.oneOf) return fromSchema(s.oneOf[0]!, field);
  const type = [s.type ?? 'string'].flat()[0];
  if (type === 'boolean') return true;
  if (type === 'number' || type === 'integer') {
    const lo = s.minimum ?? 1;
    // An id's limit is only the largest number there is: a small one is the usual.
    const hi = (s.maximum ?? Infinity) > 1e6 ? Math.max(lo + 10, 10) : s.maximum!;
    const mid = lo + (hi - lo) / 3;
    return type === 'integer' ? Math.round(mid) : Math.round(mid * 100) / 100;
  }
  if (type === 'array') {
    const n = Math.max(s.minItems ?? 1, 1);
    return Array.from({ length: n }, (_, i) => {
      const v = fromSchema(s.items ?? { type: 'number' }, field);
      return typeof v === 'number' ? v + i : v;
    });
  }
  if (type === 'object') {
    const need = s.required ?? Object.keys(s.properties ?? {});
    return Object.fromEntries(
      need.map((k) => [k, fromSchema(s.properties?.[k] ?? { type: 'number' }, k)])
    );
  }
  if (s.pattern?.includes('#')) return '#336699';
  if (/color/.test(field)) return '#336699';
  if (/document$/.test(field)) return 'pc:1';
  if (/file|path$|lut/.test(field)) return 'C:/Photos/a.png';
  return 'Photo';
}

/** Whether `editor` has a binding for the op. */
export function runsIn(editor: EditorAdapter, verb: string, op: string): boolean {
  return editor.bindings[verb]?.[op] !== undefined;
}

let schemas: Map<string, Schema> | undefined;

/** Why an editor's own tool would refuse its arguments, as the server checks them before it runs. */
function refusedByTool(tool: string, args: Args): string | undefined {
  if (!schemas) {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: { list(): { name: string; inputSchema: Schema }[] };
    };
    schemas = new Map(server.toolRegistry.list().map((x) => [x.name, x.inputSchema]));
  }
  return schemaProblems(args, schemas.get(tool))[0];
}

/** Puts what the call works on in PhotoCraft's stand-in; the caller takes it away again. */
export async function setStage(
  editor: EditorAdapter,
  verb: string,
  op: string,
  ctx: BindContext
): Promise<void> {
  if (editor.editor !== 'photocraft') return;
  const key = `${verb} ${op}`;
  const { backend } = fakePhotoCraft({ mode: 'headless', layers: LAYERS, ...SETUP[key] });
  // The calls carry Windows paths, which a Mac would read as names inside the output folder.
  backend.insideWriteRoot = (p) => !looksLikePath(p);
  setPhotoCraft(backend);
  for (const [v, o, a] of BEFORE[key] ?? []) {
    await photocraftAdapter.bindings[v]![o]!.run(checkVerbArgs(verbNamed(v), o, a), ctx);
  }
}

/** How a call is refused, or undefined when it isn't. A plain error is a fault in the engine. */
export async function probe(
  editor: EditorAdapter,
  verb: VerbSpec,
  op: string,
  given: Args
): Promise<Refusal | undefined> {
  const binding = editor.bindings[verb.name]?.[op];
  if (!binding) throw new Error(`${editor.editor} has no ${verb.name} ${op}`);
  resetGimpSelections();
  const answer = (): ToolResult => ({
    content: [{ type: 'text', text: 'ok' }],
    structuredContent: {},
  });
  const ctx: BindContext = {
    doc: { editor: editor.editor, id: editor.editor === 'photocraft' ? '0' : '1' },
    has: () => editor.editor !== 'photocraft',
    invoke: async (tool, args) => {
      const wrong = refusedByTool(tool, args);
      if (wrong) throw new VerbError(`${tool}: ${wrong}`, 'bad_input');
      return answer();
    },
    executeScript: async () => ({}),
  };
  await setStage(editor, verb.name, op, ctx);
  const runs =
    op === 'cut_out'
      ? (editor === photocraftAdapter ? withPhotoCraftBeside : withBeside)(ctx)
      : ctx;
  try {
    const raw = normalizeCall(verb, verb.opField ? { [verb.opField]: op, ...given } : given);
    const checked = checkVerbArgs(verb, op, raw);
    await binding.run(verb.prepare ? verb.prepare(op, checked) : checked, runs);
    return undefined;
  } catch (e) {
    if (e instanceof VerbError) {
      const fields = e.extra.fields as readonly string[] | undefined;
      return { code: String(e.code), message: e.message, ...(fields ? { fields } : {}) };
    }
    return { code: 'fault', message: e instanceof Error ? e.message : String(e) };
  } finally {
    setPhotoCraft(undefined);
  }
}

/** probe for a call as an AI sends it, its op among its fields. */
export async function probeCall(
  editor: EditorAdapter,
  verb: VerbSpec,
  given: Args
): Promise<Refusal | undefined> {
  if (!verb.opField) return probe(editor, verb, 'default', given);
  const op = normalizeCall(verb, given)[verb.opField];
  if (typeof op !== 'string' || !verb.ops.some((o) => o.name === op)) {
    return { code: 'unsupported_op', message: `no op ${String(op)}`, fields: [verb.opField] };
  }
  return probe(editor, verb, op, given);
}

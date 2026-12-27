/**
 * The tool list with one editor: it offers no field and no value that the rules say this editor
 * lacks whatever else the call holds, and what is left out for an editor is really refused or
 * dropped when a call asks for it. A field that only ops without a binding in the editor take is
 * outside this: the list keeps what another editor's ops take.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { resolveEditorRegistration } from '@editmamei/backends/detect-editors.ts';
import { EditmameiServer } from '@editmamei/core/server.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { withRuled } from '@editmamei/verbs/limits.ts';
import { unmet } from '@editmamei/verbs/needs.ts';
import { NEEDS } from '@editmamei/verbs/needs/index.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import type { EditorAdapter, VerbSpec } from '@editmamei/verbs/types.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { engineCall, type Outcome } from './engine-call.ts';
import { exampleOf, PROBED, runsIn, sampleOf, type Args } from './probe.ts';

// One test makes every call of an editor, which can take a slow machine longer than the usual limit.
vi.setConfig({ testTimeout: 120_000 });
setRawMachine(() => ({
  discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
  libraw: undefined,
}));
setPathPlatformForTests('win32');
afterAll(() => {
  setRawMachine(undefined);
  setPathPlatformForTests(undefined);
  setPhotoCraft(undefined);
  vi.unstubAllEnvs();
});
useSessionLogSandbox();

interface Schema {
  type?: string;
  enum?: unknown[];
}
interface Listed {
  name: string;
  inputSchema: { properties?: Record<string, Schema> };
}

/** tools/list as a session with this editor alone has it. */
function listedFor(editor: 'photoshop' | 'gimp' | 'photocraft'): Listed[] {
  vi.stubEnv('EDITMAMEI_PHOTOCRAFT', editor === 'photocraft' ? 'headless' : 'off');
  setPhotoCraft(undefined);
  const server = new EditmameiServer({
    editors: resolveEditorRegistration({ gimp: null, timedOut: false }, editor),
  }) as unknown as { advertisedTools(): Listed[] };
  return server.advertisedTools();
}

const props = (verb: VerbSpec) => (verb.input.properties ?? {}) as Record<string, Schema>;

/** The fields an op takes, the op field aside. */
function fieldsOf(verb: VerbSpec, op: string): string[] {
  const own = verb.ops.find((o) => o.name === op)!.fields;
  const all = own ? [...own, ...(verb.common ?? [])] : Object.keys(props(verb));
  return [...new Set(all)].filter((f) => f !== verb.opField && f in props(verb));
}

/** Values to try for a field: every listed one, both sides of a switch, else one that fits. */
function values(verb: VerbSpec, op: string, field: string): unknown[] {
  const s = props(verb)[field]!;
  return s.enum ?? (s.type === 'boolean' ? [true, false] : [sampleOf(verb, op, field)]);
}

/** Whether a rule with no condition says this editor can't do `field` set to `value`. */
function lacked(verb: VerbSpec, op: string, e: EditorAdapter, field: string, value: unknown) {
  return unmet(NEEDS[verb.name], op, { [field]: value }, { editor: e.editor }).some(
    ({ need, fields }) =>
      (need.kind === 'lacks' || (need.kind === 'takes' && need.editors && need.values)) &&
      !need.when &&
      ['drop', 'leave_out', 'ask'].includes(need.fix.do) &&
      fields.includes(field)
  );
}

function lackedField(verb: VerbSpec, op: string, e: EditorAdapter, field: string): boolean {
  const no = (v: unknown) => lacked(verb, op, e, field, v);
  // A switch refused on one side has no use, unless the call has to give it.
  if (props(verb)[field]!.type === 'boolean') return (no(true) || no(false)) && !no(undefined);
  return values(verb, op, field).every(no);
}

const ran = (): ToolResult => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} });

/** Whether the call was refused for `field`, or ran without `value` and said so. */
function notDone(r: Outcome, verb: string, field: string, value: unknown): boolean {
  if (r.refused) {
    return (
      r.code === 'unsupported_field' || r.text.includes(field) || r.text.includes(String(value))
    );
  }
  const reached = r.ran.some(
    (x) => x.verb === verb && JSON.stringify(x.args[field]) === JSON.stringify(value)
  );
  return !reached && r.adjusted.length + r.notDone.length > 0;
}

describe.each(PROBED.map((e) => [e.editor, e] as const))('with %s alone', (name, editor) => {
  const tools = listedFor(name as 'photoshop' | 'gimp' | 'photocraft');

  it('the list offers no field or value the editor lacks', () => {
    const offered: string[] = [];
    let tried = 0;
    for (const verb of CORE_VERBS) {
      const tool = tools.find((t) => t.name === verb.name);
      if (!tool) continue;
      for (const [field, schema] of Object.entries(tool.inputSchema.properties ?? {})) {
        if (field === verb.opField || !(field in props(verb))) continue;
        const takers = verb.ops
          .map((o) => o.name)
          .filter((op) => runsIn(editor, verb.name, op) && fieldsOf(verb, op).includes(field));
        if (!takers.length) continue;
        tried += 1;
        const able = takers.filter((op) => !lackedField(verb, op, editor, field));
        if (!able.length) offered.push(`${verb.name}.${field}`);
        for (const v of able.length ? (schema.enum ?? []) : []) {
          if (able.every((op) => lacked(verb, op, editor, field, v))) {
            offered.push(`${verb.name}.${field}=${String(v)}`);
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(100);
    expect(offered).toEqual([]);
  });

  it('what is left out is refused or dropped when a call asks for it', async () => {
    const done: string[] = [];
    let tried = 0;
    for (const verb of CORE_VERBS) {
      for (const { name: op } of verb.ops) {
        if (!runsIn(editor, verb.name, op)) continue;
        const b = withRuled(editor.bindings[verb.name]![op]!, verb.name, op, editor.editor);
        const taken = fieldsOf(verb, op);
        const ask = (field: string, value: unknown, main?: () => ToolResult) => {
          const args: Args = { ...exampleOf(verb, op), [field]: value };
          const call = verb.opField ? { [verb.opField]: op, ...args } : args;
          return engineCall(editor, verb.name, call, main ? { main } : {});
        };
        // Refused by the binding, or taken out on the way to it. The second try stands in for the
        // binding, which in a stand-in editor may stop at the photo before it gets to the field.
        const refusedOrDropped = async (field: string, value: unknown, said: string[]) => {
          const real = await ask(field, value);
          said.push(real.text);
          return (
            notDone(real, verb.name, field, value) ||
            notDone(await ask(field, value, ran), verb.name, field, value)
          );
        };
        for (const field of b.unsupportedFields ?? []) {
          if (!taken.includes(field)) continue;
          tried += 1;
          const said: string[] = [];
          let held = false;
          // One side of a switch is enough: the other is what leaving it out does.
          for (const v of values(verb, op, field)) {
            held ||= await refusedOrDropped(field, v, said);
          }
          if (!held) done.push(`${verb.name} ${op}: ${field}: ${said.join(' / ')}`);
        }
        for (const [field, lacking] of Object.entries(b.unsupportedValues ?? {})) {
          if (!taken.includes(field)) continue;
          for (const v of lacking.filter((x) => props(verb)[field]!.enum?.includes(x))) {
            tried += 1;
            const said: string[] = [];
            if (!(await refusedOrDropped(field, v, said))) {
              done.push(`${verb.name} ${op}: ${field}=${String(v)}: ${said.join()}`);
            }
          }
        }
      }
    }
    expect(tried).toBeGreaterThan(20);
    expect(done).toEqual([]);
  });
});

describe('the settings of one editor, in the list for another', () => {
  const fieldsIn = (editor: 'photoshop' | 'gimp', verb: string) =>
    Object.keys(listedFor(editor).find((t) => t.name === verb)!.inputSchema.properties ?? {});

  it('are not there', () => {
    expect(fieldsIn('gimp', 'export_photo')).not.toContain('maximize_compatibility');
    expect(fieldsIn('gimp', 'export_photo')).not.toContain('keep_scene_channels');
    expect(fieldsIn('gimp', 'open_photo')).not.toContain('suppress_dialogs');
    expect(fieldsIn('gimp', 'open_photo')).not.toContain('raw_setup');
    expect(fieldsIn('gimp', 'add_effect')).not.toContain('smart');
    expect(fieldsIn('photoshop', 'add_effect')).not.toContain('highlight_color_correction');
    expect(fieldsIn('photoshop', 'add_effect')).not.toContain('white_point_shift');
  });
});

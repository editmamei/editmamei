/**
 * Op providers (kernel ABI 3): a module supplies ops for verbs the engine defines. The engine
 * keeps the verb's name, family and schema; the provider adds code behind ops.
 */
import { describe, expect, it } from 'vitest';
import type { ToolDefinition, ToolResult, ToolSpec } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { KERNEL_ABI } from '@editmamei/kernel/host-api.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
import { OpProviderError, OpRegistry, type OpProvider } from '@editmamei/verbs/providers.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import type { EditorAdapter } from '@editmamei/verbs/types.ts';

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });

function host(toolNames: string[]) {
  const registered = new Map<string, ToolDefinition>();
  const add = (name: string, spec?: Partial<ToolSpec>) =>
    registered.set(name, {
      tool: { name, description: '', inputSchema: { type: 'object', properties: {} }, ...spec },
      handler: async () => text(name),
    } as ToolDefinition);
  for (const n of toolNames) add(n);
  const h = {
    abi: KERNEL_ABI,
    registerTools: (defs: ToolDefinition[]) => {
      for (const d of defs) registered.set(d.tool.name, d);
    },
    invokeTool: async (name: string) => text(name),
    executeScript: async () => undefined,
    hasTool: (n: string) => registered.has(n),
  } as unknown as HostApi;
  return { h, registered, add };
}

const call = (r: Map<string, ToolDefinition>, name: string, args: Record<string, unknown>) =>
  r.get(name)!.handler(args) as Promise<ToolResult>;
const textOf = (res: ToolResult) =>
  (res.content ?? []).map((c) => (c as { text?: string }).text).join(' ');
const enumOf = (r: Map<string, ToolDefinition>, verb: string, field: string) =>
  ((r.get(verb)!.tool.inputSchema.properties ?? {})[field] as { enum?: string[] }).enum;

describe('the op registry', () => {
  const run = async () => text('x');

  it('refuses what only the engine may define', () => {
    const reg = new OpRegistry();
    const bad: [OpProvider, RegExp][] = [
      [{ verb: 'ps_select', editor: 'photoshop', ops: { a: { run } } }, /no such verb/],
      [{ verb: 'select', ops: { subject: { run } } }, /name the editor/],
      [
        {
          verb: 'select',
          editor: 'gimp',
          ops: { subject: { run } },
          input: { type: 'object' },
        },
        /owns this verb's schema/,
      ],
      [{ verb: 'my_photos', ops: { default: { run } } }, /gives its input/],
      [{ verb: 'select', editor: 'gimp', ops: {} }, /no ops/],
      [
        {
          verb: 'select',
          editor: 'gimp',
          ops: { subject: { run } },
          meta: { ui: { resourceUri: 'ui://x' } },
        },
        /owns this verb's schema/,
      ],
    ];
    for (const [p, why] of bad) {
      expect(() => reg.register('pro', [p])).toThrow(why);
    }
    // A batch with one bad provider keeps none of it.
    expect(() =>
      reg.register('pro', [
        { verb: 'select', editor: 'gimp', ops: { subject: { run } } },
        { verb: 'nope', editor: 'gimp', ops: { a: { run } } },
      ])
    ).toThrow(OpProviderError);
    expect(reg.all()).toHaveLength(0);
  });

  it('the kernel ABI is 3', () => {
    expect(KERNEL_ABI).toBe(3);
  });
});

describe('providers in the verbs module', () => {
  it('runs a provided op on an engine verb through the normal routing', async () => {
    const ops = new OpRegistry();
    const seen: unknown[] = [];
    // Registered before the verbs module loads, as a module that loads first would.
    ops.register('pro', [
      {
        verb: 'select',
        editor: 'gimp',
        ops: {
          focus_area: {
            run: async (args, ctx) => {
              seen.push({ args, doc: ctx.doc });
              return text('gimp focus');
            },
          },
        },
      },
    ]);
    const { h, registered } = host(['gimp_ping', 'gimp_inspect']);
    const m = createVerbsModule({ spec: () => undefined, ops });
    m.register(h);
    const res = await call(registered, 'select', { mode: 'focus_area', document: 'gimp:3' });
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toContain('gimp focus');
    expect(seen).toEqual([{ args: { mode: 'focus_area' }, doc: { editor: 'gimp', id: '3' } }]);
  });

  it("keeps the engine's own binding when a provider names the same op", async () => {
    const ops = new OpRegistry();
    const { h, registered } = host(['gimp_ping', 'gimp_select', 'gimp_inspect']);
    createVerbsModule({ spec: () => undefined, ops }).register(h);
    let ran = false;
    ops.register('pro', [
      {
        verb: 'select',
        editor: 'gimp',
        ops: { all: { run: async () => ((ran = true), text('provider')) } },
      },
    ]);
    await call(registered, 'select', { mode: 'all', document: 'gimp:3' });
    expect(ran).toBe(false);
  });

  it('defines a host-only verb from its provider, and adds later ops in place', async () => {
    const ops = new OpRegistry();
    const { h, registered } = host([]);
    createVerbsModule({ spec: () => undefined, ops }).register(h);
    expect(registered.has('my_photos')).toBe(false);
    ops.register('connect', [
      {
        verb: 'my_photos',
        opField: 'op',
        input: {
          type: 'object',
          properties: { op: { type: 'string', enum: [] } },
          required: ['op'],
        },
        readOnly: true,
        ops: { list: { run: async (a) => text(`listed ${JSON.stringify(a)}`) } },
      },
    ]);
    expect(registered.has('my_photos')).toBe(true);
    const tool = registered.get('my_photos')!.tool as ToolSpec & {
      _meta?: Record<string, unknown>;
    };
    expect(tool._meta?.['editmamei/family']).toBe('hosting');
    expect(tool.annotations?.readOnlyHint).toBe(true);
    expect(enumOf(registered, 'my_photos', 'op')).toEqual(['list']);
    expect(textOf(await call(registered, 'my_photos', { op: 'list' }))).toBe(
      'listed {"op":"list"}'
    );
    // A second provider for the same verb: its ops join, the spec updates in place.
    ops.register('connect', [
      { verb: 'my_photos', ops: { pick: { run: async () => text('picked') } } },
    ]);
    expect(enumOf(registered, 'my_photos', 'op')).toEqual(['list', 'pick']);
    expect(textOf(await call(registered, 'my_photos', { op: 'pick' }))).toBe('picked');
  });

  it("puts a host-only verb's _meta on its tool, beside the family", () => {
    const ops = new OpRegistry();
    const { h, registered } = host([]);
    createVerbsModule({ spec: () => undefined, ops }).register(h);
    const panel = { ui: { resourceUri: 'ui://editmamei/markup-panel.html' } };
    ops.register('pro', [
      {
        verb: 'mark_up',
        input: { type: 'object', properties: {} },
        readOnly: true,
        meta: panel,
        ops: { default: { run: async () => text('shown') } },
      },
    ]);
    const tool = registered.get('mark_up')!.tool as ToolSpec & { _meta?: Record<string, unknown> };
    expect(tool._meta).toMatchObject({ ...panel, 'editmamei/family': 'photos' });
  });

  it('a host op whose tools are missing refuses instead of running', async () => {
    const ops = new OpRegistry();
    const { h, registered } = host([]);
    createVerbsModule({ spec: () => undefined, ops }).register(h);
    ops.register('connect', [
      {
        verb: 'check_job',
        input: { type: 'object', properties: {} },
        ops: { default: { needs: ['job_store'], run: async () => text('ran') } },
      },
    ]);
    const res = await call(registered, 'check_job', {});
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toMatchObject({ code: 'not_on_this_host' });
  });

  it('reveals a verb whose tool loads later, and applies the ops held for it, on refresh', async () => {
    const ops = new OpRegistry();
    const { h, registered, add } = host(['cloud_ping']);
    // GIMP's resize runs a tool no edition offers (tier none) until a module registers it; a host
    // editor derives from GIMP.
    const adapters: EditorAdapter[] = [
      {
        ...gimpAdapter,
        bindings: {
          resize: {
            default: { tool: 'ps_template_create_evidence', run: async () => text('late') },
          },
        },
      },
      {
        editor: 'cloud',
        presenceTool: 'cloud_ping',
        description: { label: 'Cloud', prefix: 'cloud', place: 'hosted' },
        derive: { from: 'gimp' },
        bindings: {},
        listDocuments: async () => [{ id: '7', name: 'boat.jpg', active: true }],
      },
    ];
    const m = createVerbsModule({ spec: () => undefined, ops, adapters });
    m.register(h);
    ops.register('pro', [
      {
        verb: 'resize',
        editor: 'cloud',
        ops: { default: { run: async () => text('cloud resize') } },
      },
    ]);
    // Nothing here may run resize yet: the verb is held back, and so are the ops for it.
    expect(registered.has('resize')).toBe(false);
    add('ps_template_create_evidence');
    m.refresh();
    expect(registered.has('resize')).toBe(true);
    expect(
      textOf(await call(registered, 'resize', { document: 'cloud:7', long_edge_px: 100 }))
    ).toContain('cloud resize');
  });
});

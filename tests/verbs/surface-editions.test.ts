/**
 * The verb surface in a shipped edition: the verbs are the only surface whatever the environment
 * says, and a verb with no op offered there is left out of tools/list.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition, ToolSpec } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';

type ModuleApi = typeof import('@editmamei/verbs/module.ts');

async function moduleIn(edition: 'dev' | 'community' | 'pro'): Promise<ModuleApi> {
  vi.resetModules();
  vi.doMock('@editmamei/edition.ts', () => ({ EDITION: edition }));
  return import('@editmamei/verbs/module.ts');
}

afterEach(() => {
  vi.doUnmock('@editmamei/edition.ts');
  vi.resetModules();
});

/** A spec for any tool name: enough for a generated verb to be built from it. */
const anySpec = (name: string): ToolSpec =>
  ({ name, description: name, inputSchema: { type: 'object', properties: {} } }) as ToolSpec;

function fakeHost() {
  const registered = new Map<string, ToolDefinition>();
  const h = {
    abi: 2,
    registerTools: (defs: ToolDefinition[]) => {
      for (const d of defs) registered.set(d.tool.name, d);
    },
    invokeTool: async () => ({ content: [] }),
    executeScript: async () => undefined,
    hasTool: (n: string) => registered.has(n),
  } as unknown as HostApi;
  return { h, registered };
}

describe.each(['community', 'pro'] as const)('surface mode in the %s edition', (edition) => {
  it('ignores EDITMAMEI_SURFACE', async () => {
    const { surfaceModeFromEnv } = await moduleIn(edition);
    expect(surfaceModeFromEnv({})).toBe('verbs');
    for (const v of ['tools', 'both', 'verbs', 'x', ' TOOLS ']) {
      expect(surfaceModeFromEnv({ EDITMAMEI_SURFACE: v }), v).toBe('verbs');
    }
  });
});

describe('a verb with nothing offered in the edition', () => {
  it('is not listed in a shipped edition, and is in a development build', async () => {
    const shipped = await moduleIn('community');
    const a = fakeHost();
    shipped.createVerbsModule({ spec: anySpec }).register(a.h);
    // paint's only binding is the Photoshop brush tool, which is held at dev; GIMP has none.
    expect(a.registered.has('paint')).toBe(false);
    expect(a.registered.has('select')).toBe(true);

    const dev = await moduleIn('dev');
    const b = fakeHost();
    dev.createVerbsModule({ spec: anySpec }).register(b.h);
    expect(b.registered.has('paint')).toBe(true);
  });

  it('keeps a verb that still has an op offered, with fewer ops', async () => {
    const shipped = await moduleIn('community');
    const a = fakeHost();
    shipped.createVerbsModule({ spec: anySpec }).register(a.h);
    const ops = (a.registered.get('retouch')!.tool.inputSchema.properties!.op as { enum: string[] })
      .enum;
    expect(ops).toContain('fill');

    const dev = await moduleIn('dev');
    const b = fakeHost();
    dev.createVerbsModule({ spec: anySpec }).register(b.h);
    const all = (b.registered.get('retouch')!.tool.inputSchema.properties!.op as { enum: string[] })
      .enum;
    // gimp_retouch is held at dev: what only it runs is not offered in a shipped edition.
    for (const op of ['heal', 'clone', 'spot_heal']) {
      expect(all).toContain(op);
    }
    expect(ops.length).toBeLessThan(all.length);
  });
});

describe('a verb whose tools a loaded module registered', () => {
  const batchTool = (name: string): ToolDefinition =>
    ({ tool: anySpec(name), handler: async () => ({ content: [] }) }) as unknown as ToolDefinition;

  it('is listed in the community edition when its tool is already registered', async () => {
    const shipped = await moduleIn('community');
    const a = fakeHost();
    a.h.registerTools([batchTool('ps_batch')]);
    shipped.createVerbsModule({ spec: anySpec }).register(a.h);
    expect(a.registered.has('batch')).toBe(true);
  });

  it('is listed on refresh once a module registers its tool later', async () => {
    const shipped = await moduleIn('community');
    const a = fakeHost();
    const mod = shipped.createVerbsModule({ spec: anySpec });
    mod.register(a.h);
    expect(a.registered.has('batch')).toBe(false);
    a.h.registerTools([batchTool('gimp_batch')]);
    mod.refresh();
    expect(a.registered.has('batch')).toBe(true);
  });
});

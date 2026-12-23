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

/** Photoshop's and GIMP's adapters from the same module graph as `moduleIn`'s last import. */
async function withoutPhotoCraft() {
  const [{ photoshopAdapter }, { gimpAdapter }] = await Promise.all([
    import('@editmamei/verbs/adapters/photoshop.ts'),
    import('@editmamei/verbs/adapters/gimp.ts'),
  ]);
  return [photoshopAdapter, gimpAdapter];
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

// PhotoCraft runs these ops itself (promoted in op-tiers.ts), so these build without it.
describe('a verb with nothing offered in the edition', () => {
  it('is not listed in a shipped edition, and is in a development build', async () => {
    const shipped = await moduleIn('community');
    const a = fakeHost();
    shipped.createVerbsModule({ spec: anySpec, adapters: await withoutPhotoCraft() }).register(a.h);
    // paint's only binding is the Photoshop brush tool, which is held at dev; GIMP has none.
    expect(a.registered.has('paint')).toBe(false);
    expect(a.registered.has('select')).toBe(true);

    const dev = await moduleIn('dev');
    const b = fakeHost();
    dev.createVerbsModule({ spec: anySpec, adapters: await withoutPhotoCraft() }).register(b.h);
    expect(b.registered.has('paint')).toBe(true);
  });

  it('keeps a verb that still has an op offered, with fewer ops', async () => {
    const shipped = await moduleIn('community');
    const a = fakeHost();
    shipped.createVerbsModule({ spec: anySpec, adapters: await withoutPhotoCraft() }).register(a.h);
    const ops = (a.registered.get('retouch')!.tool.inputSchema.properties!.op as { enum: string[] })
      .enum;
    expect(ops).toContain('fill');

    const dev = await moduleIn('dev');
    const b = fakeHost();
    dev.createVerbsModule({ spec: anySpec, adapters: await withoutPhotoCraft() }).register(b.h);
    const all = (b.registered.get('retouch')!.tool.inputSchema.properties!.op as { enum: string[] })
      .enum;
    // gimp_retouch is held at dev: what only it runs is not offered in a shipped edition.
    for (const op of ['heal', 'clone', 'spot_heal']) {
      expect(all).toContain(op);
    }
    expect(ops.length).toBeLessThan(all.length);
  });
});

describe('PhotoCraft in a shipped edition', () => {
  it('offers the ops it runs itself, where the other editors hold them at dev', async () => {
    const shipped = await moduleIn('community');
    const a = fakeHost();
    shipped.createVerbsModule({ spec: anySpec }).register(a.h);
    expect(a.registered.has('paint')).toBe(true);
    const ops = (a.registered.get('retouch')!.tool.inputSchema.properties!.op as { enum: string[] })
      .enum;
    for (const op of ['heal', 'clone', 'spot_heal']) expect(ops).toContain(op);
  });

  it('offers saved_selection import, which only PhotoCraft runs', async () => {
    const shipped = await moduleIn('community');
    const opsOf = (h: ReturnType<typeof fakeHost>): string[] =>
      (h.registered.get('saved_selection')!.tool.inputSchema.properties!.op as { enum: string[] })
        .enum;
    const a = fakeHost();
    shipped.createVerbsModule({ spec: anySpec }).register(a.h);
    expect(opsOf(a)).toContain('import');

    const without = await moduleIn('community');
    const b = fakeHost();
    without.createVerbsModule({ spec: anySpec, adapters: await withoutPhotoCraft() }).register(b.h);
    expect(opsOf(b)).not.toContain('import');
  });
});

describe('available', () => {
  it('answers by the engine routing check, per editor and op', async () => {
    const shipped = await moduleIn('community');
    const a = fakeHost();
    const firefly = { ...a.h, hasTool: (n: string) => n === 'ps_generative_remove' } as HostApi;
    const mod = shipped.createVerbsModule({ spec: anySpec });
    mod.register(firefly);
    expect(mod.available('photoshop', 'retouch', 'generative_remove')).toBe(true);
    expect(mod.available('gimp', 'retouch', 'generative_remove')).toBe(false);
    expect(mod.available('photocraft', 'retouch', 'generative_remove')).toBe(false);
    expect(mod.available('photocraft', 'retouch', 'spot_heal')).toBe(true);
    expect(mod.available('photocraft', 'saved_selection', 'import')).toBe(true);
    expect(mod.available('photoshop', 'saved_selection', 'import')).toBe(false);
    expect(mod.available('gimp', 'saved_selection', 'import')).toBe(false);
    // gimp_retouch is held at dev, so its ops are not offered here.
    expect(mod.available('gimp', 'retouch', 'spot_heal')).toBe(false);
    // No op named: any of the verb's ops.
    expect(mod.available('photocraft', 'paint')).toBe(true);
    expect(mod.available('gimp', 'paint')).toBe(false);
    expect(mod.available('affinity', 'retouch', 'heal')).toBe(false);
    expect(mod.available('photocraft', 'no_such_verb')).toBe(false);
    expect(mod.available('photocraft', 'constructor', 'name')).toBe(false);
    expect(mod.available('photocraft', 'retouch', 'toString')).toBe(false);
  });

  it('is false before the module is registered', async () => {
    const shipped = await moduleIn('community');
    expect(shipped.createVerbsModule({ spec: anySpec }).available('photocraft', 'paint')).toBe(
      false
    );
  });
});

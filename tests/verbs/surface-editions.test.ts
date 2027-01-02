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

describe('what a shipped edition says of an op it does not offer', () => {
  it('leaves the choice out when one op is left, and names the other way to the result', async () => {
    // GIMP alone, with its cut-out held at dev.
    const spec = async (edition: 'dev' | 'community') => {
      const h = fakeHost();
      const module = await moduleIn(edition);
      // This module graph's own table: afterEach drops it.
      const { TOOL_TIERS } = await import('@editmamei/core/tool-tiers.ts');
      TOOL_TIERS.gimp_cut_out = 'dev';
      const { gimpAdapter } = await import('@editmamei/verbs/adapters/gimp.ts');
      module.createVerbsModule({ spec: anySpec, adapters: [gimpAdapter] }).register(h.h);
      return h.registered.get('place_image')!.tool;
    };
    const { description, inputSchema } = await spec('community');
    expect(Object.keys(inputSchema.properties!)).toEqual(
      expect.not.arrayContaining(['op', 'label', 'from_document', 'region'])
    );
    expect(inputSchema.required).toEqual(['file_path']);
    expect(description).not.toMatch(/cut_out|op=file|\nop:|"op"/);
    expect(description).toMatch(/select mode=subject, then layer_mask op=create/);
    expect(description).toMatch(/Example: \{"file_path"/);
    const dev = await spec('dev');
    expect(dev.inputSchema.properties).toHaveProperty('op');
    expect(dev.description).toMatch(/- cut_out: /);
    expect(dev.description).not.toMatch(/select mode=subject/);
  });

  it('offers a cut-out in every editor in every edition', async () => {
    const { photoshopAdapter } = await import('@editmamei/verbs/adapters/photoshop.ts');
    const { photocraftAdapter } = await import('@editmamei/verbs/adapters/photocraft.ts');
    const { gimpAdapter } = await import('@editmamei/verbs/adapters/gimp.ts');
    for (const [edition, adapter] of (['community', 'pro'] as const).flatMap((e) =>
      [photoshopAdapter, photocraftAdapter, gimpAdapter].map((a) => [e, a] as const)
    )) {
      const h = fakeHost();
      const adapters = [adapter];
      (await moduleIn(edition)).createVerbsModule({ spec: anySpec, adapters }).register(h.h);
      const { inputSchema } = h.registered.get('place_image')!.tool;
      expect((inputSchema.properties!.op as { enum: string[] }).enum).toEqual(['file', 'cut_out']);
      expect(inputSchema.properties).toHaveProperty('from_document');
    }
  });

  /**
   * Where the served text names an op it does not offer: as `op=name` (`mode=`, `type=`), and in the
   * verb's own text also as `name:` where a clause starts. Op names are ordinary words, so only
   * those two forms count.
   */
  async function unoffered(registered: Map<string, ToolDefinition>): Promise<string[]> {
    const { CORE_VERBS } = await import('@editmamei/verbs/catalog.ts');
    const textsOf = (t: ToolDefinition): string[] => {
      const found = [t.tool.description ?? ''];
      const walk = (x: unknown): void => {
        if (x === null || typeof x !== 'object') return;
        for (const [k, v] of Object.entries(x)) {
          if (k === 'description' && typeof v === 'string') found.push(v);
          else walk(v);
        }
      };
      walk(t.tool.inputSchema);
      return found;
    };
    const named: string[] = [];
    for (const v of CORE_VERBS) {
      const tool = registered.get(v.name)?.tool;
      if (!v.opField || !tool) continue;
      const field = tool.inputSchema.properties![v.opField] as { enum?: string[] } | undefined;
      const offered = field?.enum ?? [v.defaultOp];
      for (const o of v.ops.filter((x) => x.tier !== 'pro' && !offered.includes(x.name))) {
        const says = new RegExp(`\\b${v.name} ${v.opField}=${o.name}\\b`);
        const own = [
          new RegExp(`\\b${v.opField}=${o.name}\\b`),
          new RegExp(`(?:^|[.;(] ?|\\n(?:- )?)(?:[a-z_]+, )*${o.name}(?:, [a-z_]+)*: `),
        ];
        for (const [name, t] of registered) {
          const forms = name === v.name ? [says, ...own] : [says];
          if (textsOf(t).some((text) => forms.some((f) => f.test(text))))
            named.push(`${name} names ${v.name} ${o.name}`);
        }
      }
    }
    return named;
  }

  it.each(['all three', 'photoshop', 'gimp', 'photocraft'])(
    'never names one, with the editors: %s',
    async (only) => {
      const h = fakeHost();
      const module = await moduleIn('community');
      const adapters = [
        ...(await withoutPhotoCraft()),
        (await import('@editmamei/verbs/adapters/photocraft.ts')).photocraftAdapter,
      ].filter((a) => only === 'all three' || a.editor === only);
      module.createVerbsModule({ spec: anySpec, adapters }).register(h.h);
      expect(h.registered.size).toBeGreaterThan(10);
      expect(await unoffered(h.registered)).toEqual([]);
    }
  );

  it('sees one that the words of a shared field name', async () => {
    const h = fakeHost();
    const module = await moduleIn('community');
    const { CORE_VERBS } = await import('@editmamei/verbs/catalog.ts');
    // An op no editor runs yet, whose field an offered op takes too. afterEach drops this graph.
    const verb = CORE_VERBS.find((v) => v.name === 'saved_selection')!;
    const duplicate = verb.ops.find((o) => o.name === 'duplicate')!;
    (verb.ops as unknown[]).push({ ...duplicate, name: 'rename', example: undefined });
    const field = verb.input.properties!.new_name as { description: string };
    const served = async (description: string) => {
      field.description = description;
      h.registered.clear();
      module.createVerbsModule({ spec: anySpec }).register(h.h);
      return unoffered(h.registered);
    };
    const named = ['saved_selection names saved_selection rename'];
    expect(await served('rename: the name it gets.')).toEqual(named);
    expect(await served('The copy’s name. duplicate, rename: what it is called.')).toEqual(named);
    expect(await served('The name that op=rename gives it.')).toEqual(named);
    expect(await served('The new name. To rename a layer: layer op=set.')).toEqual([]);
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

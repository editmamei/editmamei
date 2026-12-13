/**
 * The verb surface as a whole: catalog invariants, the legacy-name map, generated verbs, and the
 * module's registration against a fake host.
 */
import { describe, expect, it, vi } from 'vitest';
import { EditmameiServer } from '@editmamei/core/server.ts';
import { VERBS_INSTRUCTIONS } from '@editmamei/verbs/instructions.ts';
import type { ToolDefinition, ToolResult, ToolSpec } from '@editmamei/core/tool-registry.ts';
import { TOOL_TIERS } from '@editmamei/core/tool-tiers.ts';
import { TOOL_GROUPS } from '@editmamei/core/tool-groups.ts';
import {
  ALL_VERB_NAMES,
  CORE_VERBS,
  ESCAPE_HATCHES,
  FAMILIES,
  TOOL_FAMILIES,
  GENERATED,
  HOST_ONLY,
  OWN_NAME_TOOLS,
  type GeneratedVerb,
  RENAMED_TOOLS,
  HINT_RENAMES,
} from '@editmamei/verbs/catalog.ts';
import { wholeToolHome } from '@editmamei/verbs/old-values.ts';
import {
  coveringVerb,
  isLegacyName,
  legacyNames,
  legacyToVerb,
  renamedMessage,
} from '@editmamei/verbs/legacy.ts';
import { buildGenerated, neutralDescription } from '@editmamei/verbs/generate.ts';
import { createVerbsModule, surfaceModeFromEnv } from '@editmamei/verbs/module.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { VerbError, type VerbSpec } from '@editmamei/verbs/types.ts';
import { withNativeOps } from '@editmamei/verbs/native.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';

describe('catalog', () => {
  it('names every verb once, never with an editor prefix', () => {
    expect(new Set(ALL_VERB_NAMES).size).toBe(ALL_VERB_NAMES.length);
    for (const n of ALL_VERB_NAMES) expect(n, n).not.toMatch(/^(ps|gimp|pc)_/);
  });

  it('classifies every verb as community and into a capability group', () => {
    for (const n of ALL_VERB_NAMES) {
      expect(TOOL_TIERS[n], n).toBe('community');
      expect(TOOL_GROUPS[n], n).toBeDefined();
    }
  });

  it('puts every verb in a known family', () => {
    for (const v of CORE_VERBS) expect(FAMILIES[v.family], v.name).toBeDefined();
    for (const g of GENERATED) expect(FAMILIES[g.family], g.name).toBeDefined();
    for (const h of HOST_ONLY) expect(FAMILIES[h.family], h.name).toBeDefined();
  });

  it('keeps help to what the server needs to work, and gives every own-name tool a family', () => {
    const inHelp = [
      ...[...CORE_VERBS, ...GENERATED, ...HOST_ONLY].filter((v) => v.family === 'help'),
    ].map((v) => v.name);
    expect(inHelp.sort()).toEqual(['status', 'tool_guide']);
    expect(Object.keys(TOOL_FAMILIES).filter((n) => TOOL_FAMILIES[n] === 'help')).toEqual([
      'report_problem',
    ]);
    for (const name of ESCAPE_HATCHES) expect(FAMILIES[TOOL_FAMILIES[name]], name).toBeDefined();
    // A family holds its subject's main tool, not only the tools around it.
    const familyOf = new Map<string, string>([
      ...[...CORE_VERBS, ...GENERATED, ...HOST_ONLY].map((v) => [v.name, v.family] as const),
      ...Object.entries(TOOL_FAMILIES),
    ]);
    for (const [name, family] of [
      ['open_photo', 'photos'],
      ['export_photo', 'photos'],
      ['inspect', 'photos'],
      ['preview', 'photos'],
      ['list_folder', 'photos'],
      ['select', 'editing'],
      ['selection_preview', 'editing'],
      ['layer', 'editing'],
      ['layer_mask', 'editing'],
      ['add_adjustment', 'editing'],
      ['add_effect', 'editing'],
      ['retouch', 'editing'],
      ['relight', 'editing'],
      ['text', 'design'],
      ['make_graphic', 'design'],
      ['make', 'design'],
      ['make_video', 'video'],
      ['make_sound', 'video'],
      ['plan_edit', 'mindsets'],
      ['apply_look', 'mindsets'],
    ] as const) {
      expect(familyOf.get(name), name).toBe(family);
    }
  });

  it('keeps the families few and broad', () => {
    expect(Object.keys(FAMILIES)).toEqual([
      'help',
      'photos',
      'editing',
      'design',
      'video',
      'mindsets',
      'automation',
      'hosting',
    ]);
  });

  it("lists each core verb's op field in its schema with the same ops", () => {
    for (const v of CORE_VERBS) {
      if (!v.opField) continue;
      const p = (v.input.properties ?? {})[v.opField] as { enum?: string[] };
      expect(p?.enum, v.name).toEqual(v.ops.map((o) => o.name));
    }
  });

  it('keeps host-only verbs to what only a host or Connect supplies', () => {
    // Every desktop tool must have a verb the engine can register; a host-only verb has no
    // desktop tool behind it, so mapping one to it would leave the old name nothing to call. A
    // name folded in as a hint only stays callable, so it may point at one.
    const hostOnly = new Set(HOST_ONLY.map((h) => h.name));
    for (const name of legacyNames()) {
      if (/^(ps|gimp|pc)_/.test(name) && TOOL_TIERS[name] !== 'none' && coveringVerb(name)) {
        expect(hostOnly.has(legacyToVerb(name)!), `${name} -> ${legacyToVerb(name)}`).toBe(false);
      }
    }
  });
});

describe('legacy names', () => {
  it('maps the tools a verb replaces, and never an escape hatch', () => {
    expect(legacyToVerb('ps_add_adjustment_layer')).toBe('add_adjustment');
    expect(legacyToVerb('gimp_select')).toBe('select');
    expect(legacyToVerb('gimp_export')).toBe('export_photo');
    expect(legacyToVerb('ps_batch')).toBe('batch');
    expect(legacyToVerb('ps_play_action')).toBe('actions');
    for (const t of ESCAPE_HATCHES) expect(isLegacyName(t), t).toBe(false);
  });

  it('maps every generated verb source and every core replacement', () => {
    for (const v of CORE_VERBS) for (const t of v.replaces) expect(legacyToVerb(t), t).toBe(v.name);
    for (const g of GENERATED)
      for (const t of Object.values(g.from)) expect(legacyToVerb(t!), t).toBe(g.name);
  });

  it('treats a name folded in for hints only as not covered, so it stays callable', () => {
    const replaced = new Set(CORE_VERBS.flatMap((v) => v.replaces));
    for (const g of GENERATED) {
      for (const t of g.alsoReplaces ?? []) {
        if (replaced.has(t) || GENERATED.some((o) => Object.values(o.from).includes(t))) continue;
        expect(legacyToVerb(t), t).toBe(g.name);
        expect(coveringVerb(t), t).toBeUndefined();
      }
    }
    // paint runs the face contour call's job from points, so that name is refused, not kept.
    expect(coveringVerb('ps_stroke_face_contour')).toBe('paint');
    expect(coveringVerb('ps_apply_brush_stroke')).toBe('paint');
    // A verb in the new form covers every tool it replaces: its retired values are refused.
    expect(coveringVerb('ps_portrait_touchup')).toBe('retouch');
    expect(coveringVerb('ps_select')).toBe('select');
  });

  it('tells the caller which verb to use', () => {
    expect(renamedMessage('ps_get_preview')).toMatch(/^ps_get_preview is now preview\./);
    expect(renamedMessage('ps_get_preview')).toContain('tool_guide tool=preview shows its fields');
    // A renamed tool kept its fields: no talk of editors or document ids.
    expect(renamedMessage('ps_report_problem')).toBe(
      'ps_report_problem is now report_problem: the same tool and fields under a new name.'
    );
  });

  it('maps only tools the engine knows', () => {
    // A renamed tool's old name is gone from the tier table; its new name stands for it.
    for (const n of legacyNames())
      expect(TOOL_TIERS[RENAMED_TOOLS[n] ?? HINT_RENAMES[n] ?? n], n).toBeDefined();
  });

  it('gives every tool the engine knows a destination', () => {
    const verbs = new Set(ALL_VERB_NAMES);
    const homeless = Object.keys(TOOL_TIERS).filter((n) => {
      if (verbs.has(n) || legacyToVerb(n)) return false;
      if (ESCAPE_HATCHES.includes(n) || OWN_NAME_TOOLS.includes(n)) return false;
      const whole = wholeToolHome(n);
      return !(whole && 'retired' in whole);
    });
    expect(homeless, 'a verb, a hint, an own name, an escape hatch or a retired line').toEqual([]);
  });
});

const spec = (name: string, inputSchema: ToolSpec['inputSchema'], description = ''): ToolSpec =>
  ({ name, description, inputSchema }) as ToolSpec;

// crop and resize are written in the new form now; their old generated entries stay as fixtures.
const CROP: GeneratedVerb = {
  name: 'crop',
  family: 'photos',
  title: 'Crop',
  from: { gimp: 'gimp_crop_document', photoshop: 'ps_crop_document' },
  activity: 'mutate',
  consistency: 'exact',
};
const RESIZE: GeneratedVerb = {
  name: 'resize',
  family: 'photos',
  title: 'Resize',
  from: { gimp: 'gimp_resize_image', photoshop: 'ps_resize_image' },
  activity: 'mutate',
  consistency: 'calibrated',
};

describe('generated verbs', () => {
  const psCrop = spec(
    'ps_crop_document',
    {
      type: 'object',
      properties: { op: { type: 'string', enum: ['box', 'ratio'] }, left: { type: 'number' } },
      required: ['op'],
    },
    'Crop. See ps_get_preview after.'
  );
  const gimpCrop = spec('gimp_crop_document', {
    type: 'object',
    properties: {
      image: { type: 'integer' },
      op: { type: 'string', enum: ['box'] },
      left: { type: 'number' },
    },
    required: ['image', 'op'],
  });
  const specs = new Map([psCrop, gimpCrop].map((s) => [s.name, s]));
  const g = CROP;

  it("takes the primary editor's schema and ops, neutral wording, and binds others by op", () => {
    const built = buildGenerated(g, (n) => specs.get(n))!;
    expect(built.verb.opField).toBe('op');
    // Photoshop's ratio, which GIMP lacks, is kept as a native op rather than lost.
    expect(built.verb.ops.map((o) => [o.name, !!o.native])).toEqual([
      ['box', false],
      ['ratio', true],
    ]);
    // gimp is first in `from`, so it is primary: its image field becomes the verb's document.
    expect(built.verb.input.properties).not.toHaveProperty('image');
    expect(built.verb.scope).toBe('document');
    expect(Object.keys(built.bindings.photoshop!)).toEqual(['box', 'ratio']);
    expect(Object.keys(built.bindings.gimp!)).toEqual(['box']);
  });

  it('passes through to each editor, putting the GIMP image id in, refusing unknown fields', async () => {
    const built = buildGenerated(g, (n) => specs.get(n))!;
    const calls: unknown[] = [];
    const ctx = {
      doc: { editor: 'gimp' as const, id: '4' },
      invoke: async (tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args });
        return { content: [] };
      },
      has: () => true,
    };
    await built.bindings.gimp!.box.run({ op: 'box', left: 3 }, ctx);
    expect(calls).toEqual([{ tool: 'gimp_crop_document', args: { op: 'box', left: 3, image: 4 } }]);
    await expect(async () =>
      built.bindings.gimp!.box.run({ op: 'box', bogus: 1 }, ctx)
    ).rejects.toBeInstanceOf(VerbError);
  });

  it('is undefined until some editor registers its tool, and honours a scope override', () => {
    expect(buildGenerated(g, () => undefined)).toBeUndefined();
    const batch = GENERATED.find((x) => x.name === 'batch')!;
    const built = buildGenerated(batch, (n) =>
      n === 'ps_batch' ? spec('ps_batch', { type: 'object', properties: {} }) : undefined
    )!;
    expect(built.verb.scope).toBe('none');
  });

  it('binds a secondary editor whose discriminator has another name, renaming the field', async () => {
    const gimpFx = spec('gimp_add_effect', {
      type: 'object',
      properties: {
        image: { type: 'integer' },
        type: { type: 'string', enum: ['blur'] },
        radius: { type: 'number' },
      },
      required: ['image', 'type'],
    });
    const psFx = spec('ps_filter', {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['blur', 'oil_paint'] },
        amount: { type: 'number' },
      },
      required: ['kind'],
    });
    const fx = new Map([gimpFx, psFx].map((x) => [x.name, x]));
    // add_effect is written by hand now (families/adjust); its old generated entry still
    // exercises the rename.
    const built = buildGenerated(
      {
        name: 'add_effect',
        family: 'editing',
        title: 'Add an effect',
        from: { gimp: 'gimp_add_effect', photoshop: 'ps_filter' },
        opFields: { gimp: 'type', photoshop: 'kind' },
        activity: 'mutate',
        consistency: 'intent',
      },
      (n) => fx.get(n)
    )!;
    expect(built.verb.ops.map((o) => o.name)).toEqual(['blur', 'oil_paint']);
    expect(built.verb.input.properties).toHaveProperty('amount');
    const calls: unknown[] = [];
    const ctx = {
      doc: { editor: 'photoshop' as const, id: '1' },
      invoke: async (tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args });
        return { content: [] };
      },
      has: () => true,
    };
    await built.bindings.photoshop!.oil_paint.run({ type: 'oil_paint', amount: 3 }, ctx);
    expect(calls).toEqual([{ tool: 'ps_filter', args: { kind: 'oil_paint', amount: 3 } }]);
  });

  it('maps the shared crop and resize fields onto Photoshop, keeping its own', async () => {
    const real = new Map(
      [
        spec('gimp_crop_document', {
          type: 'object',
          properties: {
            image: { type: 'integer' },
            left: { type: 'number' },
            top: { type: 'number' },
            width: { type: 'number' },
            height: { type: 'number' },
          },
          required: ['image', 'left', 'top', 'width', 'height'],
        }),
        spec('ps_crop_document', {
          type: 'object',
          properties: {
            left: { type: 'integer' },
            top: { type: 'integer' },
            right: { type: 'integer' },
            bottom: { type: 'integer' },
          },
        }),
        spec('gimp_resize_image', {
          type: 'object',
          properties: {
            image: { type: 'integer' },
            width: { type: 'integer' },
            height: { type: 'integer' },
            long_edge: { type: 'integer' },
          },
          required: ['image'],
        }),
        spec('ps_resize_image', {
          type: 'object',
          properties: { width: { type: 'integer' }, height: { type: 'integer' } },
          required: ['width', 'height'],
        }),
      ].map((s) => [s.name, s])
    );
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const ctx = {
      doc: { editor: 'photoshop' as const, id: '1' },
      invoke: async (tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args });
        return { content: [] };
      },
      has: () => true,
      executeScript: async () => ({ w: 3000, h: 2000 }),
    };
    const crop = buildGenerated(CROP, (n) => real.get(n))!;
    // Photoshop's own right/bottom join the schema too.
    expect(crop.verb.input.properties).toHaveProperty('right');
    await crop.bindings.photoshop!.default.run({ left: 10, top: 20, width: 100, height: 50 }, ctx);
    await crop.bindings.photoshop!.default.run({ left: 1, top: 2, right: 3, bottom: 4 }, ctx);
    await expect(
      crop.bindings.photoshop!.default.run({ left: 1, top: 2, width: 3, height: 4, right: 9 }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    await expect(
      crop.bindings.gimp!.default.run(
        { left: 1, top: 2, right: 3, bottom: 4 },
        {
          ...ctx,
          doc: { editor: 'gimp' as const, id: '2' },
        }
      )
    ).rejects.toMatchObject({ code: 'unsupported_field' });
    const resize = buildGenerated(RESIZE, (n) => real.get(n))!;
    await resize.bindings.photoshop!.default.run({ long_edge: 1200 }, ctx);
    // With only Photoshop loaded it is primary: the shared field is still offered, not required away.
    const psOnly = buildGenerated(RESIZE, (n) => (n.startsWith('ps_') ? real.get(n) : undefined))!;
    expect(psOnly.verb.input.properties).toHaveProperty('long_edge');
    expect(psOnly.verb.input.required).toBeUndefined();
    expect(calls).toEqual([
      { tool: 'ps_crop_document', args: { left: 10, top: 20, right: 110, bottom: 70 } },
      { tool: 'ps_crop_document', args: { left: 1, top: 2, right: 3, bottom: 4 } },
      { tool: 'ps_resize_image', args: { width: 1200, height: 800 } },
    ]);
  });

  it('rewrites legacy names in descriptions to verbs', () => {
    expect(neutralDescription('Headless GIMP: then call gimp_get_preview.')).toBe(
      'then call preview.'
    );
  });
});

describe('verbs module', () => {
  function host(tools: ToolSpec[]) {
    const registered = new Map<string, ToolDefinition>();
    for (const t of tools)
      registered.set(t.name, { tool: t, handler: async () => ({ content: [] }) });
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

  it('reads the surface mode, defaulting to the verbs; a development build can opt out', () => {
    expect(surfaceModeFromEnv({})).toBe('verbs');
    expect(surfaceModeFromEnv({ EDITMAMEI_SURFACE: 'Verbs' })).toBe('verbs');
    expect(surfaceModeFromEnv({ EDITMAMEI_SURFACE: 'x' })).toBe('verbs');
    expect(surfaceModeFromEnv({ EDITMAMEI_SURFACE: ' Tools ' })).toBe('tools');
    expect(surfaceModeFromEnv({ EDITMAMEI_SURFACE: 'both' })).toBe('both');
  });

  it('serves every description within its cap, a guided one short and pointing at its guide', () => {
    const { h, registered } = host([]);
    createVerbsModule({ spec: () => undefined }).register(h);
    let guided = 0;
    for (const [name, def] of registered) {
      const desc = def.tool.description ?? '';
      expect(desc, name).not.toMatch(/\nWas: /);
      if (!desc.includes(`tool_guide tool=${name}.`)) {
        expect(desc.length, name).toBeLessThanOrEqual(2000);
        continue;
      }
      guided++;
      expect(desc.length, name).toBeLessThanOrEqual(800);
      for (const [field, s] of Object.entries(def.tool.inputSchema.properties ?? {})) {
        const d = (s as { description?: string }).description ?? '';
        expect(d.length, `${name}.${field}`).toBeLessThanOrEqual(200);
      }
    }
    expect(guided).toBeGreaterThanOrEqual(8);
  });

  it('sends server instructions on the verbs surface only', () => {
    // verbs is the default; only an explicit opt-out drops them.
    type Built = { _instructions?: string };
    const make = (surface: string | undefined) => {
      vi.stubEnv('EDITMAMEI_SURFACE', surface ?? '');
      try {
        const s = new EditmameiServer() as unknown as { buildServer(era: string): Built };
        return s.buildServer('legacy')._instructions;
      } finally {
        vi.unstubAllEnvs();
      }
    };
    expect(make('verbs')).toBe(VERBS_INSTRUCTIONS);
    expect(make(undefined)).toBe(VERBS_INSTRUCTIONS);
    expect(make('tools')).toBeUndefined();
    expect(VERBS_INSTRUCTIONS.length).toBeLessThan(1024);
  });

  it('records a refused old-name call in the session log and in telemetry', async () => {
    vi.stubEnv('EDITMAMEI_SURFACE', 'verbs');
    try {
      const append = vi.fn(async () => undefined);
      const recordCall = vi.fn();
      const s = new EditmameiServer() as unknown as {
        verbsModule: { registered: Set<string> };
        sessionLog: { append: typeof append };
        telemetry: { recordCall: typeof recordCall };
        handleToolCall(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean }>;
      };
      s.verbsModule = { registered: new Set(['select']) };
      s.sessionLog = { append };
      s.telemetry = { recordCall };
      const r = await s.handleToolCall('ps_select_subject', {});
      expect(r.isError).toBe(true);
      expect(append).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'ps_select_subject', success: false }),
        r,
        expect.any(Number)
      );
      expect(recordCall).toHaveBeenCalledWith(
        expect.objectContaining({ tool: 'ps_select_subject', error_class: 'renamed' })
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('guides every tool tools/list shows on the verbs surface, and none it hides', async () => {
    vi.stubEnv('EDITMAMEI_SURFACE', 'verbs');
    try {
      const s = new EditmameiServer() as unknown as {
        toolRegistry: {
          get(name: string): { handler(a: Record<string, unknown>): Promise<ToolResult> };
        };
        advertisedTools(): { name: string }[];
      };
      const guide = async (tool: string) => {
        const r = await s.toolRegistry.get('tool_guide').handler({ tool });
        return { isError: r.isError, text: (r.content[0] as { text: string }).text };
      };
      const tools = s.advertisedTools() as { name: string; _meta?: Record<string, unknown> }[];
      const listed = tools.map((t) => t.name);
      expect(listed).toContain('report_problem');
      // Every listed tool sits in a family, a tool served under its own name too.
      for (const t of tools) expect(t._meta?.['editmamei/family'], t.name).toBeDefined();
      expect(tools.find((t) => t.name === 'report_problem')?._meta).toMatchObject({
        'editmamei/family': 'help',
        'editmamei/family_title': 'Help',
      });
      for (const name of listed) expect((await guide(name)).isError, name).toBeUndefined();
      expect((await guide('report_problem')).text).toMatch(/^# report_problem/);
      expect(listed).not.toContain('ps_select_subject');
      expect((await guide('ps_select_subject')).isError).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses a renamed tool's old name on any surface, giving the same call under the new one", async () => {
    const s = new EditmameiServer() as unknown as {
      sessionLog: { append: () => Promise<void> };
      telemetry: { recordCall: () => void };
      toolRegistry: { get(name: string): unknown };
      handleToolCall(
        name: string,
        args: Record<string, unknown>
      ): Promise<{
        isError?: boolean;
        structuredContent?: { code?: string; suggested_call?: unknown };
      }>;
    };
    s.sessionLog = { append: async () => undefined };
    s.telemetry = { recordCall: () => undefined };
    expect(s.toolRegistry.get('report_problem')).toBeDefined();
    const r = await s.handleToolCall('ps_report_problem', { note: 'x' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent?.code).toBe('renamed');
    expect(r.structuredContent?.suggested_call).toEqual({
      verb: 'report_problem',
      args: { note: 'x' },
    });
  });

  it('registers the core verbs with document and editor fields and family metadata', () => {
    const { h, registered } = host([]);
    const specs = new Map<string, ToolSpec>();
    const m = createVerbsModule({ spec: (n) => specs.get(n) });
    m.register(h);
    for (const v of CORE_VERBS) expect(m.registered.has(v.name), v.name).toBe(true);
    const sel = registered.get('select')!.tool;
    expect(sel.inputSchema.properties).toHaveProperty('document');
    expect((sel as { _meta?: Record<string, unknown> })._meta?.['editmamei/family']).toBe(
      'editing'
    );
    const actions = registered.get('actions')!.tool;
    // play needs a document, list doesn't: both fields are offered.
    expect(actions.inputSchema.properties).toHaveProperty('document');
    expect(actions.inputSchema.properties).toHaveProperty('editor');
  });

  it('registers a generated verb once its tool appears (a module loading later)', () => {
    const { h, registered } = host([]);
    const specs = new Map<string, ToolSpec>();
    const m = createVerbsModule({ spec: (n) => specs.get(n) });
    m.register(h);
    expect(m.registered.has('batch')).toBe(false);
    const batch = spec('ps_batch', { type: 'object', properties: { recipe: { type: 'array' } } });
    specs.set('ps_batch', batch);
    registered.set('ps_batch', { tool: batch, handler: async () => ({ content: [] }) });
    m.refresh();
    expect(m.registered.has('batch')).toBe(true);
    expect(registered.get('batch')!.tool.inputSchema.properties).toHaveProperty('recipe');
  });
});

describe('native ops and editor_options', () => {
  const psSelect = spec('ps_select', {
    type: 'object',
    properties: {
      mode: { type: 'string', enum: ['all', 'inverse', 'rectangle', 'magic_wand'] },
      x: { type: 'number' },
      tolerance: { type: 'number' },
      feather_px: { type: 'number' },
    },
    required: ['mode'],
  });
  const gimpSelect = spec('gimp_select', {
    type: 'object',
    properties: {
      image: { type: 'integer' },
      mode: { type: 'string', enum: ['all', 'alpha', 'magic_wand'] },
      threshold: { type: 'number' },
    },
    required: ['image', 'mode'],
  });
  const psExport = spec('ps_export', {
    type: 'object',
    properties: {
      format: { type: 'string' },
      output_path: { type: 'string' },
      embed_color_profile: { type: 'boolean' },
      quality: { type: 'number' },
    },
  });
  const psSave = spec('ps_save_psd', {
    type: 'object',
    properties: { output_path: { type: 'string' }, maximize_compatibility: { type: 'boolean' } },
  });
  const specs = new Map([psSelect, gimpSelect, psExport, psSave].map((s) => [s.name, s]));
  // The verbs in the new form declare no native ops; generated verbs still do. A select shaped
  // the old way exercises the mechanism.
  const MODES = ['all', 'none', 'invert', 'rectangle', 'subject'];
  const select: VerbSpec = {
    name: 'select',
    family: 'editing',
    title: 'Select',
    description: 'test verb',
    opField: 'mode',
    ops: MODES.map((name) => ({ name, consistency: 'exact' as const })),
    input: {
      type: 'object',
      properties: { mode: { type: 'string', enum: MODES }, feather_px: { type: 'number' } },
      required: ['mode'],
    },
    scope: 'document',
    activity: 'mutate',
    native: [
      { editor: 'photoshop', tool: 'ps_select', field: 'mode', exclude: ['inverse'] },
      { editor: 'gimp', tool: 'gimp_select', field: 'mode' },
    ],
    replaces: [],
  };

  it('adds each replaced tool\u2019s unnormalized values as native ops, normalized names winning', () => {
    const { verb, bindings } = withNativeOps(select, (n) => specs.get(n));
    const natives = verb.ops.filter((o) => o.native).map((o) => o.name);
    expect(natives).toEqual(['magic_wand', 'alpha']);
    expect(Object.keys(bindings.photoshop!)).toEqual(['magic_wand']);
    expect(Object.keys(bindings.gimp!).sort()).toEqual(['alpha', 'magic_wand']);
    expect(verb.input.properties).toHaveProperty('tolerance');
    expect(verb.input.properties).toHaveProperty('threshold');
    expect((verb.input.properties as Record<string, { enum: string[] }>).mode.enum).toContain(
      'magic_wand'
    );
  });

  it('runs a native op as the tool itself, with its own fields only', async () => {
    const { bindings } = withNativeOps(select, (n) => specs.get(n));
    const calls: unknown[] = [];
    const ctx = (editor: 'photoshop' | 'gimp') => ({
      doc: { editor, id: '6' },
      invoke: async (tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args });
        return { content: [] };
      },
      has: () => true,
    });
    await bindings.photoshop!.magic_wand.run(
      { mode: 'magic_wand', x: 4, tolerance: 20 },
      ctx('photoshop')
    );
    await bindings.gimp!.magic_wand.run({ mode: 'magic_wand', threshold: 9 }, ctx('gimp'));
    expect(calls).toEqual([
      { tool: 'ps_select', args: { mode: 'magic_wand', x: 4, tolerance: 20 } },
      { tool: 'gimp_select', args: { mode: 'magic_wand', threshold: 9, image: 6 } },
    ]);
    await expect(async () =>
      bindings.gimp!.magic_wand.run({ mode: 'magic_wand', tolerance: 20 }, ctx('gimp'))
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });

  function exportEngine() {
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const adapter = {
      ...photoshopAdapter,
      focus: async () => undefined,
      // No history tracking: its focus-and-read script would take the place of focus above.
      history: undefined,
      listDocuments: async () => [{ id: '3', name: 'a', active: true }],
    };
    const e = new VerbEngine({
      adapters: [adapter],
      invoke: async (tool, args) => {
        calls.push({ tool, args });
        return { content: [] };
      },
      has: () => true,
      spec: (n) => specs.get(n),
    });
    return { e, calls, verb: CORE_VERBS.find((v) => v.name === 'export_photo')! };
  }

  it('merges editor_options into the tool the call reaches, binding values winning', async () => {
    const { e, calls, verb } = exportEngine();
    const r = await e.call(verb, {
      file_path: 'C:/o/a.jpg',
      editor_options: { embed_color_profile: false, quality: 10, maximize_compatibility: true },
    });
    expect(r.isError).toBeFalsy();
    expect(calls[0]).toEqual({
      tool: 'ps_export',
      args: { format: 'jpeg', output_path: 'C:/o/a.jpg', embed_color_profile: false, quality: 10 },
    });
    // maximize_compatibility belongs to the .psd path: reported, not silently dropped.
    expect(r.structuredContent).toMatchObject({
      editor_options_unused: ['maximize_compatibility'],
    });
  });

  it('refuses an editor_options key no reachable tool takes, or a document key, before running', async () => {
    const { e, calls, verb } = exportEngine();
    const bad = await e.call(verb, { file_path: 'C:/o/a.jpg', editor_options: { bogus: 1 } });
    expect(bad.structuredContent).toMatchObject({ code: 'unsupported_field', fields: ['bogus'] });
    const doc = await e.call(verb, { file_path: 'C:/o/a.jpg', editor_options: { id: 9 } });
    expect(doc.structuredContent).toMatchObject({ code: 'unsupported_field' });
    expect(calls).toEqual([]);
  });
});

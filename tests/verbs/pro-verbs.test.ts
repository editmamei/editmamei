/**
 * plan_edit, my_mindset, edit_set, warp_layer and batch: core verbs with their own schemas, every op a Pro
 * op that a module's op provider supplies. Without one, each is refused with needs_pro, except that
 * plan_edit answers with a general plan.
 */
import { describe, expect, it } from 'vitest';
import type { ToolDefinition, ToolResult, ToolSpec } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { KERNEL_ABI } from '@editmamei/kernel/host-api.ts';
import { CORE_VERBS, GENERATED } from '@editmamei/verbs/catalog.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { coveringVerb, legacyToVerb } from '@editmamei/verbs/legacy.ts';
import { generalPlan, orGeneralPlan } from '@editmamei/verbs/general-plan.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
import { DESIGN_MINDSETS } from '@editmamei/verbs/pro-schemas.ts';
import { OpRegistry } from '@editmamei/verbs/providers.ts';

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const textOf = (res: ToolResult) =>
  (res.content ?? []).map((c) => (c as { text?: string }).text).join(' ');

/** verb, its op field, its ops, the tools it replaces, and a call that names one op. */
const VERBS = [
  {
    name: 'plan_edit',
    field: 'op',
    ops: ['find', 'plan', 'review'],
    replaces: ['ps_plan_edit', 'gimp_plan_edit'],
    call: { op: 'plan', mindset: 'retoucher', document: 'ps:7' },
  },
  {
    name: 'my_mindset',
    field: 'op',
    ops: ['questions', 'build', 'save', 'list', 'show', 'delete'],
    replaces: ['ps_my_mindset', 'gimp_my_mindset'],
    call: { op: 'list' },
  },
  {
    name: 'edit_set',
    field: 'op',
    ops: ['start', 'refit', 'review', 'status'],
    replaces: ['ps_edit_photo_set', 'gimp_edit_photo_set'],
    call: { op: 'status', set: 'abc' },
  },
  {
    name: 'warp_layer',
    field: 'mode',
    ops: ['style', 'mesh', 'outline'],
    replaces: ['ps_warp_layer'],
    call: { mode: 'style', warp_style: 'warpArc', document: 'ps:7' },
  },
  {
    name: 'batch',
    field: 'op',
    ops: ['preview', 'run', 'export_action'],
    replaces: ['ps_batch', 'gimp_batch'],
    call: { op: 'preview', input_files: ['C:/x/a.jpg'], editor: 'photoshop' },
  },
] as const;

function host(toolNames: string[]) {
  const registered = new Map<string, ToolDefinition>();
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  for (const name of toolNames) {
    registered.set(name, {
      tool: { name, description: '', inputSchema: { type: 'object', properties: {} } },
      handler: async () => text(name),
    } as ToolDefinition);
  }
  const h = {
    abi: KERNEL_ABI,
    registerTools: (defs: ToolDefinition[]) => {
      for (const d of defs) registered.set(d.tool.name, d);
    },
    invokeTool: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return text(`${name} ran`);
    },
    executeScript: async () => undefined,
    hasTool: (n: string) => registered.has(n),
  } as unknown as HostApi;
  return { h, registered, calls };
}

const enumOf = (registered: Map<string, ToolDefinition>, verb: string, field: string) =>
  (
    (registered.get(verb)!.tool.inputSchema.properties ?? {})[field] as {
      enum?: string[];
    }
  ).enum;

describe('Pro verbs: schema', () => {
  for (const v of VERBS) {
    const spec = CORE_VERBS.find((c) => c.name === v.name)!;
    it(`${v.name} is a core verb whose ops are all Pro`, () => {
      expect(GENERATED.some((g) => g.name === v.name)).toBe(false);
      expect(spec.opField).toBe(v.field);
      expect(spec.input.required).toEqual([v.field]);
      expect(spec.ops.map((o) => o.name)).toEqual(v.ops);
      expect(spec.ops.every((o) => o.tier === 'pro')).toBe(true);
      expect(Object.keys(spec.input.properties ?? {})).toContain(v.field);
    });

    it(`${v.name} replaces its per-editor tools, now covered by the verb`, () => {
      for (const t of v.replaces) {
        expect(legacyToVerb(t)).toBe(v.name);
        expect(coveringVerb(t)).toBe(v.name);
      }
    });
  }

  it('plan_edit names photos as documents, not id/image', () => {
    const props = Object.keys(CORE_VERBS.find((c) => c.name === 'plan_edit')!.input.properties!);
    expect(props).toContain('documents');
    for (const f of ['id', 'ids', 'image', 'images']) expect(props).not.toContain(f);
    const find = CORE_VERBS.find((c) => c.name === 'plan_edit')!.ops.find((o) => o.name === 'find');
    expect(find?.scope).toBe('none');
  });

  it('keeps the tool text neutral: no per-editor tool names', () => {
    for (const v of VERBS) {
      const spec = CORE_VERBS.find((c) => c.name === v.name)!;
      expect(spec.description + JSON.stringify(spec.input)).not.toMatch(/\b(ps|gimp|pc)_[a-z]/);
    }
  });
});

describe('Pro verbs in the verbs module', () => {
  const specs = new Map<string, ToolSpec>();

  it('lists every op while no module supplies any, so the schema reads the same', () => {
    const { h, registered } = host(['ps_ping']);
    createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
    for (const v of VERBS) expect(enumOf(registered, v.name, v.field)).toEqual(v.ops);
  });

  for (const v of VERBS.filter((x) => x.name !== 'plan_edit')) {
    it(`${v.name}: refuses with needs_pro before touching an editor`, async () => {
      const { h, registered, calls } = host(['ps_ping']);
      createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
      const res = (await registered.get(v.name)!.handler({ ...v.call })) as ToolResult;
      expect(res.isError).toBe(true);
      expect(res.structuredContent).toMatchObject({ code: 'needs_pro' });
      expect(textOf(res)).toContain('needs Editmamei Pro.');
      expect(calls).toEqual([]);
    });
  }

  it.each([
    { op: 'plan', document: 'ps:7' },
    { op: 'plan', mindset: 'retoucher', document: 'ps:7' },
    { op: 'find', request: 'make it better' },
    { op: 'review', document: 'ps:7' },
  ])('plan_edit without Pro says so and gives a general plan: %j', async (call) => {
    const { h, registered, calls } = host(['ps_ping']);
    createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
    const res = (await registered.get('plan_edit')!.handler({ ...call })) as ToolResult;
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as Record<string, unknown>;
    // A client may show the model only the structured part: it says all that the text says.
    expect(sc).toMatchObject({ mindset: null, needs_pro: true });
    expect(sc.note).toContain('need Editmamei Pro. No mindset was taken on.');
    const steps = [...((sc.plan as string[]) ?? []), ...(sc.review as string[])];
    for (const s of steps) expect(textOf(res)).toContain(s);
    expect(steps.join(' ')).toContain('get_histogram');
    expect(steps.join(' ')).toContain('Critique it');
    expect(sc.plan === undefined).toBe(call.op === 'review');
    expect(textOf(res).length).toBeLessThan(3500);
    // What it names is on the surface.
    for (const n of ['preview', 'get_histogram', 'compare']) expect(registered.has(n)).toBe(true);
    expect(calls).toEqual([]);
  });

  it.each([{ op: 'plan' }, { op: 'plan', mindset: 'retoucher' }, { op: 'review' }])(
    'gives the general plan with several editors and no photo named: %j',
    async (call) => {
      const { h, registered } = host(['ps_ping', 'gimp_ping']);
      createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
      const res = (await registered.get('plan_edit')!.handler({ ...call })) as ToolResult;
      expect(res.isError, textOf(res)).toBeFalsy();
      expect(res.structuredContent).toMatchObject({ mindset: null, needs_pro: true });
    }
  );

  it.each([
    [{ op: 'nope' }, 'ps_ping'],
    [{ op: 'plan', document: 'nowhere:1' }, 'ps_ping'],
    [{ op: 'plan', document: 'ps:7' }, 'none'],
  ])('plan_edit still refuses a call that is wrong in itself: %j with %s', async (call, tool) => {
    const { h, registered } = host([tool]);
    createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
    const res = (await registered.get('plan_edit')!.handler({ ...call })) as ToolResult;
    expect(res.isError, JSON.stringify(res)).toBe(true);
    expect(res.structuredContent!.code).not.toBe('needs_pro');
  });

  it('gives a design its own general plan, with nothing open and no word on a photo’s light', async () => {
    const { h, registered } = host(['ps_ping']);
    createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
    const res = (await registered.get('plan_edit')!.handler({
      op: 'plan',
      job: 'design',
    })) as ToolResult;
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as { plan: string[]; review: string[]; needs_pro: boolean };
    expect(sc.needs_pro).toBe(true);
    for (const s of [...sc.plan, ...sc.review]) expect(textOf(res)).toContain(s);
    expect(sc.plan.join(' ')).toContain('one or two type families');
    expect(textOf(res)).not.toMatch(/get_histogram|crop and straighten/);
    expect(textOf(generalPlan('plan', undefined, ' Design'))).toContain('one or two type families');
    // A review names no job, so the photo's says what to judge on a page.
    expect(textOf(generalPlan('review'))).toContain('On a page of words and shapes');
  });

  it('plans a new design with no document, with or without a session, whatever is open', async () => {
    for (const sessionKey of [undefined, () => 'chat-1']) {
      const ops = new OpRegistry();
      const { h, registered } = host(['ps_ping', 'gimp_ping', 'ps_list_documents']);
      createVerbsModule({
        spec: (n) => specs.get(n),
        ops,
        ...(sessionKey ? { sessionKey } : {}),
      }).register(h);
      const plan = {
        run: async (a: Record<string, unknown>, ctx: { doc?: unknown }) =>
          text(`plan ${JSON.stringify(a)} on ${JSON.stringify(ctx.doc ?? null)}`),
      };
      ops.register('pro', [
        { verb: 'plan_edit', editor: 'photoshop', ops: { plan } },
        { verb: 'plan_edit', editor: 'gimp', ops: { plan } },
      ]);
      const call = (args: Record<string, unknown>) =>
        registered.get('plan_edit')!.handler({ op: 'plan', ...args }) as Promise<ToolResult>;
      const fresh = await call({ job: 'design' });
      expect(fresh.isError, textOf(fresh)).toBeFalsy();
      expect(textOf(fresh)).toContain('"job":"design"} on null');
      // A mindset that only makes designs says so by itself, unless the call names a photo's job.
      for (const mindset of DESIGN_MINDSETS)
        expect(textOf(await call({ mindset })), mindset).toContain('on null');
      expect(textOf(await call({ mindset: 'Brand Keeper' }))).toContain('on null');
      expect((await call({ mindset: 'headliner', job: 'food' })).isError).toBe(true);
      expect((await call({ mindset: 'retoucher' })).isError).toBe(true);
      // A photo's plan still needs its photo.
      expect((await call({ job: 'food' })).isError).toBe(true);
      // The photo this conversation worked on last is not taken for the new design.
      expect(textOf(await call({ job: 'food', document: 'ps:7' }))).toMatch(/"id":"?7/);
      expect(textOf(await call({ job: 'design' }))).toContain('on null');
      expect(textOf(await call({ job: 'food' }))).toMatch(/"id":"?7/);
      expect(textOf(await call({ job: 'design', document: 'ps:7' }))).toMatch(/"id":"?7/);
      // The field says so itself, after its default: a caller may read no more than the schema.
      const field = (name: string) =>
        (registered.get(name)!.tool.inputSchema.properties!.document as { description: string })
          .description;
      expect(field('plan_edit')).toMatch(
        /(last used|active one)\. Leave it out for a new design \(job=design\), which has none yet\.$/
      );
      expect(field('crop')).not.toContain('design');
    }
  });

  it('without Pro, a design mindset gets the general plan for a design', async () => {
    const { h, registered } = host(['ps_ping']);
    createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
    const plan = (args: object) =>
      registered.get('plan_edit')!.handler({ op: 'plan', ...args }) as Promise<ToolResult>;
    const design = textOf(await plan({ job: 'design' }));
    for (const named of ['headliner', ' Headliner ', 'Brand Keeper', 'brand-keeper']) {
      expect(textOf(await plan({ mindset: named })), named).toBe(design);
    }
    expect(textOf(await plan({ job: 'Design' }))).toBe(design);
    expect(textOf(await plan({ mindset: 'art_director' }))).not.toBe(
      textOf(await plan({ job: 'design' }))
    );
  });

  it('names nothing a GIMP session lacks', () => {
    const said = textOf(generalPlan('plan'));
    expect(said).not.toMatch(/replace_last|\bundo it\b/);
    expect(said).toContain('GIMP has no undo there: keep a history checkpoint');
  });

  it('leaves another refusal of plan_edit a refusal', () => {
    const other = { ...text('No.'), isError: true, structuredContent: { code: 'bad_input' } };
    expect(orGeneralPlan(other, 'plan')).toBe(other);
  });

  it('runs an op once a module provides it, and lists only the ops supplied', async () => {
    const ops = new OpRegistry();
    const { h, registered } = host(['ps_ping']);
    createVerbsModule({ spec: (n) => specs.get(n), ops }).register(h);
    ops.register('pro', [
      {
        verb: 'plan_edit',
        editor: 'photoshop',
        ops: {
          find: { run: async (a) => text(`find ${JSON.stringify(a)}`) },
          plan: { run: async (a) => text(`plan ${JSON.stringify(a)}`) },
        },
      },
      {
        verb: 'warp_layer',
        editor: 'photoshop',
        ops: { style: { run: async (a) => text(`warp ${JSON.stringify(a)}`) } },
      },
    ]);
    expect(enumOf(registered, 'plan_edit', 'op')).toEqual(['find', 'plan']);
    expect(enumOf(registered, 'warp_layer', 'mode')).toEqual(['style']);
    // the verbs nothing supplied keep their full list
    expect(enumOf(registered, 'edit_set', 'op')).toEqual(['start', 'refit', 'review', 'status']);
    const res = (await registered
      .get('plan_edit')!
      .handler({ op: 'plan', mindset: 'retoucher', document: 'ps:3' })) as ToolResult;
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toContain('plan {"op":"plan","mindset":"retoucher"}');
    // an op the module left out is still refused
    const review = (await registered
      .get('plan_edit')!
      .handler({ op: 'review', document: 'ps:3' })) as ToolResult;
    expect(review.structuredContent).toMatchObject({ code: 'needs_pro' });
  });

  it('plan_edit op=find needs no document', async () => {
    const ops = new OpRegistry();
    const { h, registered } = host(['ps_ping']);
    createVerbsModule({ spec: (n) => specs.get(n), ops }).register(h);
    ops.register('pro', [
      {
        verb: 'plan_edit',
        editor: 'photoshop',
        ops: { find: { run: async () => text('found') } },
      },
    ]);
    const res = (await registered
      .get('plan_edit')!
      .handler({ op: 'find', request: 'moody street' })) as ToolResult;
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toContain('found');
  });
});

describe('Pro verbs: legacy mapping', () => {
  it('converts ps_plan_edit: op defaults to plan, id and ids become documents', () => {
    expect(convertCall('ps_plan_edit', { mindset: 'retoucher', id: 12 })).toEqual({
      verb: 'plan_edit',
      exact: true,
      args: { op: 'plan', mindset: 'retoucher', document: 'ps:12' },
    });
    expect(convertCall('ps_plan_edit', { op: 'review', ids: [3, 4] })).toEqual({
      verb: 'plan_edit',
      exact: true,
      args: { op: 'review', documents: ['ps:3', 'ps:4'] },
    });
    expect(convertCall('ps_plan_edit', { op: 'find', request: 'wedding' })).toEqual({
      verb: 'plan_edit',
      exact: true,
      args: { op: 'find', request: 'wedding' },
    });
    // the tool refuses a photo for op=find: the call stays as it is
    expect(convertCall('ps_plan_edit', { op: 'find', request: 'x', id: 1 }).exact).toBe(false);
  });

  it('converts gimp_plan_edit with image and images', () => {
    expect(convertCall('gimp_plan_edit', { op: 'plan', mindset: 'romantic', image: 2 })).toEqual({
      verb: 'plan_edit',
      exact: true,
      args: { op: 'plan', mindset: 'romantic', document: 'gimp:2' },
    });
    expect(convertCall('gimp_plan_edit', { op: 'review', images: [1, 2] })).toEqual({
      verb: 'plan_edit',
      exact: true,
      args: { op: 'review', documents: ['gimp:1', 'gimp:2'] },
    });
  });

  it('converts my_mindset, edit_set and warp_layer as they are', () => {
    expect(convertCall('ps_my_mindset', { op: 'list' })).toEqual({
      verb: 'my_mindset',
      exact: true,
      args: { op: 'list' },
    });
    expect(convertCall('gimp_my_mindset', { op: 'show', name: 'street-light' })).toEqual({
      verb: 'my_mindset',
      exact: true,
      args: { op: 'show', name: 'street-light' },
    });
    // a set opens photos in one editor: the old name's editor stays the call's editor
    expect(convertCall('gimp_edit_photo_set', { op: 'status', set: 'abc' })).toEqual({
      verb: 'edit_set',
      exact: true,
      args: { op: 'status', set: 'abc', editor: 'gimp' },
    });
    expect(convertCall('ps_warp_layer', { mode: 'style', warp_style: 'warpArc' })).toEqual({
      verb: 'warp_layer',
      exact: true,
      args: { mode: 'style', warp_style: 'warpArc' },
    });
    expect(convertCall('ps_warp_layer', {}).exact).toBe(false);
    expect(convertCall('ps_warp_layer', { mode: 'along' }).exact).toBe(false);
  });

  it('converts ps_batch: output_folder, and its action names and time budget as editor_options', () => {
    const recipe = [
      { op: 'crop_to_aspect', aspect_width: 4, aspect_height: 5 },
      { op: 'save_as_jpeg', quality: 10 },
    ];
    expect(
      convertCall('ps_batch', {
        op: 'run',
        input_files: ['C:/in/a.jpg'],
        destination_folder: 'C:/out',
        recipe,
        action_name: 'Crop 4x5',
        timeout_ms: 60000,
      })
    ).toEqual({
      verb: 'batch',
      exact: true,
      args: {
        op: 'run',
        input_files: ['C:/in/a.jpg'],
        output_folder: 'C:/out',
        recipe,
        editor: 'photoshop',
        editor_options: { action_name: 'Crop 4x5', timeout_ms: 60000 },
      },
    });
    expect(convertCall('ps_batch', { op: 'preview', input_files: ['C:/in/a.jpg'] })).toEqual({
      verb: 'batch',
      exact: true,
      args: { op: 'preview', input_files: ['C:/in/a.jpg'], editor: 'photoshop' },
    });
  });

  it("keeps a ps_batch run that saves no jpg: it kept each photo's own format, batch writes one", () => {
    const c = convertCall('ps_batch', {
      op: 'run',
      input_files: ['C:/in/a.png'],
      destination_folder: 'C:/out',
      recipe: [{ op: 'flip', axis: 'horizontal' }],
    });
    expect(c.exact).toBe(false);
  });

  it('converts gimp_batch: its long-edge resize becomes the recipe', () => {
    expect(
      convertCall('gimp_batch', {
        op: 'run',
        source_folder: 'C:/in',
        output_folder: 'C:/out',
        max_long_edge: 2048,
        format: 'webp',
        quality: 80,
      })
    ).toEqual({
      verb: 'batch',
      exact: true,
      args: {
        op: 'run',
        source_folder: 'C:/in',
        output_folder: 'C:/out',
        recipe: [{ op: 'resize', long_edge: 2048 }],
        format: 'webp',
        quality: 80,
        editor: 'gimp',
      },
    });
  });
});

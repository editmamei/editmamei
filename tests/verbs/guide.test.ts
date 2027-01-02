/**
 * Guided verbs (decision 97): a lean served description and schema, `tool_guide` for the rest,
 * and a refused call that says where to look.
 */
import { describe, expect, it } from 'vitest';
import type { ToolDefinition, ToolSpec } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { CORE_VERBS, type GeneratedVerb } from '@editmamei/verbs/catalog.ts';
import { buildGenerated } from '@editmamei/verbs/generate.ts';
import { teach } from '@editmamei/verbs/engine.ts';
import {
  leadSentences,
  guidePointer,
  searchGuides,
  servedProperties,
} from '@editmamei/verbs/guide.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
import type { PlainTool } from '@editmamei/verbs/guide.ts';
import { VerbError, type VerbSpec } from '@editmamei/verbs/types.ts';

function surface(served?: (name: string) => PlainTool | undefined) {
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
  createVerbsModule({ spec: () => undefined, served }).register(h);
  const guide = async (args: Record<string, unknown>) => {
    const r = await registered.get('tool_guide')!.handler(args);
    const text = (r.content[0] as { text: string }).text;
    return { ...r, text };
  };
  return { registered, guide };
}

const verb = (name: string) => CORE_VERBS.find((v) => v.name === name)!;

describe('guided descriptions', () => {
  it('sends a new design to a design plan, also around a photo, wherever one could start', async () => {
    const { registered, guide } = surface();
    const said = (name: string) => registered.get(name)!.tool.description ?? '';
    expect(said('plan_edit')).toContain(
      'A new design (poster, menu, book cover), also around a photo: job=design.'
    );
    expect(said('new_canvas')).toContain(
      'A poster, a flyer or a book cover starts with plan_edit job=design, where it is listed.'
    );
    const { text } = await guide({ tool: 'plan_edit', op: 'plan' });
    expect(text).toContain('leave `document` out, also when it is made around an open photo');
    expect(text).not.toContain('no document open');
  });

  it('serves the top verbs guided, each ending with its pointer', () => {
    const { registered } = surface();
    for (const name of [
      'add_effect',
      'add_adjustment',
      'develop',
      'warp_layer',
      'retouch',
      'plan_edit',
      'select',
      'my_mindset',
      'fill',
    ]) {
      const desc = registered.get(name)!.tool.description ?? '';
      expect(desc.endsWith(guidePointer(name)), name).toBe(true);
      expect(desc.length, name).toBeLessThanOrEqual(800);
    }
  });

  it('lists op names alone when one line per op would pass the cap', () => {
    const desc = verb('add_effect').description;
    expect(desc).toContain('\ntype: gaussian_blur, motion_blur,');
    expect(desc).not.toContain('- gaussian_blur:');
    // A verb whose op lines fit keeps them.
    expect(verb('fill').description).toContain('\n- color_layer: ');
  });

  it('cuts each served field to one short line, and keeps the full text for the guide', () => {
    const select = verb('select');
    const full = (select.input.properties as Record<string, { description: string }>).region;
    const served = servedProperties(select, { ...select.input.properties }) as Record<
      string,
      { description: string }
    >;
    expect(served.region.description.length).toBeLessThanOrEqual(200);
    expect(full.description.startsWith(served.region.description.replace(/…$/, ''))).toBe(true);
    // An unguided verb is served as written.
    const plain = { ...select, guide: undefined } as VerbSpec;
    expect(servedProperties(plain, { region: full })).toEqual({ region: full });
  });

  it('takes a short line when the spec gives one', () => {
    const v = { guide: { short: { x: 'Short.' } } } as Pick<VerbSpec, 'guide'>;
    expect(servedProperties(v, { x: { type: 'string', description: 'Long. And more.' } })).toEqual({
      x: { type: 'string', description: 'Short.' },
    });
  });

  it('keeps the whole sentences that fit, and cuts a long first one at a word', () => {
    expect(leadSentences('Photoshop. false bakes it.')).toBe('Photoshop. false bakes it.');
    expect(leadSentences('One. Two. Three.', 9)).toBe('One. Two.');
    expect(leadSentences('One. Two', 7)).toBe('One.');
    const cut = leadSentences(`${'word '.repeat(60)}end.`, 50);
    expect(cut.length).toBeLessThanOrEqual(50);
    expect(cut.endsWith('word…')).toBe(true);
  });

  it('moves a generated verb’s own description into its guide', () => {
    const g: GeneratedVerb = {
      name: 'relight',
      family: 'editing',
      title: 'Relight',
      from: { photoshop: 'ps_relight' },
      activity: 'mutate',
      description: 'Relight the photo.',
      guide: {},
    };
    const long = `Relight a photo with ps_relight. ${'More detail. '.repeat(200)}`;
    const spec = (tool: string): ToolSpec | undefined =>
      tool === 'ps_relight'
        ? {
            name: 'ps_relight',
            description: long,
            inputSchema: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['preview', 'export_action', 'run'] },
                recipe: { type: 'object', description: `The recipe. ${'Detail. '.repeat(50)}` },
              },
              required: ['op'],
            },
          }
        : undefined;
    const built = buildGenerated(g, spec)!.verb;
    expect(built.description.length).toBeLessThanOrEqual(800);
    expect(built.description.endsWith(guidePointer('relight'))).toBe(true);
    expect(built.guide?.notes?.[0]).toContain('More detail.');
  });
});

describe('tool_guide', () => {
  it('gives one tool’s guide: each op, its fields in full, editors, example and old names', async () => {
    const { guide } = surface();
    const r = await guide({ tool: 'select' });
    expect(r.isError).toBeUndefined();
    expect(r.text).toContain('# select: ');
    expect(r.text).toContain('## mode=subject');
    expect(r.text).toContain('Runs in: ');
    expect(r.text).toContain('Example: {"mode":');
    expect(r.text).toContain('Replaces the old tools: ');
    expect(r.text).toContain('ps_select_subject');
    expect(r.text).not.toContain('tool_guide tool=select.');
    const s = r.structuredContent as { tool: string; op_field: string; ops: unknown[] };
    expect(s.tool).toBe('select');
    expect(s.op_field).toBe('mode');
    expect(s.ops).toHaveLength(verb('select').ops.length);
  });

  it('narrows to one op', async () => {
    const { guide } = surface();
    const r = await guide({ tool: 'select', op: 'subject' });
    expect(r.text).toContain('## mode=subject');
    expect(r.text).not.toContain('## mode=sky');
    expect((r.structuredContent as { ops: unknown[] }).ops).toHaveLength(1);
  });

  it('carries a Pro verb’s full text as a note', async () => {
    const { guide } = surface();
    const r = await guide({ tool: 'plan_edit', op: 'find' });
    expect(r.text).toContain('op=find (needs `request`)');
  });

  it('says that a batch crop goes around each photo’s subject, and where it is centered', async () => {
    const { guide } = surface();
    const { text } = await guide({ tool: 'batch' });
    expect(text).toContain('crop to that ratio (4, 5 for 4:5) that keeps the main subject');
    expect(text).toContain('centered where none is found');
    expect(text).toContain('where each crop went');
    expect(text).toContain('a crop, a resize by long_edge or one side, or raw settings run photo');
    expect(text).not.toContain('a centered crop to that ratio');
  });

  it('says which Photoshop batches keep one centered crop, and skip photos of another aspect', async () => {
    const { guide } = surface();
    const { text } = await guide({ tool: 'batch' });
    expect(text).toContain('An action holds one crop for every photo, a centered one');
    expect(text).toContain(
      'a run with source_aspect or atn_path, which stays in the batch loop, writes jpg only, and with a crop skips and names photos of another aspect'
    );
    expect(text).toContain('Leave both out to keep each photo’s subject');

    // The served line is cut short: what the field costs must be in it.
    const batch = verb('batch');
    const served = servedProperties(batch, { ...batch.input.properties }) as Record<
      string,
      { description: string }
    >;
    expect(served.source_aspect.description).toMatch(/^Photoshop only: .*one centered crop/);
    expect(served.source_aspect.description).toContain(
      'Leave it and atn_path out of a run to crop each photo around its own subject.'
    );
    expect(text).toContain(
      'A crop with either, or in export_action, skips and names photos of another aspect'
    );
  });

  it('refuses an unknown tool or op, naming what there is', async () => {
    const { guide } = surface();
    const bad = await guide({ tool: 'nope' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/^There is no tool named nope\./);
    const badOp = await guide({ tool: 'select', op: 'nope' });
    expect(badOp.isError).toBe(true);
    expect(badOp.text).toContain('select has no mode nope. It has: all, none,');
  });

  it('answers for a served tool that is not a verb, from its own schema, and only for one served', async () => {
    const listFolder: PlainTool = {
      name: 'list_folder',
      title: 'List a folder',
      description: 'Lists the photos in a folder.',
      inputSchema: {
        properties: {
          folder: { type: 'string', description: 'The folder to list.' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'How many to list.' },
        },
        required: ['folder'],
      },
    };
    const { guide } = surface((name) => (name === 'list_folder' ? listFolder : undefined));
    const r = await guide({ tool: 'list_folder' });
    expect(r.isError).toBeUndefined();
    expect(r.text).toBe(
      [
        '# list_folder: List a folder',
        '',
        'Lists the photos in a folder.',
        '',
        '## Fields',
        '- `folder` (required) (string): The folder to list.',
        '- `limit` (integer; 1 to 500): How many to list.',
      ].join('\n')
    );
    expect(r.structuredContent).toEqual({
      tool: 'list_folder',
      fields: ['folder', 'limit'],
      required: ['folder'],
    });
    const op = await guide({ tool: 'list_folder', op: 'x' });
    expect(op.isError).toBe(true);
    expect(op.text).toBe('list_folder has no ops.');
    // A tool the surface hides (an old per-editor name) is still unknown to the guide.
    const hidden = await guide({ tool: 'ps_select_subject' });
    expect(hidden.isError).toBe(true);
    expect(hidden.text).toMatch(/^There is no tool named ps_select_subject\./);
    // A verb still gets its own guide, not the plain one.
    expect((await guide({ tool: 'select' })).text).toMatch(/^# select: /);
  });

  it('lists every tool by family when asked for none, a served own-name tool included', async () => {
    const report: PlainTool = { name: 'report_problem', inputSchema: {} };
    const { registered } = surface((name) => (name === 'report_problem' ? report : undefined));
    const r = await registered.get('tool_guide')!.handler({});
    expect(r.isError).toBeFalsy();
    const text = r.content.map((c) => (c.type === 'text' ? c.text : '')).join('\n');
    expect(text).toContain('Help: status, tool_guide, report_problem');
    const { families } = r.structuredContent as { families: { tools: string[] }[] };
    expect(families.flatMap((f) => f.tools)).toEqual(
      expect.arrayContaining(['select', 'plan_edit', 'report_problem'])
    );
    // One not served is left out of its family.
    expect(text).not.toContain('list_folder');
  });

  it('finds the verb for an old tool name first, and verbs and ops for words', async () => {
    const { guide } = surface();
    const old = await guide({ query: 'ps_select_subject' });
    const matches = (old.structuredContent as { matches: { tool: string; why: string }[] }).matches;
    // An old name finds its verb alone: its words would match half the surface.
    expect(matches).toEqual([{ tool: 'select', why: 'ps_select_subject is now select' }]);
    expect(old.text).toContain('Then: tool_guide tool=<name>');
    const words = await guide({ query: 'gaussian blur' });
    expect(words.text).toContain('- add_effect op gaussian_blur: ');
    // Filler words don't count, and a word finds its stem ("wires" finds "wire").
    const job = searchGuides(CORE_VERBS, 'remove the wires');
    expect(job.slice(0, 3).map((m) => m.tool)).toContain('retouch');
    const none = await guide({ query: 'zzzz' });
    expect(none.text).toBe('Nothing matches "zzzz". tool_guide with no fields lists every tool.');
  });

  it('ranks by name, op and title, and drops matches far below the best', () => {
    const m = searchGuides(CORE_VERBS, 'retouch');
    expect(m[0].tool).toBe('retouch');
    expect(m.length).toBeLessThan(10);
  });
});

describe('a refused call to a guided verb', () => {
  it('says where to look, with the op when it is one the verb has', () => {
    const select = verb('select');
    const e = teach(select, { mode: 'subject' }, new VerbError('No.', 'unsupported_field'));
    expect(e.message).toBe('No. How to call it: tool_guide tool=select op=subject.');
    expect(e.extra.guide).toEqual({ tool: 'select', op: 'subject' });
    const noOp = teach(select, { mode: 'nope' }, new VerbError('No.', 'bad_input'));
    expect(noOp.message).toBe('No. How to call it: tool_guide tool=select.');
  });

  it('leaves other refusals and unguided verbs as they were', () => {
    const select = verb('select');
    const pro = new VerbError('Pro.', 'needs_pro');
    expect(teach(select, {}, pro)).toBe(pro);
    const plain = { ...select, guide: undefined } as VerbSpec;
    const bad = new VerbError('No.', 'bad_input');
    expect(teach(plain, {}, bad)).toBe(bad);
  });
});

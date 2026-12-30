// The chat on the engine's verb surface (Engine 2): tool choice by family, what is never offered or run, the plan-mode and
// approval rules for verb names (path-taking verbs ask exactly as the old tools did), and the screens' tool-name helpers.
import { describe, expect, it } from 'vitest';
import { MY_MINDSET_INPUT } from '../../src/verbs/pro-schemas';
import { ApprovalPolicy } from '../src/lib/chat/approvals';
import { describeCall } from '../src/lib/chat/describe';
import { LastPlan, MINDSET_TOOL_SPEC_VERBS, planWithMindset, plannerOf } from '../src/lib/chat/preplan';
import {
  FOLDER_CALLS,
  approvalNeed,
  folderReadPaths,
  isChatDenied,
  isLookOnly,
  pathArgLines,
  planRefuses,
  chatTools,
  readPaths,
  toolSpecsForView,
  toolView,
  writePaths,
} from '../src/lib/chat/tools';
import { isVerbSurface, verbTools } from '../src/lib/chat/verbs';
import { CORE_VERBS, buildCatalog, catalogText, verbFamilies } from '../src/lib/chat/families';
import { defaultEditorOptions } from '../src/lib/default-editor';
import {
  drivenEditor,
  editorAwaitingRestart,
  hasMindsets,
  mindsetTool,
  openTool,
  pingFromStatus,
  pingTool,
} from '../src/lib/tool-names';
import { ESCAPE_HATCHES } from '../../src/verbs/catalog';
import type { ToolInfo } from '../src/lib/engine.svelte';

const str = { type: 'string' };
const verb = (
  name: string,
  family: string,
  props: string[] = [],
  annotations: ToolInfo['annotations'] = {}
): ToolInfo => ({
  name,
  description: name,
  family,
  inputSchema: { type: 'object', properties: Object.fromEntries(props.map((p) => [p, str])) },
  annotations,
});
const legacy = (name: string, props: string[] = []): ToolInfo =>
  verb(name, '', props) && {
    name,
    description: name,
    inputSchema: { type: 'object', properties: Object.fromEntries(props.map((p) => [p, str])) },
    annotations: {},
  };

const VERBS: ToolInfo[] = [
  verb('status', 'help', [], { readOnlyHint: true }),
  verb('open_photo', 'photos', ['file_path', 'bit_depth', 'editor', 'editor_options']),
  verb('inspect', 'photos', ['what', 'document'], { readOnlyHint: true }),
  verb('preview', 'photos', ['max_px', 'document'], { readOnlyHint: true }),
  verb('select', 'editing', ['mode', 'region', 'document']),
  verb('add_adjustment', 'editing', ['type', 'cl_lut_name', 'document']),
  verb('layer', 'editing', ['op', 'document']),
  verb('layer_mask', 'editing', ['op', 'source', 'document']),
  verb('export_photo', 'photos', ['file_path', 'overwrite', 'document'], {}),
  verb('history', 'photos', ['op', 'steps', 'document']),
  verb('run_steps', 'automation', ['steps']),
  verb('actions', 'automation', ['op']),
  verb('batch', 'automation', ['recipe']),
  verb('close_photo', 'photos', ['save', 'document'], { destructiveHint: true }),
  verb('crop', 'photos', ['left'], { destructiveHint: true }),
  verb('transform_image', 'photos', ['op'], { destructiveHint: true }),
  verb('new_canvas', 'photos', ['width']),
  verb('get_histogram', 'photos', [], { readOnlyHint: true }),
  verb('mark_up', 'photos', ['document', 'regions'], { readOnlyHint: true }),
  verb('add_effect', 'editing', ['type', 'map_path']),
  verb('place_image', 'editing', ['file_path', 'at', 'document']),
  verb('develop', 'editing', ['file_path', 'preset'], { destructiveHint: true }),
  verb('replace_sky', 'editing', ['sky_file']),
  verb('retouch', 'editing', ['op', 'offset_px'], { destructiveHint: true }),
  verb('modify_selection', 'editing', ['op'], { destructiveHint: true }),
  verb('text', 'design', ['text']),
  verb('plan_edit', 'mindsets', ['op', 'document']),
  verb('my_mindset', 'mindsets', ['op']),
  // Only a server lists these two, and marks them as changing the photo.
  verb('apply_look', 'mindsets', ['look'], { destructiveHint: true }),
  verb('product_shot', 'design', ['marketplace'], { destructiveHint: true }),
  // Tools served under their own names carry a family on the verb surface, as the server stamps it.
  verb('make_graphic', 'design', ['html']),
  verb('list_folder', 'photos', ['path']),
  legacy('ps_fill_layer'),
  legacy('ps_execute_script', ['script']),
  legacy('ps_report_problem'),
];
const names = (t: ToolInfo[]) => t.map((x) => x.name);

describe('the verb surface', () => {
  it('is recognized by the family the engine puts on each verb', () => {
    expect(isVerbSurface(VERBS)).toBe(true);
    expect(isVerbSurface([legacy('ps_ping'), legacy('gimp_ping')])).toBe(false);
  });

  const catalogOf = (tools: ToolInfo[]) =>
    buildCatalog(toolSpecsForView(chatTools(tools), toolView('hosted', false, false)), {
      verbFamilies: verbFamilies(tools),
    });

  it('offers every verb, never a leftover per-editor name', () => {
    const offered = names(chatTools(VERBS));
    for (const n of ['status', 'open_photo', 'select', 'new_canvas', 'place_image', 'text', 'develop', 'make_graphic'])
      expect(offered, n).toContain(n);
    expect(offered.some((n) => /^(ps|gimp|pc)_/.test(n))).toBe(false);
  });

  it("starts with the Help family and the core verbs loaded, and files the rest in the engine's families", () => {
    const catalog = catalogOf(VERBS);
    expect([...catalog.core].sort()).toEqual(
      ['status', 'load_tools', ...CORE_VERBS.filter((n) => VERBS.some((v) => v.name === n))].sort()
    );
    // Editing loads in parts; the other families are the engine's own.
    expect(catalog.families.map((f) => f.id)).toEqual([
      'photos',
      'adjustments',
      'effects',
      'raw',
      'selections',
      'layers',
      'retouch',
      'design',
      'mindsets',
    ]);
    expect(catalog.families.map((f) => f.label)).toContain('Mindsets and looks');
    expect(catalog.familyOf.get('add_adjustment')?.id).toBe('adjustments');
    expect(catalog.familyOf.get('layer_mask')?.id).toBe('selections');
    expect(catalog.familyOf.get('develop')?.id).toBe('raw');
    expect(catalog.familyOf.get('crop')?.id).toBe('photos');
    expect(catalog.familyOf.get('text')?.id).toBe('design');
    expect(catalog.familyOf.get('plan_edit')?.id).toBe('mindsets');
    // Every tool the chat offers is core or in exactly one family.
    for (const n of names(chatTools(VERBS)))
      expect(catalog.core.has(n) !== catalog.familyOf.has(n), n).toBe(true);
  });

  it('never makes a family of the runners, and lists every family with its tools for the model', () => {
    const catalog = catalogOf(VERBS);
    expect(catalog.families.some((f) => f.id === 'automation' || f.id === 'hosting')).toBe(false);
    const text = catalogText(catalog);
    expect(text).toContain('- adjustments: ');
    expect(text).toContain('add_adjustment');
    expect(text).not.toContain('run_steps');
  });

  it('never offers a verb of a family the chat leaves out, even one CHAT_DENIED does not name', () => {
    const tools = [...VERBS, verb('new_runner', 'automation'), verb('upload', 'hosting')];
    const catalog = buildCatalog(toolSpecsForView(tools, toolView('hosted', false, false)), { verbFamilies: verbFamilies(tools) });
    for (const n of ['new_runner', 'upload']) {
      expect(catalog.specs.map((s) => s.name), n).not.toContain(n);
      expect(catalog.familyOf.has(n), n).toBe(false);
    }
  });

  it('files an Editing verb with no part under More editing, so it is never lost', () => {
    const catalog = catalogOf([...VERBS, verb('new_editing_verb', 'editing')]);
    expect(catalog.familyOf.get('new_editing_verb')?.label).toBe('More editing');
  });

  it("files a tool a host lists with no family by the engine's own family, and an unknown one last", () => {
    const unstamped = (name: string): ToolInfo => ({ name, description: name, inputSchema: { type: 'object' }, annotations: {} });
    // A host that serves make_graphic under its own name may list it without a family: it is still Design, so loading
    // design gives it. Filed last, a design request would not find it.
    const tools = [
      ...VERBS.filter((t) => t.name !== 'make_graphic'),
      unstamped('make_graphic'),
      unstamped('manage_filters'),
      unstamped('host_only_tool'),
    ];
    const catalog = catalogOf(tools);
    expect(catalog.familyOf.get('make_graphic')?.id).toBe('design');
    expect(catalog.familyOf.get('manage_filters')?.id).toBe('effects');
    expect(catalog.families.at(-1)?.id).toBe('mindsets');
    expect(catalog.familyOf.get('host_only_tool')?.id).toBe('mindsets');
    // A tool of a family the chat leaves out (hosting) is still never offered when it is listed with no family.
    expect(isChatDenied('my_photos')).toBe(false);
    expect(catalogOf([...tools, unstamped('my_photos')]).specs.map((s) => s.name)).not.toContain('my_photos');
  });

  it('keeps the per-editor path for an engine without verbs', () => {
    const old = [
      legacy('ps_ping'),
      legacy('ps_open_document', ['file_path']),
      legacy('gimp_ping'),
      legacy('gimp_open_document', ['file_path']),
      legacy('ps_fill_layer'),
    ];
    expect(names(chatTools(old, { photoshopFound: true }))).toEqual(['ps_ping', 'ps_open_document', 'ps_fill_layer']);
    expect(names(chatTools(old, { photoshopFound: false }))).toEqual(['gimp_ping', 'gimp_open_document']);
    expect(verbTools(old)).toEqual([]);
  });
});

describe('what the chat never offers or runs', () => {
  it("denies the runners and every raw escape hatch but the chat's own folder listing", () => {
    for (const n of [
      'run_steps',
      'actions',
      'batch',
      ...ESCAPE_HATCHES.filter((h) => h !== 'list_folder'),
    ]) {
      expect(isChatDenied(n), n).toBe(true);
    }
    expect(isChatDenied('list_folder')).toBe(false);
    // Recipe verbs are in the engine's automation group, whatever their family. Only the two the chat names are offered.
    for (const n of ['my_looks', 'make', 'crop_for_platform', 'check_listing'])
      expect(isChatDenied(n), n).toBe(true);
    for (const n of ['apply_look', 'product_shot']) expect(isChatDenied(n), n).toBe(false);
  });

  it("keeps them out of both lists, and out of the approval policy's reach in every mode", () => {
    {
      const offered = names(chatTools(VERBS));
      for (const n of [
        'run_steps',
        'actions',
        'batch',
        'ps_execute_script',
        'ps_report_problem',
      ]) {
        expect(offered, n).not.toContain(n);
      }
    }
    const p = new ApprovalPolicy(
      () => undefined,
      () => 'all'
    );
    for (const n of ['run_steps', 'actions', 'batch']) {
      expect(p.needs({ id: n, name: n, args: {} }), n).toEqual({
        destructive: true,
        everyTime: true,
      });
    }
  });
});

describe('the two built-in recipes the chat offers', () => {
  const lookup = (n: string) => VERBS.find((v) => v.name === n);

  it('are listed, and load with their own families', () => {
    expect(names(chatTools(VERBS))).toEqual(expect.arrayContaining(['apply_look', 'product_shot']));
    const catalog = buildCatalog(
      toolSpecsForView(chatTools(VERBS), toolView('hosted', false, false)),
      { verbFamilies: verbFamilies(VERBS) }
    );
    expect(catalog.familyOf.get('apply_look')?.id).toBe('mindsets');
    expect(catalog.familyOf.get('product_shot')?.id).toBe('design');
  });

  it('ask on every call unless everything is allowed, and Plan mode refuses them', async () => {
    const p = new ApprovalPolicy(lookup);
    for (const name of ['apply_look', 'product_shot']) {
      const call = { id: name, name, args: {} };
      expect(p.needs(call), name).toMatchObject({ destructive: true, everyTime: true });
      const answer = p.ask(call, new AbortController().signal);
      p.decide(call.id, name, 'allow-chat');
      expect(await answer, name).toBe(true);
      expect(p.needs(call), `${name}, after "allow for this chat"`).not.toBeNull();
      expect(planRefuses(lookup(name), 'plan', 'plan'), name).toBe(true);
    }
  });
});

describe('Plan mode on verbs', () => {
  const t = (n: string) => VERBS.find((v) => v.name === n);
  it('lets the read-only verbs and the planners through, and refuses what can change the photo', () => {
    for (const n of ['status', 'inspect', 'preview', 'get_histogram', 'plan_edit', 'my_mindset'])
      expect(isLookOnly(t(n)), n).toBe(true);
    for (const n of [
      'open_photo',
      'select',
      'add_adjustment',
      'export_photo',
      'history',
      'close_photo',
      'crop',
      'layer',
    ])
      expect(isLookOnly(t(n)), n).toBe(false);
    expect(planRefuses(t('add_adjustment'), 'plan', 'plan')).toBe(true);
    expect(planRefuses(t('preview'), 'plan', 'plan')).toBe(false);
  });
});

describe('path-taking verbs ask as the old tools did', () => {
  const lookup = (n: string) => VERBS.find((v) => v.name === n);
  const policy = (
    mode: 'all' | 'risky' = 'risky',
    realPath = async (p: string) => p,
    home = '/Users/me',
    work: string | null = null
  ) =>
    new ApprovalPolicy(
      lookup,
      () => mode,
      realPath,
      async () => ({ work, temp: null, home }),
      async () => false
    );
  let n = 0;
  const call = (name: string, args: Record<string, unknown>) => ({
    id: `${name}-${++n}`,
    name,
    args,
  });

  it('open_photo, place_image, develop and export_photo ask every time, even with a folder allowed for the chat', () => {
    for (const name of ['open_photo', 'place_image', 'develop', 'export_photo']) {
      expect(approvalNeed(lookup(name), { file_path: '/Users/me/a.jpg' }), name).toMatchObject({
        everyTime: true,
      });
      expect(approvalNeed(lookup(name)), `${name} (schema names a path)`).toMatchObject({
        everyTime: true,
      });
    }
  });

  it('a read outside the allowed places asks in every mode, for each verb that reads a file', async () => {
    const p = policy('all');
    const asks = { destructive: false, everyTime: true, outside: true };
    expect(await p.check(call('open_photo', { file_path: '/Users/me/Secret/a.jpg' }))).toEqual(
      asks
    );
    expect(await p.check(call('place_image', { file_path: '/Users/me/Secret/a.png' }))).toEqual(
      asks
    );
    expect(await p.check(call('replace_sky', { sky_file: '/Users/me/Secret/sky.jpg' }))).toEqual(
      asks
    );
    expect(
      await p.check(call('add_effect', { type: 'displace', map_path: '/Users/me/Secret/m.psd' }))
    ).toEqual(asks);
    expect(
      await p.check(
        call('add_adjustment', { type: 'color_lookup', cl_lut_name: '/Users/me/Secret/x.cube' })
      )
    ).toEqual(asks);
    expect(await p.check(call('develop', { file_path: '/Users/me/Secret/a.nef' }))).toMatchObject({
      outside: true,
    });
  });

  it('export_photo is a save, not a read: outside the allowed places it asks as a save, and overwrite always asks', async () => {
    expect(readPaths('export_photo', { file_path: '/Users/me/Out/a.jpg' })).toEqual([]);
    expect(writePaths('export_photo', { file_path: '/Users/me/Out/a.jpg' })).toEqual([
      '/Users/me/Out/a.jpg',
    ]);
    const p = policy('all');
    expect(await p.check(call('export_photo', { file_path: '/Users/me/Out/a.jpg' }))).toEqual({
      destructive: false,
      everyTime: true,
      writeOutside: true,
    });
    const inWork = policy('all', async (x) => x, '/Users/me', '/Users/me/Work');
    expect(
      await inWork.check(call('export_photo', { file_path: '/Users/me/Work/a.jpg' }))
    ).toBeNull();
    expect(
      await inWork.check(
        call('export_photo', { file_path: '/Users/me/Work/a.jpg', overwrite: true })
      )
    ).toMatchObject({ overwrite: true });
  });

  it('names that are not files stay unasked: a saved selection, a mask source, a brush path', () => {
    expect(readPaths('saved_selection', { op: 'load', name: 'My selection' })).toEqual([]);
    expect(readPaths('layer_mask', { op: 'create', source: 'selection' })).toEqual([]);
    expect(readPaths('paint', { points: [[0, 0]] })).toEqual([]);
    expect(approvalNeed(lookup('select'), { mode: 'subject' })).toMatchObject({ everyTime: false });
  });

  it('a folder allowed for the chat covers open_photo and place_image reads, and only those', async () => {
    const p = policy('risky');
    const grant = { id: 'g', name: 'list_folder', args: { path: '/Users/me/Brand' } };
    const lf = {
      name: 'list_folder',
      annotations: { readOnlyHint: true },
      inputSchema: { type: 'object', properties: { path: str } },
    };
    const withList = new ApprovalPolicy(
      (x) => (x === 'list_folder' ? (lf as never) : lookup(x)),
      () => 'risky',
      async (x) => x,
      async () => ({ work: null, temp: null, home: '/Users/me' }),
      async () => false
    );
    const ans = withList.ask(grant, new AbortController().signal);
    withList.decide('g', 'list_folder', 'allow-folder');
    await ans;
    expect(
      await withList.check(call('open_photo', { file_path: '/Users/me/Brand/a.jpg' }))
    ).toEqual({ destructive: false, everyTime: false });
    expect(
      await withList.check(
        call('open_photo', { file_path: '/Users/me/Brand/a.jpg', bit_depth: 16 })
      )
    ).toEqual({ destructive: false, everyTime: false });
    expect(
      await withList.check(call('place_image', { file_path: '/Users/me/Brand/a.png', at: [10, 0] }))
    ).toEqual({ destructive: false, everyTime: false });
    expect(
      await withList.check(call('open_photo', { file_path: '/Users/me/Other/a.jpg' }))
    ).toMatchObject({ outside: true });
    // develop reads a file too, but is not a folder call: it asks.
    expect(
      await withList.check(call('develop', { file_path: '/Users/me/Brand/a.nef' }))
    ).not.toBeNull();
    expect(p).toBeDefined();
  });

  it('lists only the arguments a folder call may carry: an unnamed one, and editor_options, make it ask', () => {
    expect(Object.keys(FOLDER_CALLS)).toEqual(
      expect.arrayContaining(['open_photo', 'place_image'])
    );
    expect(
      folderReadPaths('open_photo', {
        file_path: '/a/b.jpg',
        editor_options: { suppress_dialogs: true },
      })
    ).toBeNull();
    expect(folderReadPaths('open_photo', { file_path: '/a/b.jpg', extra: 1 })).toBeNull();
    expect(folderReadPaths('open_photo', { file_path: '/a/b.jpg' })).toEqual(['/a/b.jpg']);
  });

  it('editor_options cannot smuggle a path past the checks', async () => {
    const args = {
      type: 'color_lookup',
      editor_options: { cl_lut_name: '/Users/me/Secret/x.cube' },
    };
    expect(readPaths('add_adjustment', args)).toEqual(['/Users/me/Secret/x.cube']);
    expect(pathArgLines(args)).toEqual(['cl_lut_name: /Users/me/Secret/x.cube']);
    expect(
      writePaths('layer', { op: 'create', editor_options: { output_path: '/x/y.png' } })
    ).toEqual(['/x/y.png']);
    // Any non-empty editor_options asks every time, a known path name or not.
    expect(
      approvalNeed(lookup('layer'), { op: 'create', editor_options: { whatever: 1 } })
    ).toMatchObject({ everyTime: true });
    expect(approvalNeed(lookup('layer'), { op: 'create', editor_options: {} })).toMatchObject({
      everyTime: false,
    });
    expect(await policy('all').check(call('add_adjustment', args))).toMatchObject({
      outside: true,
    });
  });

  it('transform_image asks every time, as the canvas transform did', () => {
    expect(
      approvalNeed({ name: 'transform_image', annotations: {} }, { op: 'rotate' })
    ).toMatchObject({ everyTime: true });
  });
});

describe('planning on verbs', () => {
  it('the app plans through plan_edit and passes a document, never a GIMP image id', async () => {
    expect(plannerOf((x) => x === 'plan_edit')).toBe('plan_edit');
    expect(Object.keys(MINDSET_TOOL_SPEC_VERBS.inputSchema.properties as object)).toEqual([
      'request',
      'sees',
      'document',
      'design',
      'design_kind',
      'subject',
      'story',
      'op',
    ]);
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const engineCall = async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return {
        content: [{ type: 'text', text: 'the plan' }],
        structuredContent: { suggestions: [{ mindset: 'm1', name: 'M1' }] },
      };
    };
    const withImage = { request: 'make it better', document: 'gimp:3', image: 9 };
    expect((await planWithMindset(withImage, 'plan_edit', engineCall, new LastPlan())).isError).toBe(true);
    expect(calls).toEqual([]);
    const out = await planWithMindset(
      { request: 'make it better', document: 'gimp:3' },
      'plan_edit',
      engineCall,
      new LastPlan()
    );
    expect(out.isError).toBeFalsy();
    expect(calls.map((c) => c.name)).toEqual(['plan_edit', 'plan_edit']);
    expect(calls[1].args).toMatchObject({ op: 'plan', mindset: 'm1', document: 'gimp:3' });
    expect(calls[1].args).not.toHaveProperty('image');
  });
});

describe('plain-words cards for verbs', () => {
  it('describes the verbs the chat uses most', () => {
    expect(describeCall('open_photo', { file_path: 'C:/a/b.jpg' })).toBe('Open C:/a/b.jpg');
    const inside = 'in C:/a and the folders inside it';
    expect(describeCall('list_folder', { path: 'C:/a' })).toBe(`List the files ${inside}`);
    expect(describeCall('list_folder', { path: 'C:/a', find: 'boat' })).toBe(`Look for "boat" ${inside}`);
    expect(describeCall('list_folder', { path: 'C:/a', find: 'boat', sheet: true })).toBe(`Look for "boat" ${inside}, with small pictures`);
    expect(describeCall('list_folder', { find: 'boat' })).toBe('Look for "boat" in the shared folders');
    expect(describeCall('list_folder', { path: 'C:/a', sheet: true })).toBe(`Look at small pictures of the photos ${inside}`);
    expect(describeCall('export_photo', { file_path: 'C:/o/x.png' })).toBe(
      'Export the open photo to C:/o/x.png'
    );
    expect(describeCall('history', { op: 'undo', steps: 2 })).toBe('Undo the last 2 steps');
    expect(describeCall('close_photo', { save: false })).toMatch(/without saving/);
    for (const args of [{ save: true }, { save: 'true' }, { editor_options: { save: true } }])
      expect(describeCall('close_photo', args), JSON.stringify(args)).toMatch(/save it first/);
    expect(describeCall('select', { mode: 'subject' })).toMatch(/main subject/);
    expect(describeCall('transform_image', { op: 'rotate', degrees: 90 })).toMatch(/clockwise/);
    expect(describeCall('status', {})).toMatch(/editors/);
    expect(describeCall('plan_with_mindset', { op: 'review' })).toMatch(/^Review the edit/);
    expect(describeCall('plan_with_mindset', { subject: [1, 2, 3, 4] })).toMatch(/^Mark the subject/);
    expect(describeCall('plan_with_mindset', { request: 'x' })).toMatch(/^Plan an edit/);
    const design = 'Plan a design with a mindset';
    expect(describeCall('plan_with_mindset', { request: 'x', design: true }, { doc: 'boat.jpg' })).toBe(design);
    expect(describeCall('plan_with_mindset', { design: true, document: 'ps:5' })).toMatch(/^Plan an edit/);
    // The planner takes only true for it, so the label does too.
    expect(describeCall('plan_with_mindset', { request: 'x', design: 'no' }, { doc: 'boat.jpg' })).toMatch(/^Plan an edit for boat.jpg/);
    expect(describeCall('plan_edit', { op: 'plan', job: 'design' }, { doc: 'boat.jpg' })).toBe(design);
    expect(describeCall('general_plan', { design: true }, { doc: 'boat.jpg' })).toBe('Plan a design');
    expect(describeCall('general_plan', {}, { doc: 'boat.jpg' })).toBe('Plan an edit for boat.jpg');
    expect(describeCall('plan_edit', { job: 'design', mindset: 'art_director' })).toBe('Plan a design with the art director mindset');
    expect(describeCall('plan_edit', { mindset: 'brand_keeper' }, { doc: 'boat.jpg' })).toBe('Plan a design with the brand keeper mindset');
    expect(describeCall('plan_edit', { mindset: 'headliner', job: 'event' }, { doc: 'boat.jpg' })).toMatch(/^Plan an edit for boat.jpg/);
    expect(describeCall('plan_edit', { mindset: 'retoucher' }, { doc: 'boat.jpg' })).toMatch(/^Plan an edit for boat.jpg/);
    expect(describeCall('plan_edit', { job: 'design', mindset: 'art_director', document: 'ps:5' })).toMatch(/^Plan an edit/);
  });

  it('names what a mindset call does, and never calls a change a look', () => {
    expect(describeCall('my_mindset', { op: 'delete', name: 'street' })).toBe('Delete your mindset street');
    expect(describeCall('my_mindset', { op: 'save', name: 'street' })).toMatch(/^Save your mindset street .*replaces/);
    expect(describeCall('my_mindset', { op: 'save', name: 'street', default: true })).toMatch(/use it when you name none/);
    expect(describeCall('my_mindset', { op: 'save', name: 'street', default: false })).not.toMatch(/name none/);
    const ops = (MY_MINDSET_INPUT.properties?.op as { enum: string[] }).enum;
    expect(ops).toContain('delete');
    const lines = ops.map((op) => describeCall('my_mindset', { op, name: 'street' }));
    expect(new Set(lines).size).toBe(ops.length);
    expect(lines).not.toContain(null);
    expect(describeCall('my_mindset', { op: 'something_new', name: 'street' })).toBeNull();
    expect(describeCall('my_mindset', {})).toBeNull();
  });
});

describe("the screens' tool names", () => {
  const has =
    (...n: string[]) =>
    (x: string) =>
      n.includes(x);
  it('call the verb when the engine has it, otherwise the old name', () => {
    expect(openTool(has('open_photo'), 'GIMP')).toBe('open_photo');
    expect(openTool(has('ps_open_document'), 'Photoshop')).toBe('ps_open_document');
    expect(openTool(has('gimp_open_document'), 'GIMP')).toBe('gimp_open_document');
    expect(mindsetTool(has('my_mindset', 'make_sound'))).toBe('my_mindset');
    expect(mindsetTool(has('my_mindset', 'plan_edit'))).toBeNull();
    expect(mindsetTool(has('gimp_my_mindset'))).toBe('gimp_my_mindset');
    expect(mindsetTool(has())).toBeNull();
    expect(hasMindsets(has('my_mindset', 'make_sound'))).toBe(true);
    expect(hasMindsets(has('my_mindset'))).toBe(false);
    expect(pingTool(has('status'), 'GIMP')).toBe('status');
    expect(pingTool(has('ps_ping'), 'Photoshop')).toBe('ps_ping');
    expect(pingTool(has('gimp_ping'), 'GIMP')).toBe('gimp_ping');
  });

  it('read the status verb as the editor ping', () => {
    const data = {
      editors: [
        { editor: 'photoshop', loaded: true },
        { editor: 'gimp', loaded: true },
        { editor: 'photocraft', loaded: false },
      ],
      documents: [{}, {}],
      unreachable: ['GIMP: did not answer in time (it may still be starting)'],
      default_editor: null,
    };
    const ok = (d: object) => ({ isError: false, text: 't', data: d as Record<string, unknown> });
    expect(pingFromStatus(ok(data), 'Photoshop').data).toMatchObject({
      connected: true,
      open_documents: 2,
      editors_loaded: 'photoshop, gimp',
    });
    expect(pingFromStatus(ok(data), 'GIMP').data).toMatchObject({ connected: false });
    expect(
      pingFromStatus(
        ok({ ...data, editors: [{ editor: 'photoshop', loaded: true }], unreachable: [] }),
        'GIMP'
      ).data
    ).toMatchObject({ connected: false });
    expect(pingFromStatus({ isError: true, text: 'no', data: null }, 'GIMP')).toEqual({
      isError: true,
      text: 'no',
      data: null,
    });
  });
});

describe('the editor a call goes to', () => {
  const none = {
    saved: 'auto' as const,
    loaded: [] as string[],
    absent: [] as string[],
    photoshopFound: false,
    gimpFound: false,
    photocraftFound: false,
  };
  it('is the first one installed, in the order the engine uses', () => {
    expect(drivenEditor({ ...none, photoshopFound: true, gimpFound: true })).toBe('Photoshop');
    expect(drivenEditor({ ...none, gimpFound: true, photocraftFound: true })).toBe('GIMP');
    expect(drivenEditor({ ...none, photocraftFound: true })).toBe('PhotoCraft');
  });
  it('is Photoshop while nothing is known, and when there is none', () => {
    expect(drivenEditor({ ...none, photoshopFound: null, photocraftFound: true })).toBe('Photoshop');
    expect(drivenEditor(none)).toBe('Photoshop');
  });
  it('is the saved one when the engine has it, and else the one the engine takes instead', () => {
    const craft = { ...none, saved: 'photocraft' as const, photoshopFound: true };
    expect(drivenEditor({ ...craft, photocraftFound: null })).toBe('PhotoCraft');
    expect(drivenEditor({ ...craft, photocraftFound: true, loaded: ['photoshop', 'photocraft'] })).toBe('PhotoCraft');
    expect(drivenEditor(craft)).toBe('Photoshop');
    expect(drivenEditor({ ...craft, loaded: ['photoshop'] })).toBe('Photoshop');
    expect(drivenEditor({ ...none, saved: 'gimp', photocraftFound: true, loaded: ['photoshop', 'photocraft'], absent: ['photoshop'] })).toBe('PhotoCraft');
    // Photoshop is loaded without a check, so a saved Photoshop is where the engine goes.
    expect(drivenEditor({ ...none, saved: 'photoshop', photocraftFound: true, loaded: ['photoshop', 'photocraft'], absent: ['photoshop'] })).toBe('Photoshop');
  });
  it('follows the engine about what is there: not one it has only after a restart', () => {
    const later = { ...none, gimpFound: true, photocraftFound: true };
    // Windows and macOS, then Linux, where GIMP is loaded without being there.
    expect(drivenEditor({ ...later, loaded: ['photoshop', 'photocraft'], absent: ['photoshop'] })).toBe('PhotoCraft');
    expect(drivenEditor({ ...later, loaded: ['gimp', 'photocraft'], absent: ['gimp'] })).toBe('PhotoCraft');
    expect(drivenEditor({ ...later, loaded: ['gimp', 'photocraft'] })).toBe('GIMP');
  });
  it('is the first loaded one when none is there, as in the engine', () => {
    expect(drivenEditor({ ...none, loaded: ['gimp'], absent: ['gimp'] })).toBe('GIMP');
    expect(drivenEditor({ ...none, loaded: ['photoshop'], absent: ['photoshop'] })).toBe('Photoshop');
  });

  it('is not connected when the engine loaded it but says it is not on this computer', () => {
    const data = {
      editors: [
        { editor: 'photoshop', loaded: true, not_running: 'absent' },
        { editor: 'photocraft', loaded: true },
      ],
      documents: [],
      unreachable: [],
    };
    const status = { isError: false, text: 't', data: data as Record<string, unknown> };
    expect(pingFromStatus(status, 'Photoshop').data).toMatchObject({ connected: false });
    expect(pingFromStatus(status, 'PhotoCraft').data).toMatchObject({ connected: true });
  });

  it('names an installed editor that the engine does not have', () => {
    const i = {
      loaded: ['photoshop', 'photocraft'],
      absent: ['photoshop'],
      photoshopFound: null,
      gimpFound: false as boolean | null,
      photocraftFound: true as boolean | null,
      pinned: 'auto' as const,
    };
    expect(editorAwaitingRestart(i)).toBeNull();
    expect(editorAwaitingRestart({ ...i, gimpFound: true })).toBe('GIMP');
    expect(editorAwaitingRestart({ ...i, loaded: ['photoshop'] })).toBe('PhotoCraft');
    // Linux: GIMP is loaded either way, and the engine says when it is not there.
    const linux = { ...i, loaded: ['gimp', 'photocraft'], absent: ['gimp'] };
    expect(editorAwaitingRestart(linux)).toBeNull();
    expect(editorAwaitingRestart({ ...linux, gimpFound: true })).toBe('GIMP');
    expect(editorAwaitingRestart({ ...linux, gimpFound: true, absent: [] })).toBeNull();
    // Left out on purpose, not known yet, or from an older engine that does not report PhotoCraft.
    expect(editorAwaitingRestart({ ...i, gimpFound: true, pinned: 'photoshop' })).toBeNull();
    expect(editorAwaitingRestart({ ...i, gimpFound: true, pinned: 'photocraft' })).toBeNull();
    expect(editorAwaitingRestart({ ...i, gimpFound: true, loaded: [] })).toBeNull();
    expect(editorAwaitingRestart({ ...i, loaded: ['photoshop'], photocraftFound: null })).toBeNull();
  });
});

describe('Settings: the default editor', () => {
  const base = {
    photoshopFound: true,
    gimpFound: false,
    photocraftFound: false,
    loadedEditors: [] as string[],
    hasPhotocraftTool: false,
    saved: 'auto' as const,
  };
  it('lists Automatic and only the editors that are present', () => {
    expect(defaultEditorOptions(base).map((o) => o.value)).toEqual(['auto', 'photoshop']);
    expect(
      defaultEditorOptions({ ...base, gimpFound: true, loadedEditors: ['photocraft'] }).map(
        (o) => o.value
      )
    ).toEqual(['auto', 'photoshop', 'gimp', 'photocraft']);
    expect(defaultEditorOptions({ ...base, photoshopFound: null }).map((o) => o.value)).toEqual([
      'auto',
    ]);
  });

  it('lists PhotoCraft when it is installed', () => {
    expect(defaultEditorOptions({ ...base, photocraftFound: true }).map((o) => o.value)).toEqual([
      'auto',
      'photoshop',
      'photocraft',
    ]);
  });

  it('keeps a saved editor that is missing now, marked', () => {
    expect(defaultEditorOptions({ ...base, saved: 'gimp' })).toContainEqual({
      value: 'gimp',
      label: 'GIMP (not found)',
    });
  });
});

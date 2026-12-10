// The chat on the engine's verb surface (Engine 2): tool choice by family, what is never offered or run, the plan-mode and
// approval rules for verb names (path-taking verbs ask exactly as the old tools did), and the screens' tool-name helpers.
import { describe, expect, it } from 'vitest';
import { ApprovalPolicy } from '../src/lib/chat/approvals';
import { describeCall } from '../src/lib/chat/describe';
import { MINDSET_TOOL_SPEC_VERBS, planWithMindset, plannerOf } from '../src/lib/chat/preplan';
import {
  FOLDER_CALLS,
  approvalNeed,
  folderReadPaths,
  isChatDenied,
  isLookOnly,
  pathArgLines,
  planRefuses,
  readPaths,
  selectTools,
  writePaths,
} from '../src/lib/chat/tools';
import { VERB_FOCUS, isVerbSurface, selectVerbTools } from '../src/lib/chat/verbs';
import { defaultEditorOptions } from '../src/lib/default-editor';
import { parsePreview } from '../src/lib/engine-preview.svelte';
import {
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
  verb('place_image', 'editing', ['file_path', 'x', 'document']),
  verb('develop', 'editing', ['file_path', 'preset'], { destructiveHint: true }),
  verb('replace_sky', 'editing', ['sky_file']),
  verb('retouch', 'editing', ['op', 'offset_px'], { destructiveHint: true }),
  verb('modify_selection', 'editing', ['op'], { destructiveHint: true }),
  verb('text', 'design', ['text']),
  verb('plan_edit', 'mindsets', ['op', 'document']),
  verb('my_mindset', 'mindsets', ['op']),
  verb('apply_look', 'mindsets', ['look']),
  // Tools served under their own names carry a family on the verb surface, as the server stamps it.
  verb('make_graphic', 'design', ['html']),
  verb('list_folder', 'photos', ['path']),
  legacy('ps_fill_layer'),
  legacy('ps_execute_script', ['script']),
  verb('pc_run_steps', 'automation', ['steps']),
  verb('pc_list_commands', 'automation'),
  legacy('ps_report_problem'),
];
const names = (t: ToolInfo[]) => t.map((x) => x.name);

describe('the verb surface', () => {
  it('is recognized by the family the engine puts on each verb', () => {
    expect(isVerbSurface(VERBS)).toBe(true);
    expect(isVerbSurface([legacy('ps_ping'), legacy('gimp_ping')])).toBe(false);
  });

  it('offers a short set chosen from named families and verbs, never a per-editor name', () => {
    const focused = names(selectTools(VERBS, 'focused'));
    for (const n of [
      'status',
      'open_photo',
      'inspect',
      'preview',
      'select',
      'add_adjustment',
      'layer',
      'layer_mask',
      'export_photo',
      'history',
    ]) {
      expect(focused, n).toContain(n);
    }
    for (const n of VERB_FOCUS.verbs) expect(focused, n).toContain(n);
    expect(focused).toEqual(
      expect.arrayContaining(['plan_edit', 'my_mindset', 'make_graphic', 'list_folder'])
    );
    // What a short list leaves out: other families, the rest of the surface, leftover per-editor tools.
    for (const n of [
      'new_canvas',
      'place_image',
      'text',
      'develop',
      'replace_sky',
      'ps_fill_layer',
    ])
      expect(focused, n).not.toContain(n);
    expect(focused.some((n) => /^(ps|gimp|pc)_/.test(n))).toBe(false);
  });

  it('adds what plans call for when the model is Editmamei AI', () => {
    const focused = names(selectTools(VERBS, 'focused', { editmameiAi: true }));
    for (const n of VERB_FOCUS.editmameiAiExtra) expect(focused, n).toContain(n);
  });

  it('"all" lists the focused verbs first, then the rest of the verbs, and no leftover per-editor tool', () => {
    const all = names(selectTools(VERBS, 'all'));
    const focused = names(selectTools(VERBS, 'focused'));
    expect(all.slice(0, focused.length)).toEqual(focused);
    expect(all).toEqual(expect.arrayContaining(['new_canvas', 'place_image', 'text', 'develop']));
    expect(all).not.toContain('ps_fill_layer');
  });

  it('keeps the per-editor path for an engine without verbs', () => {
    const old = [
      legacy('ps_ping'),
      legacy('ps_open_document', ['file_path']),
      legacy('gimp_ping'),
      legacy('gimp_open_document', ['file_path']),
      legacy('ps_fill_layer'),
    ];
    expect(names(selectTools(old, 'focused', { photoshopFound: true }))).toEqual([
      'ps_ping',
      'ps_open_document',
    ]);
    expect(names(selectTools(old, 'focused', { photoshopFound: false }))).toEqual([
      'gimp_ping',
      'gimp_open_document',
    ]);
    expect(selectVerbTools(old, 'focused')).toEqual([]);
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
    // Recipe verbs are in the engine's automation group, whatever their family.
    for (const n of [
      'apply_look',
      'my_looks',
      'make',
      'crop_for_platform',
      'product_shot',
      'check_listing',
    ]) {
      expect(isChatDenied(n), n).toBe(true);
    }
  });

  it("keeps them out of both lists, and out of the approval policy's reach in every mode", () => {
    for (const mode of ['focused', 'all'] as const) {
      const offered = names(selectTools(VERBS, mode, { editmameiAi: true }));
      for (const n of [
        'run_steps',
        'actions',
        'batch',
        'ps_execute_script',
        'pc_run_steps',
        'pc_list_commands',
        'ps_report_problem',
        'apply_look',
      ]) {
        expect(offered, `${mode}: ${n}`).not.toContain(n);
      }
    }
    const p = new ApprovalPolicy(
      () => undefined,
      () => 'all'
    );
    for (const n of ['run_steps', 'actions', 'batch', 'pc_run_steps']) {
      expect(p.needs({ id: n, name: n, args: {} }), n).toEqual({
        destructive: true,
        everyTime: true,
      });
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
      await withList.check(call('place_image', { file_path: '/Users/me/Brand/a.png', x: 10 }))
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
    ]);
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const out = await planWithMindset(
      { request: 'make it better', document: 'gimp:3', image: 9 },
      'plan_edit',
      async (name, args) => {
        calls.push({ name, args });
        return {
          content: [{ type: 'text', text: 'the plan' }],
          structuredContent: { suggestions: [{ mindset: 'm1', name: 'M1' }] },
        };
      }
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
    expect(describeCall('export_photo', { file_path: 'C:/o/x.png' })).toBe(
      'Export the open photo to C:/o/x.png'
    );
    expect(describeCall('history', { op: 'undo', steps: 2 })).toBe('Undo the last 2 steps');
    expect(describeCall('close_photo', { save: false })).toMatch(/without saving/);
    expect(describeCall('select', { mode: 'subject' })).toMatch(/main subject/);
    expect(describeCall('transform_image', { op: 'rotate', degrees: 90 })).toMatch(/clockwise/);
    expect(describeCall('status', {})).toMatch(/editors/);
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
    expect(mindsetTool(has('my_mindset', 'ps_my_mindset'))).toBe('my_mindset');
    expect(mindsetTool(has('gimp_my_mindset'))).toBe('gimp_my_mindset');
    expect(mindsetTool(has())).toBeNull();
    expect(hasMindsets(has('my_mindset'))).toBe(true);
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

describe('Settings: the default editor and the preview switch', () => {
  const base = {
    photoshopFound: true,
    gimpFound: false,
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

  it('keeps a saved editor that is missing now, marked', () => {
    expect(defaultEditorOptions({ ...base, saved: 'gimp' })).toContainEqual({
      value: 'gimp',
      label: 'GIMP (not found)',
    });
  });

  it('reads the preview switch as on only for an explicit true', () => {
    expect(parsePreview(null)).toBe(false);
    expect(parsePreview('junk')).toBe(false);
    expect(parsePreview('{"on":"yes"}')).toBe(false);
    expect(parsePreview('{"on":true}')).toBe(true);
  });
});

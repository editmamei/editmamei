import { describe, expect, it } from 'vitest';
import { ApprovalPolicy } from '../src/lib/chat/approvals';
import { gatePanelCall, type ToolCard } from '../src/lib/chat/panel-call';
import { approvalNeed, pathArgLines, pathArgNames } from '../src/lib/chat/tools';

const schema = (...names: string[]) => ({ type: 'object', properties: Object.fromEntries(names.map((n) => [n, { type: 'string' }])) });
const tool = (annotations: Record<string, boolean>, ...paths: string[]) => ({ annotations, inputSchema: schema(...paths, 'other') });

describe('approvalNeed', () => {
  it('lets a plain read-only tool run without asking', () => {
    expect(approvalNeed(tool({ readOnlyHint: true }))).toBeNull();
  });

  it('asks for a write, but allows it for the chat', () => {
    expect(approvalNeed(tool({ readOnlyHint: false }))).toEqual({ destructive: false, everyTime: false });
  });

  it('asks every time for a destructive tool', () => {
    expect(approvalNeed(tool({ destructiveHint: true }))).toEqual({ destructive: true, everyTime: true });
  });

  it('asks every time for an open-world tool, even a read-only one', () => {
    expect(approvalNeed(tool({ readOnlyHint: true, openWorldHint: true }))).toEqual({ destructive: false, everyTime: true });
    expect(approvalNeed(tool({ openWorldHint: true }))).toEqual({ destructive: false, everyTime: true });
  });

  it.each(['file_path', 'path', 'output_path', 'source', 'sources', 'out'])('asks every time for a tool with a %s argument', (name) => {
    expect(approvalNeed(tool({ readOnlyHint: true }, name))).toEqual({ destructive: false, everyTime: true });
    expect(approvalNeed(tool({}, name))).toEqual({ destructive: false, everyTime: true });
  });

  it('goes by the step for the font tool: drawing asks nothing, saving asks, deleting asks every time', () => {
    const font = { ...tool({ readOnlyHint: false, destructiveHint: true, openWorldHint: false }), name: 'make_font' };
    for (const op of ['guide', 'list', 'draw', 'change']) expect(approvalNeed(font, { op }), op).toBeNull();
    expect(approvalNeed(font, { op: 'save', font: 'f1:B', name: 'Paper Moon' })).toEqual({ destructive: false, everyTime: false });
    const every = { destructive: true, everyTime: true };
    for (const args of [undefined, {}, { op: 'delete' }, { op: 'Draw' }, { op: ['draw'] }, { op: 'constructor' }, { params: { op: 'delete' } }])
      expect(approvalNeed(font, args as never), JSON.stringify(args)).toEqual(every);
    // Nothing that names a file or reaches an editor's own tool goes by the step.
    expect(approvalNeed(font, { op: 'draw', file_path: 'C:/x.jpg' })).toEqual(every);
    expect(approvalNeed(font, { op: 'draw', editor_options: { op: 'delete' } })).toEqual(every);
    expect(approvalNeed({ ...font, name: 'make_sound' }, { op: 'draw' })).toEqual(every);
  });

  it('treats a tool the engine does not list as a write', () => {
    expect(approvalNeed(undefined)).toEqual({ destructive: false, everyTime: false });
  });
});

describe('path arguments', () => {
  it('finds the path-like fields of a schema', () => {
    expect(pathArgNames({ inputSchema: schema('output_path', 'x', 'out') })).toEqual(['output_path', 'out']);
    expect(pathArgNames({ inputSchema: { type: 'object' } })).toEqual([]);
  });

  it('prints them as plain text lines', () => {
    expect(pathArgLines({ file_path: 'C:/a/b.jpg', sources: ['x', 'y'], other: 1 })).toEqual(['file_path: C:/a/b.jpg', 'sources: x, y']);
    expect(pathArgLines({ other: 1 })).toEqual([]);
  });
});

describe('gatePanelCall', () => {
  const call = { id: 'c1', name: 'ps_open_document', args: { file_path: 'C:/x.jpg' } };
  const signal = new AbortController().signal;

  function gate(need: ReturnType<typeof approvalNeed>, answer: boolean | Error) {
    const shown: ToolCard[] = [];
    let hidden = 0;
    return {
      shown,
      hidden: () => hidden,
      deps: {
        needsApproval: () => need,
        approve: async () => {
          expect(shown).toHaveLength(1); // the card is up while the question is open
          if (answer instanceof Error) throw answer;
          return answer;
        },
        show: (card: ToolCard) => {
          shown.push(card);
          return () => void hidden++;
        }
      }
    };
  }

  it('runs a call that needs no approval without a card', async () => {
    const g = gate(null, false);
    expect(await gatePanelCall(call, g.deps, signal)).toBe(true);
    expect(g.shown).toHaveLength(0);
  });

  it('asks with a card and runs on yes', async () => {
    const g = gate({ destructive: false, everyTime: true }, true);
    expect(await gatePanelCall(call, g.deps, signal)).toBe(true);
    expect(g.shown[0]).toMatchObject({ name: 'ps_open_document', args: call.args, approval: { state: 'asking', everyTime: true } });
    expect(g.hidden()).toBe(1);
  });

  it('refuses on no, and on an error while asking', async () => {
    expect(await gatePanelCall(call, gate({ destructive: true, everyTime: true }, false).deps, signal)).toBe(false);
    const g = gate({ destructive: false, everyTime: false }, new Error('x'));
    expect(await gatePanelCall(call, g.deps, signal)).toBe(false);
    expect(g.hidden()).toBe(1);
  });
});

describe('canvas transform', () => {
  it('asks every time, never "allow for this chat"', () => {
    for (const name of ['ps_transform_canvas', 'gimp_transform_canvas']) {
      expect(approvalNeed({ name, annotations: {}, inputSchema: schema("op", "degrees") })).toEqual({ destructive: false, everyTime: true });
    }
  });
});

describe('a save by file name alone', () => {
  const EDITORS = { ps: 'Photoshop', gimp: 'GIMP', pc: 'PhotoCraft' } as const;
  const policy = (mode: 'all' | 'risky' = 'all') =>
    new ApprovalPolicy(
      (name) => ({ name, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } }),
      () => mode,
      async (p) => p,
      async () => ({ work: '/Users/me/Work', temp: null, home: '/Users/me' }),
      async () => false,
      (call) => EDITORS[String(call.args.document).split(':')[0] as keyof typeof EDITORS] ?? null
    );
  let n = 0;
  const save = (args: Record<string, unknown>) => ({ id: `s${++n}`, name: 'export_photo', args });
  const outside = { writeOutside: true, everyTime: true };

  it('goes to the output folder of PhotoCraft, so it asks nothing there', async () => {
    for (const file_path of ['portrait.jpg', 'The boat (2).png', 'editmamei-1.psd'])
      expect(await policy().check(save({ file_path, document: 'pc:0', quality: 90 })), file_path).toBeNull();
    // Where every file asks, it asks as a save in an allowed place does.
    expect(await policy('risky').check(save({ file_path: 'portrait.jpg', document: 'pc:0' }))).toEqual({ destructive: false, everyTime: true });
  });

  it('still asks in another editor, or when the editor is not known', async () => {
    for (const document of ['ps:1', 'gimp:3', 'zz:1', undefined])
      expect(await policy().check(save({ file_path: 'portrait.jpg', document })), String(document)).toMatchObject(outside);
  });

  it('still asks for any place in PhotoCraft, and for a file it replaces', async () => {
    const places = ['../portrait.jpg', '..\\portrait.jpg', 'sub/portrait.jpg', '.', '..', ' ', '~/a.jpg', '~a.jpg', '.hidden.jpg', 'C:portrait.jpg', 'a.jpg:b', '\\\\host\\a.jpg', '/etc/a.jpg', 'a\n.jpg'];
    for (const file_path of places)
      expect(await policy().check(save({ file_path, document: 'pc:0' })), JSON.stringify(file_path)).toMatchObject(outside);
    const more = [{ editor_options: { output_path: '/Users/me/x.jpg' } }, { output_path: '/Users/me/x.jpg' }, { out: ['x'] }];
    for (const args of more)
      expect(await policy().check(save({ file_path: 'portrait.jpg', document: 'pc:0', ...args })), JSON.stringify(args)).toMatchObject(outside);
    expect(await policy().check(save({ file_path: 'portrait.jpg', document: 'pc:0', overwrite: true }))).toMatchObject({ overwrite: true });
    // Only the export goes there.
    expect(await policy().check({ id: 'v', name: 'make_video', args: { output_path: 'a.mp4', document: 'pc:0' } })).toMatchObject(outside);
  });
});

import { describe, expect, it } from 'vitest';
import { gatePanelCall, type ToolCard } from '../src/lib/chat/panel-call';
import { approvalNeed, pathArgLines, pathArgNames, withoutPanelArgs } from '../src/lib/chat/tools';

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

  it('removes companion and handoff from arguments', () => {
    expect(withoutPanelArgs({ companion: true, handoff: 'x', keep: 1 })).toEqual({ keep: 1 });
    expect(withoutPanelArgs(undefined)).toEqual({});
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

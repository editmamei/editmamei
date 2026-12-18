/**
 * Photoshop refuses a move, resize or opacity change on a hidden layer as "not currently
 * available". transform_layer and layer set show the hidden active layer then, run the edit once
 * more, and hide it again when the call ends.
 */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { hideLayerScript } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';

const REFUSED = 'The command "Transform" is not currently available';

type Args = Record<string, unknown>;

/**
 * A fake Photoshop with a hidden active layer: `tool` calls are refused until the show script has
 * run, and the show script answers with the layer's ids.
 */
function hiddenLayerEditor(opts: { layerShown?: boolean } = {}) {
  const calls: { tool: string; args: Args }[] = [];
  const scripts: string[] = [];
  const deferred: Array<() => Promise<void>> = [];
  let shown = opts.layerShown ?? false;
  const ctx: BindContext = {
    doc: { editor: 'photoshop', id: '7' },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      if (tool === 'ps_set_layer' && args.property === 'visibility') {
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      }
      if (!shown) {
        return { isError: true, content: [{ type: 'text', text: REFUSED }] };
      }
      return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
    },
    has: () => true,
    executeScript: async (body) => {
      scripts.push(body);
      if (body.includes('__l.visible=true')) {
        if (shown) return {};
        shown = true;
        return { layer: 41, name: 'Sky', doc: 7 };
      }
      return { kept: false };
    },
    defer: (step) => void deferred.push(step),
  };
  const showScripts = () => scripts.filter((s) => s.includes('__l.visible=true'));
  return { ctx, calls, scripts, deferred, showScripts };
}

const bind = (verb: string, op: string) => {
  const b = photoshopAdapter.bindings[verb]?.[op];
  if (!b) throw new Error(`no binding photoshop ${verb} ${op}`);
  return b;
};

describe('transform_layer on a hidden active layer', () => {
  it('shows the layer, runs the move again, and hides the layer after the call', async () => {
    const ed = hiddenLayerEditor();
    await bind('transform_layer', 'move').run({ op: 'move', by: [5, -3] }, ed.ctx);
    const moves = ed.calls.filter((c) => c.tool === 'ps_transform_layer');
    expect(moves).toHaveLength(2);
    expect(moves[1]!.args).toEqual({ op: 'move', delta_x: 5, delta_y: -3 });
    expect(ed.showScripts()).toHaveLength(1);
    expect(ed.deferred).toHaveLength(1);
    await ed.deferred[0]!();
    expect(ed.scripts[ed.scripts.length - 1]).toBe(hideLayerScript(41, 7, 'Sky'));
  });

  it('covers a resize and a rotate the same way', async () => {
    for (const [op, args] of [
      ['scale', { op: 'scale', percent: 50 }],
      ['rotate', { op: 'rotate', angle_degrees: 15 }],
    ] as const) {
      const ed = hiddenLayerEditor();
      await bind('transform_layer', op).run(args, ed.ctx);
      expect(ed.calls.filter((c) => c.tool === 'ps_transform_layer')).toHaveLength(2);
      expect(ed.deferred).toHaveLength(1);
    }
  });

  it('reports the refusal as it was when the active layer is already shown', async () => {
    const ed = hiddenLayerEditor();
    // A layer that is shown has nothing to show: the refusal has another cause.
    ed.ctx.executeScript = async (body) => {
      ed.scripts.push(body);
      return {};
    };
    await expect(
      bind('transform_layer', 'move').run({ op: 'move', by: [1, 1] }, ed.ctx)
    ).rejects.toThrow('not currently available');
    expect(ed.calls.filter((c) => c.tool === 'ps_transform_layer')).toHaveLength(1);
    expect(ed.deferred).toHaveLength(0);
  });
});

describe('layer set on a hidden active layer', () => {
  const set = (ed: ReturnType<typeof hiddenLayerEditor>, a: Args) =>
    bind('layer', 'set').run({ op: 'set', ...a }, ed.ctx);
  const setCalls = (ed: ReturnType<typeof hiddenLayerEditor>) =>
    ed.calls.filter((c) => c.tool === 'ps_set_layer').map((c) => c.args);

  it('shows the layer and sets the opacity again when the call names no layer', async () => {
    const ed = hiddenLayerEditor();
    await set(ed, { opacity: 40 });
    expect(setCalls(ed)).toEqual([
      { property: 'opacity', opacity: 40 },
      { property: 'opacity', opacity: 40 },
    ]);
    expect(ed.deferred).toHaveLength(1);
  });

  it('shows a layer first when the call shows it, so the re-hide cannot undo it', async () => {
    const ed = hiddenLayerEditor({ layerShown: true });
    await set(ed, { opacity: 40, visible: true });
    expect(setCalls(ed)).toEqual([
      { property: 'visibility', visible: true },
      { property: 'opacity', opacity: 40 },
    ]);
    expect(ed.deferred).toHaveLength(0);
  });

  it('never retries a visibility change', async () => {
    const ed = hiddenLayerEditor();
    ed.ctx.invoke = async (tool, args) => {
      ed.calls.push({ tool, args });
      return { isError: true, content: [{ type: 'text', text: REFUSED }] };
    };
    await expect(set(ed, { visible: false })).rejects.toThrow('not currently available');
    expect(setCalls(ed)).toHaveLength(1);
    expect(ed.showScripts()).toHaveLength(0);
  });
});

/**
 * A fake Photoshop with two layers, "Sky" (hidden) and "Bg", and an active layer. As in the real
 * tool, ps_set_layer with a layer_name selects that layer for the set and puts the active layer
 * back after it, refused or not.
 */
function twoLayerEditor(opts: { bgShown: boolean; kept?: boolean }) {
  const visible: Record<string, boolean> = { Sky: false, Bg: opts.bgShown };
  const ids: Record<string, number> = { Sky: 41, Bg: 42 };
  let active = 'Bg';
  const calls: { tool: string; args: Args }[] = [];
  const scripts: string[] = [];
  const deferred: Array<() => Promise<void>> = [];
  const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
  const ctx: BindContext = {
    doc: { editor: 'photoshop', id: '7' },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      if (tool === 'ps_select_layer') {
        active = String(args.name);
        return { ...text('ok'), structuredContent: { selected: true, visible: visible[active] } };
      }
      const named = typeof args.layer_name === 'string' ? args.layer_name : undefined;
      const target = named ?? active;
      if (tool === 'ps_set_layer' && args.property === 'visibility') {
        visible[target] = Boolean(args.visible);
        return text('ok');
      }
      return visible[target] ? text('ok') : { isError: true, ...text(REFUSED) };
    },
    has: () => true,
    executeScript: async (body) => {
      scripts.push(body);
      if (body.includes('__l.visible=true')) {
        if (visible[active] && body.includes('if(__l.visible||')) return {};
        visible[active] = true;
        return { layer: ids[active], name: active, doc: 7 };
      }
      if (body.includes('doc.selection.store(ch)')) return { kept: Boolean(opts.kept) };
      return {};
    },
    defer: (step) => void deferred.push(step),
  };
  return { ctx, calls, scripts, deferred, visible, active: () => active };
}

describe('retry on a named layer', () => {
  const setCalls = (ed: ReturnType<typeof twoLayerEditor>) =>
    ed.calls.filter((c) => c.tool === 'ps_set_layer').map((c) => c.args);

  it('shows the named layer, not the active one, and hides the named layer after', async () => {
    const ed = twoLayerEditor({ bgShown: true });
    await bind('layer', 'set').run({ op: 'set', layer: 'Sky', opacity: 40 }, ed.ctx);
    expect(ed.visible).toEqual({ Sky: true, Bg: true });
    expect(setCalls(ed)).toHaveLength(2);
    expect(ed.deferred).toHaveLength(1);
    await ed.deferred[0]!();
    expect(ed.scripts[ed.scripts.length - 1]).toBe(hideLayerScript(41, 7, 'Sky'));
  });

  it('leaves a hidden layer it was not asked about hidden', async () => {
    const ed = twoLayerEditor({ bgShown: false });
    await bind('layer', 'set').run({ op: 'set', layer: 'Sky', opacity: 40 }, ed.ctx);
    expect(ed.visible).toEqual({ Sky: true, Bg: false });
    expect(ed.deferred).toHaveLength(1);
    await ed.deferred[0]!();
    expect(ed.scripts[ed.scripts.length - 1]).toBe(hideLayerScript(41, 7, 'Sky'));
  });
});

describe('retry across a call that changes several things', () => {
  const setCalls = (ed: ReturnType<typeof hiddenLayerEditor>) =>
    ed.calls.filter((c) => c.tool === 'ps_set_layer').map((c) => c.args);

  it('shows the layer once for an opacity and a blend change, and hides it once', async () => {
    const ed = hiddenLayerEditor();
    await bind('layer', 'set').run({ op: 'set', opacity: 40, blend_mode: 'multiply' }, ed.ctx);
    expect(setCalls(ed)).toHaveLength(3);
    expect(ed.deferred).toHaveLength(1);
  });

  it('applies a visible: false change after the others, so the retry cannot undo it', async () => {
    const ed = hiddenLayerEditor();
    await bind('layer', 'set').run({ op: 'set', visible: false, opacity: 40 }, ed.ctx);
    expect(setCalls(ed).map((s) => s.property)).toEqual(['opacity', 'opacity', 'visibility']);
    expect(ed.deferred).toHaveLength(1);
  });

  it('puts a selection set aside back exactly once across a retried transform', async () => {
    const ed = hiddenLayerEditor();
    const run = ed.ctx.executeScript!;
    ed.ctx.executeScript = async (body) => {
      const r = await run(body);
      return body.includes('doc.selection.store(ch)') ? { kept: true } : r;
    };
    await bind('transform_layer', 'move').run({ op: 'move', by: [5, 5] }, ed.ctx);
    const asides = ed.scripts.filter((s) => s.includes('doc.selection.store(ch)'));
    const restores = ed.scripts.filter((s) => s.includes('doc.selection.load(ch)'));
    expect(asides).toHaveLength(1);
    expect(restores).toHaveLength(1);
    // The restore ran inside the call; the layer is hidden again only afterwards.
    expect(ed.deferred).toHaveLength(1);
    expect(ed.scripts.some((s) => s.includes("charIDToTypeID('Hd  ')"))).toBe(false);
  });
});

/** Text boxes: wrapping text in a fixed box, fitting it in GIMP, re-editing the box in place. */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopText, textScript } from '@editmamei/verbs/families/text/photoshop.ts';
import { gimpText } from '@editmamei/verbs/families/text/gimp.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { oldValueHome } from '@editmamei/verbs/old-values.ts';
import type { AdapterBindings, BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const ops = (b: AdapterBindings, verb: string) => b[verb] as Record<string, Binding>;
const conv = (tool: string, a: Args) =>
  convertCall(tool, a) as unknown as { exact: boolean; verb?: string; args: Args };

function harness(editor: EditorId, script: unknown = { layer: 'T' }) {
  const calls: { tool: string; args: Args }[] = [];
  const scripts: string[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return {
        content: [],
        structuredContent: tool === 'gimp_inspect' ? { resolution: { y: 72 } } : { name: 'T' },
      };
    },
    has: () => true,
    executeScript: async (body) => {
      scripts.push(body);
      return script;
    },
  };
  return { calls, scripts, ctx };
}

describe('text box in Photoshop', () => {
  it('create makes paragraph text of that size at the point, and reports the box', async () => {
    const h = harness('photoshop');
    await ops(photoshopText, 'text').create.run(
      { op: 'create', text: 'Hello world', at: [100, 50], box: { width: 400, height: 120 } },
      h.ctx
    );
    const s = h.scripts[0];
    expect(s).toContain('T.kind=TextType.PARAGRAPHTEXT;');
    expect(s).toContain("T.width=new UnitValue(400,'px')");
    expect(s).toContain("T.height=new UnitValue(120,'px')");
    expect(s).toContain('T.position=[x,y];');
    // The box is placed by its corner: no move by the text's own bounds.
    expect(s).not.toContain('L.translate');
    expect(s).toContain('out.box=');
  });

  it('set changes the box on the layer itself, and a width alone keeps the height', async () => {
    const h = harness('photoshop');
    await ops(photoshopText, 'text').set.run({ op: 'set', layer: 'T', box: { width: 300 } }, h.ctx);
    const s = h.scripts.at(-1)!;
    expect(s).toContain("T.width=new UnitValue(300,'px')");
    expect(s).not.toContain('T.height=new UnitValue');
    expect(textScript({ text: 'x' }, false)).toContain('L.translate');
  });

  it('refuses fit and min_size_px, and a create box without height', async () => {
    const h = harness('photoshop');
    const t = ops(photoshopText, 'text');
    await expect(
      t.create.run(
        { op: 'create', text: 'x', at: [0, 0], box: { width: 5, height: 5 }, fit: true },
        h.ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_field',
      message: expect.stringContaining('isn’t available through Editmamei yet'),
    });
    await expect(
      t.set.run({ op: 'set', box: { width: 5, height: 5 }, min_size_px: 6 }, h.ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
    await expect(
      t.create.run({ op: 'create', text: 'x', at: [0, 0], box: { width: 5 } }, h.ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field', extra: { fields: ['box'] } });
    expect(h.scripts).toEqual([]);
  });
});

describe('text box in GIMP', () => {
  const t = ops(gimpText, 'text');

  it('create passes the box, fit and the smallest size', async () => {
    const h = harness('gimp');
    await t.create.run(
      {
        op: 'create',
        text: 'Hello',
        at: [10, 20],
        size_px: 96,
        box: { width: 400, height: 120 },
        fit: true,
        min_size_px: 12,
      },
      h.ctx
    );
    expect(h.calls.find((c) => c.tool === 'gimp_text')!.args).toMatchObject({
      op: 'create',
      box: { width: 400, height: 120 },
      fit: true,
      min_size: 12,
    });
  });

  it('create with a width-only box lets the layer grow', async () => {
    const h = harness('gimp');
    await t.create.run({ op: 'create', text: 'x', at: [0, 0], box: { width: 300 } }, h.ctx);
    const sent = h.calls.find((c) => c.tool === 'gimp_text')!.args;
    expect(sent.box).toEqual({ width: 300 });
    expect(sent).not.toHaveProperty('fit');
  });

  it('set re-wraps an existing layer: set_box comes after the restyle, so fit uses the new size', async () => {
    const h = harness('gimp');
    await t.set.run(
      {
        op: 'set',
        layer: 'T',
        size_px: 60,
        text: 'New words',
        box: { width: 300, height: 100 },
        fit: true,
      },
      h.ctx
    );
    const steps = h.calls.filter((c) => c.tool === 'gimp_text').map((c) => c.args.op);
    expect(steps).toEqual(['set_font', 'set_content', 'set_box']);
    expect(h.calls.at(-1)!.args).toMatchObject({
      op: 'set_box',
      layer: 'T',
      box: { width: 300, height: 100 },
      fit: true,
    });
  });

  it('refuses fit without a box, or without a height', async () => {
    const h = harness('gimp');
    await expect(
      t.set.run({ op: 'set', layer: 'T', text: 'x', fit: true }, h.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    await expect(
      t.create.run({ op: 'create', text: 'x', at: [0, 0], box: { width: 5 }, fit: true }, h.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    expect(h.calls.filter((c) => c.tool === 'gimp_text')).toEqual([]);
  });
});

describe('old gimp_text set_box', () => {
  it('converts to text set with box, fit and min_size_px', () => {
    expect(
      conv('gimp_text', {
        image: 2,
        op: 'set_box',
        layer: 'T',
        box: { width: 400, height: 100 },
        fit: true,
        min_size: 10,
      })
    ).toMatchObject({
      exact: true,
      verb: 'text',
      args: { op: 'set', layer: 'T', box: { width: 400, height: 100 }, fit: true, min_size_px: 10 },
    });
    expect(conv('gimp_text', { image: 2, op: 'set_box', box: { width: 300 } }).args).toMatchObject({
      box: { width: 300 },
    });
    expect(oldValueHome('gimp_text', { op: 'set_box' }, 'op')).toEqual({
      verb: 'text',
      op: 'set',
    });
  });
});

describe('text set after GIMP renames the layer', () => {
  it('later steps find the layer by id, and the result names it as it is now', async () => {
    const calls: Args[] = [];
    let name = 'T';
    const ctx: BindContext = {
      doc: { editor: 'gimp', id: '1' },
      invoke: async (_tool, args) => {
        calls.push(args);
        // Setting the words renames the layer after them.
        if (args.op === 'set_content') name = 'New words';
        return { content: [], structuredContent: { layer_id: 12, name } };
      },
      has: () => true,
      executeScript: async () => ({}),
    };
    const r = await ops(gimpText, 'text').set.run(
      { op: 'set', layer: 'T', text: 'New words', color: '#ff0000', box: { width: 200 } },
      ctx
    );
    expect(calls[0]).toMatchObject({ layer: 'T', op: 'set_content' });
    expect(calls[1]).toMatchObject({ layer_id: 12, op: 'set_color' });
    expect(calls[1]).not.toHaveProperty('layer');
    expect(calls[2]).toMatchObject({ layer_id: 12, op: 'set_box' });
    expect((r.structuredContent as Args).layer).toBe('New words');
  });
});

/**
 * Restored settings, third batch: saved-selection previews and results, placing into a group,
 * Photoshop's resampling filters, and one old-call conversion per renamed old field.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopLayers } from '@editmamei/verbs/families/layers/photoshop.ts';
import { gimpLayers } from '@editmamei/verbs/families/layers/gimp.ts';
import { photoshopSelection } from '@editmamei/verbs/families/selection/photoshop.ts';
import { gimpSelectionFamily } from '@editmamei/verbs/families/selection/gimp.ts';
import { gimpDocument } from '@editmamei/verbs/families/document/gimp.ts';
import { measureScript, photoshopLook } from '@editmamei/verbs/families/look/photoshop.ts';
import { gimpLook } from '@editmamei/verbs/families/look/gimp.ts';
import { selectionPreview } from '@editmamei/verbs/families/look/spec.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { OLD_FIELDS } from '@editmamei/verbs/old-values.ts';
import {
  gimpSelection,
  resetGimpSelections,
  setGimpSelection,
} from '@editmamei/verbs/adapters/gimp-state.ts';
import type { AdapterBindings, BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const ops = (b: AdapterBindings, verb: string) => b[verb] as Record<string, Binding>;
const conv = (tool: string, a: Args) =>
  convertCall(tool, a) as unknown as { exact: boolean; verb?: string; args: Args };

function harness(
  editor: EditorId,
  id = '1',
  replies: { tool?: (tool: string, args: Args) => ToolResult | undefined; script?: unknown } = {}
) {
  const calls: { tool: string; args: Args }[] = [];
  const scripts: string[] = [];
  const log: string[] = [];
  const ctx: BindContext = {
    doc: { editor, id },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      log.push(tool);
      return replies.tool?.(tool, args) ?? { content: [] };
    },
    has: () => true,
    executeScript: async (body) => {
      scripts.push(body);
      log.push('script');
      return replies.script ?? {};
    },
  };
  return { calls, scripts, log, ctx };
}

const IMAGE = { type: 'image' as const, data: 'AA==', mimeType: 'image/jpeg' };

afterEach(() => resetGimpSelections());

describe('selection_preview name', () => {
  it('Photoshop loads the saved selection, previews it, then puts the live one back', async () => {
    const h = harness('photoshop', '1', {
      script: { kept: true },
      tool: (t) => (t === 'ps_get_selection_preview' ? { content: [IMAGE] } : undefined),
    });
    await ops(photoshopLook, 'selection_preview').default.run({ name: 'Sky' }, h.ctx);
    expect(h.log).toEqual(['script', 'ps_selection_channel', 'ps_get_selection_preview', 'script']);
    expect(h.calls[0].args).toEqual({ op: 'load', channel_name: 'Sky' });
    expect(h.scripts[1]).toContain('d.selection.load(ch)');
  });

  it('Photoshop clears the selection afterwards when there was none, and restores on a failed load', async () => {
    const h = harness('photoshop', '1', {
      script: { kept: false },
      tool: (t) =>
        t === 'ps_selection_channel'
          ? { content: [{ type: 'text', text: 'No such channel' }], isError: true }
          : undefined,
    });
    await expect(
      ops(photoshopLook, 'selection_preview').default.run({ name: 'Nope' }, h.ctx)
    ).rejects.toBeDefined();
    expect(h.scripts[1]).toContain('d.selection.deselect()');
  });

  it('GIMP previews that channel without needing a current selection', async () => {
    const h = harness('gimp', '5', {
      tool: (t) => (t === 'gimp_get_selection_preview' ? { content: [IMAGE] } : undefined),
    });
    await ops(gimpLook, 'selection_preview').default.run({ name: 'Sky', view: 'mask' }, h.ctx);
    expect(h.calls[0].args).toMatchObject({ channel: 'Sky', op: 'invert' });
    const preview = h.calls.find((c) => c.tool === 'gimp_get_selection_preview')!;
    expect(preview.args).toMatchObject({ style: 'mask' });
  });

  it('says which area is washed, in the verb and in the result', async () => {
    expect(JSON.stringify(selectionPreview)).toContain('SELECTED');
    const h = harness('photoshop', '1', {
      tool: (t) =>
        t === 'ps_get_selection_preview'
          ? { content: [IMAGE], structuredContent: { rendered: true } }
          : undefined,
    });
    const r = await ops(photoshopLook, 'selection_preview').default.run({}, h.ctx);
    expect(JSON.stringify(r.content)).toContain('SELECTED area is washed red');
  });

  it('the old GIMP channel and style are ledgered, and the call stays old (its overlay is inverted)', () => {
    expect(OLD_FIELDS['gimp_get_selection_preview.channel']).toMatchObject({ field: 'name' });
    expect(OLD_FIELDS['gimp_get_selection_preview.style']).toMatchObject({ field: 'view' });
    expect(
      conv('gimp_get_selection_preview', { image: 2, channel: 'Sky', style: 'mask' }).exact
    ).toBe(false);
    // Photoshop's own old `image` field is the verb's view.
    expect(conv('ps_get_selection_preview', { image: 'mask' })).toMatchObject({
      exact: true,
      verb: 'selection_preview',
      args: { view: 'mask' },
    });
  });
});

describe('modify_selection save_as', () => {
  it('Photoshop saves the result to the channel and restores the live selection', async () => {
    const h = harness('photoshop', '1', { script: { kept: true } });
    await ops(photoshopSelection, 'modify_selection').expand.run(
      { op: 'expand', px: 6, save_as: 'Wide' },
      h.ctx
    );
    expect(h.log).toEqual(['script', 'ps_modify_selection', 'ps_selection_channel', 'script']);
    expect(h.calls[0].args).toMatchObject({ op: 'expand', amount: 6 });
    expect(h.calls[1].args).toEqual({ op: 'save', channel_name: 'Wide' });
    expect(h.scripts[1]).toContain('d.selection.load(ch)');
  });

  it('Photoshop restores even when the change fails', async () => {
    const h = harness('photoshop', '1', {
      script: { kept: true },
      tool: (t) =>
        t === 'ps_modify_selection'
          ? { content: [{ type: 'text', text: 'No selection' }], isError: true }
          : undefined,
    });
    await expect(
      ops(photoshopSelection, 'modify_selection').feather.run(
        { op: 'feather', px: 4, save_as: 'S' },
        h.ctx
      )
    ).rejects.toBeDefined();
    expect(h.log.at(-1)).toBe('script');
  });

  it('GIMP writes the named channel and leaves the current selection alone', async () => {
    setGimpSelection('5', 'editmamei-selection-a');
    const h = harness('gimp', '5');
    await ops(gimpSelectionFamily, 'modify_selection').contract.run(
      { op: 'contract', px: 3, save_as: 'Small' },
      h.ctx
    );
    expect(h.calls).toEqual([
      {
        tool: 'gimp_modify_selection',
        args: {
          image: 5,
          channel: 'editmamei-selection-a',
          op: 'contract',
          px: 3,
          output: 'Small',
        },
      },
    ]);
    expect(gimpSelection('5')).toBe('editmamei-selection-a');
    await expect(
      ops(gimpSelectionFamily, 'modify_selection').contract.run(
        { op: 'contract', px: 3, save_as: 'editmamei-selection-z' },
        h.ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('is the old GIMP output, ledgered', () => {
    expect(OLD_FIELDS['gimp_modify_selection.output']).toMatchObject({ field: 'save_as' });
  });
});

describe('place_image group', () => {
  const tree = {
    layers: [
      { name: 'Top', layer_id: 1, is_group: false },
      { name: 'Edits', layer_id: 9, is_group: true, children: [{ name: 'In', layer_id: 10 }] },
    ],
  };

  it('GIMP puts the layer at the top of the named group, found by name', async () => {
    const h = harness('gimp', '3', {
      tool: (t) =>
        t === 'gimp_inspect'
          ? { content: [], structuredContent: tree }
          : { content: [], structuredContent: { name: 'L', layer_id: 5 } },
    });
    await ops(gimpLayers, 'place_image').default.run(
      { file_path: 'C:/a.png', group: 'Edits' },
      h.ctx
    );
    expect(h.calls.find((c) => c.tool === 'gimp_place_image')!.args).toMatchObject({
      parent_group: 9,
      position: 0,
    });
  });

  it('GIMP refuses a group that is not there, before placing', async () => {
    const h = harness('gimp', '3', { tool: () => ({ content: [], structuredContent: tree }) });
    await expect(
      ops(gimpLayers, 'place_image').default.run({ file_path: 'C:/a.png', group: 'Top' }, h.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    expect(h.calls.map((c) => c.tool)).toEqual(['gimp_inspect']);
  });

  it('Photoshop checks the group first, places, then moves the layer inside it', async () => {
    const h = harness('photoshop', '1', {
      tool: (t) =>
        t === 'ps_place_image'
          ? { content: [], structuredContent: { layerBounds: { width: 4, height: 4 } } }
          : undefined,
    });
    await ops(photoshopLayers, 'place_image').default.run(
      { file_path: 'C:/a.png', group: 'Edits' },
      h.ctx
    );
    const place = h.log.indexOf('ps_place_image');
    expect(h.log[place - 1]).toBe('script');
    expect(h.scripts[0]).toContain('return {found:true}');
    expect(h.scripts[0]).toContain('"Edits"');
    expect(h.scripts.at(-1)).toContain('ElementPlacement.INSIDE');
  });

  it('old position 0 is the top; other indexes and a group id stay old', () => {
    expect(conv('gimp_place_image', { image: 2, file_path: 'C:/a.png', position: 0 }).exact).toBe(
      true
    );
    expect(conv('gimp_place_image', { image: 2, file_path: 'C:/a.png', position: 2 }).exact).toBe(
      false
    );
    expect(
      conv('gimp_place_image', { image: 2, file_path: 'C:/a.png', parent_group: 9 }).exact
    ).toBe(false);
    expect(OLD_FIELDS['gimp_place_image.parent_group']).toMatchObject({ field: 'group' });
    expect(OLD_FIELDS['gimp_place_image.position']).toMatchObject({ verb: 'layer' });
  });
});

describe('Photoshop interpolation', () => {
  const box = { x: 0, y: 0, width: 200, height: 100, kept: false };
  const run = async (op: string, a: Args) => {
    const h = harness('photoshop', '1', { script: box });
    await ops(photoshopLayers, 'transform_layer')[op].run({ op, ...a }, h.ctx);
    return h;
  };
  const transform = (h: ReturnType<typeof harness>) =>
    h.scripts.find((s) => s.includes("executeAction(c('Trnf')"))!;

  it('none and linear run the transform script with Nrst and Blnr', async () => {
    expect(transform(await run('scale', { percent: 50, interpolation: 'none' }))).toContain(
      "c('Nrst')"
    );
    expect(
      transform(await run('rotate', { angle_degrees: 10, interpolation: 'linear' }))
    ).toContain("c('Blnr')");
    expect(
      transform(await run('skew', { horizontal_degrees: 5, interpolation: 'none' }))
    ).toContain("c('Nrst')");
    const corners = [
      [0, 0],
      [9, 0],
      [9, 9],
      [0, 9],
    ];
    expect(transform(await run('distort', { corners, interpolation: 'linear' }))).toContain(
      "c('Blnr')"
    );
  });

  it('those calls do not go through the plain tool', async () => {
    const h = await run('scale', { percent: 50, interpolation: 'none' });
    expect(h.calls.filter((c) => c.tool === 'ps_transform_layer')).toEqual([]);
  });

  it('fit scales by the filter, then centers in the region', async () => {
    const h = await run('fit', {
      interpolation: 'none',
      region: { x: 100, y: 100, width: 400, height: 400 },
    });
    expect(transform(h)).toContain("c('Nrst')");
    expect(transform(h)).toContain('Wdth'); // min(400/200, 400/100) = 200 percent
    expect(h.calls.find((c) => c.tool === 'ps_transform_layer')!.args).toEqual({
      op: 'move',
      center_on_x: 300,
      center_on_y: 300,
    });
  });

  it('cubic and no filter keep the plain tool, nohalo and lohalo are refused', async () => {
    const plain = await run('scale', { percent: 50, interpolation: 'cubic' });
    expect(plain.calls.find((c) => c.tool === 'ps_transform_layer')!.args).toEqual({
      op: 'scale',
      scale_percent: 50,
    });
    for (const interpolation of ['nohalo', 'lohalo']) {
      const h = harness('photoshop');
      await expect(
        ops(photoshopLayers, 'transform_layer').scale.run(
          { op: 'scale', percent: 50, interpolation },
          h.ctx
        )
      ).rejects.toMatchObject({ code: 'unsupported_field' });
      expect(h.log).toEqual([]);
    }
  });
});

describe('ledger-only renames convert old call to verb call', () => {
  it('compare region_a and region_b become a and b', () => {
    expect(
      conv('gimp_compare', {
        image: 2,
        mode: 'regions',
        region_a: { x: 0, y: 0, width: 4, height: 4 },
        region_b: { x: 8, y: 0, width: 4, height: 4 },
      })
    ).toMatchObject({
      exact: true,
      verb: 'compare',
      args: {
        op: 'regions',
        a: { x: 0, y: 0, width: 4, height: 4 },
        b: { x: 8, y: 0, width: 4, height: 4 },
      },
    });
  });

  it('transform_layer delta, absolute and center_on become by and to', () => {
    expect(
      conv('gimp_transform_layer', { image: 2, op: 'move', delta: { x: 3, y: -4 } }).args
    ).toMatchObject({ op: 'move', by: [3, -4] });
    expect(
      conv('gimp_transform_layer', { image: 2, op: 'move', absolute: { x: 10, y: 20 } }).args
    ).toMatchObject({ op: 'move', to: [10, 20] });
    expect(
      conv('gimp_transform_layer', { image: 2, op: 'move', center_on: { x: 5, y: 6 } }).args
    ).toMatchObject({ op: 'move', to: [5, 6], anchor: 'center' });
  });

  it('create_document precision becomes bit_depth', () => {
    expect(conv('gimp_create_document', { width: 10, height: 10, precision: '16' })).toMatchObject({
      exact: true,
      verb: 'new_canvas',
      args: { bit_depth: 16 },
    });
  });

  it('ps_create_document resolution becomes ppi, and the mode and anchor fields their verb forms', () => {
    expect(
      conv('ps_create_document', { width: 10, height: 10, resolution: 150 }).args
    ).toMatchObject({ ppi: 150 });
    expect(conv('ps_transform_layer', { op: 'fit', mode: 'fill' }).args).toMatchObject({
      cover: true,
    });
    expect(
      conv('ps_transform_layer', { op: 'scale', scale_percent: 50, center_anchor: false }).args
    ).toMatchObject({ anchor: 'top_left' });
  });

  it('compare edges and bounds-diff targets become rectangles', () => {
    expect(
      conv('ps_get_layer_bounds_diff', {
        layer: 'L',
        target_left: 0,
        target_top: 0,
        target_right: 10,
        target_bottom: 20,
      }).args
    ).toMatchObject({ region: { x: 0, y: 0, width: 10, height: 20 } });
  });
});

describe('get_histogram selected_only on a multi-layer document', () => {
  it('stores the selection in a temp channel the copy inherits, then steps the source back', () => {
    const s = measureScript([{ x: 1, y: 2, width: 3, height: 4 }], true);
    // The channel is stored on the source before the duplicate, so the merged copy carries it.
    expect(s.indexOf('src.selection.store(ch)')).toBeLessThan(s.indexOf('src.duplicate('));
    expect(s).toContain("dup.channels.getByName('editmamei-measure-sel')");
    expect(s).toContain('dup.selection.load(sel)');
    // The source is brought forward before its history steps back past the temp channel, and the
    // copy is brought forward again before it is measured.
    expect(s).toContain('app.activeDocument=src;src.activeHistoryState=hs');
    expect(s.indexOf('undoKeep();\napp.activeDocument=dup')).toBeGreaterThan(
      s.indexOf('src.duplicate(')
    );
    // The region narrows the loaded selection.
    expect(s).toContain('SEL?SelectionType.INTERSECT');
    expect(measureScript([undefined], false)).toContain('var SEL=false');
  });
});

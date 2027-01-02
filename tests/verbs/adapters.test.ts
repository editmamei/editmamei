/**
 * The adapters' mappings: each verb op becomes the right per-editor tool call, and a field an
 * editor can't honour is refused rather than dropped.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { gimpAdapter, gimpSelection, resetGimpSelections } from '@editmamei/verbs/adapters/gimp.ts';
import { monoMixerWeights } from '@editmamei/verbs/families/core/gimp.ts';
import {
  photoshopHistory,
  resetPhotoshopHistory,
} from '@editmamei/verbs/families/core/ps-history.ts';
import { BW_DEFAULTS } from '@editmamei/verbs/families/fields.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import {
  brightnessContrastPoints,
  colorBalanceCurves,
} from '@editmamei/verbs/adapters/tone-curves.ts';
import { curvePoints } from '@editmamei/verbs/adapters/util.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { addAdjustment } from '@editmamei/verbs/families/core/spec.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { VerbError, type BindContext, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';
import { newMaskScript } from '@editmamei/verbs/families/core/photoshop.ts';
import {
  COOLING_FILTER,
  TARGET_PIXELS,
  TARGET_PIXELS_BODY,
  WARMING_FILTER,
  temperatureFilter,
  temperatureOfFilter,
} from '@editmamei/verbs/adapters/photoshop-lib.ts';

function bind(a: EditorAdapter, verb: string, op: string) {
  const b = a.bindings[verb]?.[op];
  if (!b) throw new Error(`no binding ${a.editor} ${verb} ${op}`);
  return b;
}

async function refused(p: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'not refused';
}

describe('curve points', () => {
  it('accepts ascending pairs in range and refuses the rest', () => {
    expect(
      curvePoints(
        [
          [0, 0],
          [128, 150],
          [255, 255],
        ],
        16
      )
    ).toHaveLength(3);
    expect(() => curvePoints([[0, 0]], 16)).toThrow(VerbError);
    expect(() =>
      curvePoints(
        [
          [0, 0],
          [0, 10],
        ],
        16
      )
    ).toThrow(/ascending/);
    expect(() =>
      curvePoints(
        [
          [0, 0],
          [300, 10],
        ],
        16
      )
    ).toThrow(/0 to 255/);
    const long = Array.from({ length: 17 }, (_, i) => [i * 10, i * 10]);
    expect(() => curvePoints(long, 16)).toThrow(/at most 16/);
    expect(curvePoints(long, 19)).toHaveLength(17);
  });
});

describe('Photoshop adapter', () => {
  const doc = { editor: 'photoshop' as const, id: '7' };

  it('maps exposure, vibrance and saturation onto ps_add_adjustment_layer', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'add_adjustment', 'exposure').run(
      { type: 'exposure', exposure: 0.5, name: 'E' },
      r.ctx(doc)
    );
    await bind(photoshopAdapter, 'add_adjustment', 'vibrance').run(
      { type: 'vibrance', vibrance: 20 },
      r.ctx(doc)
    );
    await bind(photoshopAdapter, 'add_adjustment', 'saturation').run(
      { type: 'saturation', scale: 1.25 },
      r.ctx(doc)
    );
    expect(r.calls).toEqual([
      { tool: 'ps_add_adjustment_layer', args: { name: 'E', type: 'exposure', exp_exposure: 0.5 } },
      { tool: 'ps_add_adjustment_layer', args: { type: 'vibrance', vib_vibrance: 20 } },
      {
        tool: 'ps_add_adjustment_layer',
        args: { name: 'Saturation', type: 'hue_saturation', saturation: 19 },
      },
    ]);
  });

  it('maps color balance onto the range-prefixed fields', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'add_adjustment', 'color_balance').run(
      { type: 'color_balance', range: 'shadows', cyan_red: -10, yellow_blue: 5 },
      r.ctx(doc)
    );
    expect(r.calls[0].args).toEqual({
      type: 'color_balance',
      cb_shadows_cyan_red: -10,
      cb_shadows_yellow_blue: 5,
    });
  });

  it("warms and cools with Photoshop's own Warming (85) or Cooling (82) Photo Filter", async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'add_adjustment', 'color_temperature').run(
      { type: 'color_temperature', from_kelvin: 5000, to_kelvin: 6000 },
      r.ctx(doc)
    );
    const warm = temperatureFilter(5000, 6000);
    expect(r.calls).toEqual([
      {
        tool: 'ps_add_adjustment_layer',
        args: {
          name: 'Color Temperature',
          type: 'photo_filter',
          pf_color_hex: WARMING_FILTER,
          pf_density: warm.density,
          pf_preserve_luminosity: true,
        },
      },
    ]);
    expect(warm.density).toBeGreaterThan(5);
    expect(temperatureFilter(6500, 4500).color).toBe(COOLING_FILTER);
    // Further from the start, more density; the same pair reads back as its to_kelvin.
    expect(temperatureFilter(6500, 12000).density).toBeGreaterThan(
      temperatureFilter(6500, 9000).density
    );
    expect(temperatureFilter(6500, 6500).density).toBe(0);
    const back = temperatureOfFilter(COOLING_FILTER, temperatureFilter(6500, 4500).density);
    expect(Math.abs((back ?? 0) - 4500)).toBeLessThan(150);
    expect(temperatureOfFilter('#123456', 30)).toBeUndefined();
    expect(temperatureFilter(6500, 1500).clipped).toBe(true);
  });

  it("lowers saturation with Photoshop's own Hue/Saturation slider, down to gray at 0", async () => {
    const r = recorder();
    const run = bind(photoshopAdapter, 'add_adjustment', 'saturation').run;
    await run({ type: 'saturation', scale: 0.25 }, r.ctx(doc));
    await run({ type: 'saturation', scale: 0 }, r.ctx(doc));
    expect(r.calls.map((c) => c.args.saturation)).toEqual([-71, -100]);
    expect(r.calls[0].args.type).toBe('hue_saturation');
  });

  it("black and white is Photoshop's own layer: its default preset, the weights, a tint written after", async () => {
    const r = recorder();
    const run = bind(photoshopAdapter, 'add_adjustment', 'black_and_white').run;
    await run({ type: 'black_and_white' }, r.ctx(doc));
    expect(r.calls[0].args).toEqual({
      type: 'black_and_white',
      bw_reds: 40,
      bw_yellows: 60,
      bw_greens: 40,
      bw_cyans: 60,
      bw_blues: 20,
      bw_magentas: 80,
    });
    // One script per call keeps the selection (the recorder has none, so nothing to put back).
    expect(r.scripts).toHaveLength(1);
    await run(
      { type: 'black_and_white', weights: { reds: 90, blues: -10 }, tint: 'none' },
      r.ctx(doc)
    );
    expect(r.calls[1].args).toMatchObject({ bw_reds: 90, bw_yellows: 60, bw_blues: -10 });
    expect(r.scripts).toHaveLength(2);
    await run({ type: 'black_and_white', name: 'Sepia', tint: '#704214' }, r.ctx(doc));
    expect(r.calls[2]).toMatchObject({ tool: 'ps_add_adjustment_layer', args: { name: 'Sepia' } });
    expect(r.scripts).toHaveLength(4);
    expect(r.scripts[3]).toContain('"useTint":{"t":"b","v":true}');
    expect(r.scripts[3]).toContain('"red":{"t":"d","v":112}');
  });

  it('runs custom curves as a script, on the named layer first', async () => {
    const r = recorder();
    const out = await bind(photoshopAdapter, 'add_adjustment', 'curves').run(
      {
        type: 'curves',
        layer: 'Background',
        points: [
          [0, 0],
          [100, 120],
          [255, 255],
        ],
      },
      r.ctx(doc)
    );
    expect(r.calls).toEqual([{ tool: 'ps_select_layer', args: { name: 'Background' } }]);
    expect(r.scripts[1]).toContain("putDouble(c('Hrzn'),100);p.putDouble(c('Vrtc'),120)");
    expect(out.structuredContent).toMatchObject({ type: 'curves', layer: 'Curves 1' });
  });

  it('puts the selection back after an adjustment takes it as its mask', async () => {
    const scripts: string[] = [];
    const calls: string[] = [];
    const ctx = {
      doc,
      has: () => true,
      invoke: async (tool: string) => {
        calls.push(tool);
        return { content: [{ type: 'text' as const, text: 'ok' }] };
      },
      executeScript: async (body: string) => {
        scripts.push(body);
        return body.includes('return {kept:true}') ? { kept: true } : { layer: 'Vibrance 1' };
      },
    };
    await bind(photoshopAdapter, 'add_adjustment', 'vibrance').run(
      { type: 'vibrance', vibrance: 20 },
      ctx
    );
    expect(calls).toEqual(['ps_add_adjustment_layer']);
    expect(scripts).toHaveLength(2);
    expect(scripts[0]).toContain('doc.selection.store(ch)');
    expect(scripts[1]).toContain('doc.selection.load(ch);ch.remove()');
  });

  it("refuses, before any editor runs, a field the type doesn't take", async () => {
    const check = (args: Record<string, unknown>) => () =>
      checkVerbArgs(addAdjustment, String(args.type), args);
    expect(await refused(check({ type: 'exposure', exposure: 1, density: 2 }))).toBe(
      'unsupported_field'
    );
    // hue_saturation edits the master range only: range is color_balance's field.
    expect(await refused(check({ type: 'hue_saturation', range: 'reds' }))).toBe(
      'unsupported_field'
    );
    expect(await refused(() => addAdjustment.prepare!('exposure', { type: 'exposure' }))).toBe(
      'bad_input'
    );
  });

  it('maps select modes onto ps_select', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'select', 'rectangle').run(
      { mode: 'rectangle', region: { x: 10, y: 20, width: 30, height: 40 }, combine: 'add' },
      r.ctx(doc)
    );
    await bind(photoshopAdapter, 'select', 'invert').run({ mode: 'invert' }, r.ctx(doc));
    await bind(photoshopAdapter, 'select', 'color_range').run(
      { mode: 'color_range', color: '#ff8000' },
      r.ctx(doc)
    );
    expect(r.calls.map((c) => c.args)).toEqual([
      { mode: 'rectangle', left: 10, top: 20, right: 40, bottom: 60, selection_type: 'add' },
      { mode: 'inverse' },
      { mode: 'color_range', red: 255, green: 128, blue: 0, fuzziness: 40 },
    ]);
  });

  it('refuses a range selection that matched nothing, saying what to widen', async () => {
    const r = recorder({
      ps_select: () => ({
        content: [{ type: 'text', text: 'Color range' }],
        structuredContent: { selected: false, selection_info: { has_selection: false } },
      }),
    });
    await expect(
      bind(photoshopAdapter, 'select', 'color_range').run(
        { mode: 'color_range', color: '#e6a046', fuzziness: 70 },
        r.ctx(doc)
      )
    ).rejects.toThrow(/matched nothing, so nothing is selected now: raise fuzziness/);
  });

  it('exports by extension: psd saves, jpg exports, other formats are refused', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'export_photo', 'default').run(
      { file_path: 'C:/out/a.psd' },
      r.ctx(doc)
    );
    await bind(photoshopAdapter, 'export_photo', 'default').run(
      { file_path: 'C:/out/a.JPG', quality: 90 },
      r.ctx(doc)
    );
    expect(r.calls).toEqual([
      { tool: 'ps_save_psd', args: { output_path: 'C:/out/a.psd' } },
      { tool: 'ps_export', args: { format: 'jpeg', output_path: 'C:/out/a.JPG', quality: 90 } },
    ]);
    expect(
      await refused(() =>
        bind(photoshopAdapter, 'export_photo', 'default').run(
          { file_path: 'C:/out/a.webp' },
          r.ctx(doc)
        )
      )
    ).toBe('unsupported_field');
  });

  it('closes the document by id and plays an action only with both names', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'close_photo', 'default').run({}, r.ctx(doc));
    expect(r.calls[0]).toEqual({ tool: 'ps_close_document', args: { id: 7 } });
    expect(
      await refused(() =>
        bind(photoshopAdapter, 'actions', 'play').run({ action_name: 'x' }, r.ctx(doc))
      )
    ).toBe('bad_input');
  });

  it('names the opened document only when the active one is the file just opened', async () => {
    const opened = () => ({ content: [], structuredContent: { document_name: 'a.jpg' } });
    const listing = (name: string) => () => ({
      content: [],
      structuredContent: { documents: [{ id: 41, name, active: true }] },
    });
    const good = recorder({ ps_open_document: opened, ps_document: listing('a.jpg') });
    const r1 = await bind(photoshopAdapter, 'open_photo', 'default').run(
      { file_path: 'C:/a.jpg' },
      good.ctx()
    );
    expect(r1.structuredContent).toMatchObject({ document: 'ps:41' });
    const other = recorder({ ps_open_document: opened, ps_document: listing('owner.psd') });
    const r2 = await bind(photoshopAdapter, 'open_photo', 'default').run(
      { file_path: 'C:/a.jpg' },
      other.ctx()
    );
    expect(r2.structuredContent).not.toHaveProperty('document');
    expect(r2.structuredContent).toHaveProperty('document_note');
  });

  it('focus activates the document in one script and reports a missing one', async () => {
    const r = recorder();
    const reply = (v: unknown) => ({
      ...r.ctx(),
      executeScript: async (body: string) => {
        r.scripts.push(body);
        return v;
      },
    });
    await photoshopAdapter.focus!(doc, reply({}));
    expect(r.scripts[0]).toContain('var __fid=7;');
    expect(r.scripts[0]).toContain('app.activeDocument=__fd');
    expect(r.scripts[0]).not.toContain('historyStates');
    expect(r.calls).toEqual([]);
    expect(await refused(photoshopAdapter.focus!(doc, reply({ missing: true })))).toBe(
      'no_document'
    );
  });

  it('focus and the history before a call are one script', async () => {
    resetPhotoshopHistory();
    const r = recorder();
    const ctx = {
      ...r.ctx(),
      executeScript: async (body: string) => {
        r.scripts.push(body);
        return { history: { names: ['Open', 'Curves 1'], index: 1 } };
      },
    };
    const mark = await photoshopHistory.focusAndBefore!(doc, ctx);
    expect(mark).toEqual({ names: ['Open', 'Curves 1'], index: 1 });
    expect(r.scripts).toHaveLength(1);
    expect(r.scripts[0]).toContain('historyStates');
  });

  it('focus falls back to the document tool on a host without scripting', async () => {
    const r = recorder({
      ps_document: () => ({ content: [{ type: 'text', text: 'no' }], isError: true }),
    });
    const { executeScript: _none, ...noScript } = r.ctx();
    expect(await refused(photoshopAdapter.focus!(doc, noScript))).toBe('no_document');
    expect(r.calls[0]).toEqual({ tool: 'ps_document', args: { op: 'activate', id: 7 } });
  });
});

describe('GIMP adapter', () => {
  const doc = { editor: 'gimp' as const, id: '3' };
  beforeEach(() => resetGimpSelections());

  it('closes with save false, which is what GIMP does, and refuses save true', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'close_photo', 'default').run({ save: false }, r.ctx(doc));
    expect(r.calls.map((c) => c.tool)).toEqual(['gimp_close_document']);
    await expect(
      bind(gimpAdapter, 'close_photo', 'default').run({ save: true }, r.ctx(doc))
    ).rejects.toThrow(/can't honour save/);
  });

  it('confines later adjustments and masks to the selection channel it saved', async () => {
    const r = recorder({
      gimp_select: () => ({
        content: [],
        structuredContent: { channel: 'editmamei-selection-t-1' },
      }),
    });
    await bind(gimpAdapter, 'add_adjustment', 'curves').run(
      {
        type: 'curves',
        points: [
          [0, 0],
          [255, 255],
        ],
      },
      r.ctx(doc)
    );
    await bind(gimpAdapter, 'select', 'rectangle').run(
      { mode: 'rectangle', region: { x: 0, y: 0, width: 5, height: 5 } },
      r.ctx(doc)
    );
    await bind(gimpAdapter, 'add_adjustment', 'exposure').run(
      { type: 'exposure', exposure: 0.3 },
      r.ctx(doc)
    );
    await bind(gimpAdapter, 'layer_mask', 'create').run({ op: 'create' }, r.ctx(doc));
    expect(r.calls[0].args).not.toHaveProperty('mask');
    expect(r.calls[1]).toEqual({
      tool: 'gimp_select',
      args: {
        image: 3,
        mode: 'rectangle',
        name: 'editmamei-selection-t-1',
        x: 0,
        y: 0,
        width: 5,
        height: 5,
      },
    });
    expect(r.calls[2].args).toMatchObject({
      image: 3,
      type: 'exposure',
      exposure: 0.3,
      mask: 'editmamei-selection-t-1',
    });
    expect(r.calls[3].args).toEqual({
      image: 3,
      op: 'create',
      source: 'channel',
      channel: 'editmamei-selection-t-1',
    });
  });

  it('writes each select to a fresh channel, keeping one a filter uses as its mask', async () => {
    const r = recorder();
    const box = (x: number) => ({ mode: 'rectangle', region: { x, y: 0, width: 5, height: 5 } });
    await bind(gimpAdapter, 'select', 'rectangle').run(box(0), r.ctx(doc));
    await bind(gimpAdapter, 'add_adjustment', 'exposure').run(
      { type: 'exposure', exposure: 0.3 },
      r.ctx(doc)
    );
    await bind(gimpAdapter, 'select', 'rectangle').run(box(10), r.ctx(doc));
    await bind(gimpAdapter, 'select', 'rectangle').run({ ...box(20), combine: 'add' }, r.ctx(doc));
    await bind(gimpAdapter, 'select', 'invert').run({ mode: 'invert' }, r.ctx(doc));
    const shown = r.calls.map((c) => [
      c.tool,
      c.args.op ?? c.args.mode,
      c.args.name ?? c.args.channel,
      c.args.source ?? c.args.output ?? c.args.combine ?? c.args.mask,
    ]);
    expect(shown).toEqual([
      ['gimp_select', 'rectangle', 'editmamei-selection-t-1', undefined],
      ['gimp_add_adjustment', undefined, undefined, 'editmamei-selection-t-1'],
      // -1 is a filter's mask now: the next select writes -2 and leaves -1 alone.
      ['gimp_select', 'rectangle', 'editmamei-selection-t-2', undefined],
      // combine copies -2 into -3 first, then adds the shape; -2 is unused, so it goes.
      ['gimp_select', 'channel', 'editmamei-selection-t-3', 'editmamei-selection-t-2'],
      ['gimp_select', 'rectangle', 'editmamei-selection-t-3', 'add'],
      ['gimp_modify_selection', 'delete', 'editmamei-selection-t-2', undefined],
      // invert writes -4 from -3, then drops -3.
      ['gimp_modify_selection', 'invert', 'editmamei-selection-t-3', 'editmamei-selection-t-4'],
      ['gimp_modify_selection', 'delete', 'editmamei-selection-t-3', undefined],
    ]);
    expect(gimpSelection('3')).toBe('editmamei-selection-t-4');
  });

  it('select none clears the channel; invert and a selection mask then refuse', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'select', 'none').run({ mode: 'none' }, r.ctx(doc));
    expect(
      await refused(() => bind(gimpAdapter, 'select', 'invert').run({ mode: 'invert' }, r.ctx(doc)))
    ).toBe('bad_input');
    expect(
      await refused(() =>
        bind(gimpAdapter, 'layer_mask', 'create').run(
          { op: 'create', source: 'selection' },
          r.ctx(doc)
        )
      )
    ).toBe('bad_input');
    expect(r.calls).toEqual([]);
  });

  it("maps Photoshop's fuzziness onto GIMP's threshold and blend_mode onto mode", async () => {
    const r = recorder();
    await bind(gimpAdapter, 'select', 'color_range').run(
      { mode: 'color_range', color: '#ffffff', fuzziness: 200 },
      r.ctx(doc)
    );
    await bind(gimpAdapter, 'layer', 'set').run(
      { op: 'set', layer: 'L', blend_mode: 'screen' },
      r.ctx(doc)
    );
    expect(r.calls[0].args).toMatchObject({ threshold: 255 });
    expect(r.calls[1].args).toEqual({ image: 3, op: 'set', layer: 'L', mode: 'screen' });
  });
});

describe('GIMP adapter: invert, black_and_white and photo_filter', () => {
  const doc = { editor: 'gimp' as const, id: '3' };
  beforeEach(() => resetGimpSelections());

  it('sends the shared fields of each to gimp_add_adjustment', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'add_adjustment', 'invert').run({ type: 'invert' }, r.ctx(doc));
    await bind(gimpAdapter, 'add_adjustment', 'black_and_white').run(
      { type: 'black_and_white' },
      r.ctx(doc)
    );
    await bind(gimpAdapter, 'add_adjustment', 'photo_filter').run(
      { type: 'photo_filter', color: '#ec8a00', density: 40 },
      r.ctx(doc)
    );
    expect(r.calls).toEqual([
      { tool: 'gimp_add_adjustment', args: { image: 3, type: 'invert' } },
      { tool: 'gimp_add_adjustment', args: { image: 3, type: 'black_and_white' } },
      {
        tool: 'gimp_add_adjustment',
        args: {
          image: 3,
          type: 'photo_filter',
          color: '#ec8a00',
          density: 40,
        },
      },
    ]);
  });

  it('black_and_white: desaturate at the default weights, the mono mixer otherwise, no tint', async () => {
    const r = recorder();
    const run = bind(gimpAdapter, 'add_adjustment', 'black_and_white').run;
    await run(
      { type: 'black_and_white', weights: { reds: 40, greens: 40 }, tint: 'none' },
      r.ctx(doc)
    );
    expect(r.calls[0]).toEqual({
      tool: 'gimp_add_adjustment',
      args: { image: 3, type: 'black_and_white' },
    });
    const out = await run({ type: 'black_and_white', weights: { reds: 100 } }, r.ctx(doc));
    const [red, green, blue] = monoMixerWeights({ reds: 100 });
    expect(r.calls[1]).toEqual({
      tool: 'gimp_add_effect',
      args: {
        image: 3,
        type: 'black_white',
        red_weight: red,
        green_weight: green,
        blue_weight: blue,
        preserve_luminosity: false,
        name: 'Black & White',
      },
    });
    expect(out.structuredContent).toMatchObject({ note: expect.stringMatching(/approximates/) });
    expect(await refused(run({ type: 'black_and_white', tint: '#704214' }, r.ctx(doc)))).toBe(
      'unsupported_field'
    );
    expect(
      await refused(run({ type: 'black_and_white', edit: '4', weights: { reds: 60 } }, r.ctx(doc)))
    ).toBe('bad_input');
    await run(
      { type: 'black_and_white', edit: '4', weights: { ...BW_DEFAULTS, blues: 0 } },
      r.ctx(doc)
    );
    expect(r.calls.at(-1)).toMatchObject({
      tool: 'gimp_add_effect',
      args: { image: 3, filter_id: 4, type: 'black_white' },
    });
  });

  it('the mono mixer lands on luminance at the defaults and follows a weight', () => {
    expect(monoMixerWeights({})).toEqual([0.2126, 0.7152, 0.0722]);
    expect(monoMixerWeights(BW_DEFAULTS)).toEqual([0.2126, 0.7152, 0.0722]);
    const [r, g, b] = monoMixerWeights({ reds: 100 });
    expect(r).toBeGreaterThan(0.2126 + 0.2);
    expect(g).toBeLessThan(0.7152);
    expect(b).toBeLessThan(0.0722);
    const [, , blues] = monoMixerWeights({ blues: 100, cyans: 100 });
    expect(blues).toBeGreaterThan(0.3);
  });

  it('sends only the fields of the type, never another type’s', async () => {
    const r = recorder();
    // The spec refuses a stray field first; the binding still picks only its own if one slips by.
    expect(() => checkVerbArgs(addAdjustment, 'invert', { type: 'invert', density: 5 })).toThrow(
      VerbError
    );
    await bind(gimpAdapter, 'add_adjustment', 'invert').run(
      { type: 'invert', density: 5 },
      r.ctx(doc)
    );
    expect(r.calls[0].args).toEqual({ image: 3, type: 'invert' });
  });
});

describe('GIMP adapter: brightness_contrast and color_balance as curves', () => {
  const doc = { editor: 'gimp' as const, id: '3' };
  beforeEach(() => resetGimpSelections());

  it('brightness_contrast is one value curve from the shared tone table', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'add_adjustment', 'brightness_contrast').run(
      { type: 'brightness_contrast', brightness: 30, contrast: 20 },
      r.ctx(doc)
    );
    expect(r.calls).toHaveLength(1);
    const args = r.calls[0].args;
    expect(args).toMatchObject({ image: 3, type: 'curves', channel: 'value' });
    const points = args.points as [number, number][];
    expect(points).toEqual(brightnessContrastPoints(30, 20));
    // Blacks stay black (GIMP's own brightness would lift them); the midpoint brightens.
    expect(points[0]).toEqual([0, 0]);
    expect(points[8][1]).toBeGreaterThan(140);
  });

  it('color_balance is a curve per moving channel, warm midtones keeping luminosity', async () => {
    let n = 0;
    const r = recorder({
      gimp_add_adjustment: () => ({ content: [], structuredContent: { filter_id: ++n } }),
    });
    const res = await bind(gimpAdapter, 'add_adjustment', 'color_balance').run(
      { type: 'color_balance', range: 'midtones', cyan_red: 30, yellow_blue: -20 },
      r.ctx(doc)
    );
    expect(r.calls.map((c) => c.args.channel)).toEqual(['red', 'green', 'blue']);
    expect(res.structuredContent).toMatchObject({ filter_ids: [1, 2, 3] });
    const mid = (ch: string) =>
      (r.calls.find((c) => c.args.channel === ch)!.args.points as [number, number][])[8][1];
    expect(mid('red')).toBeGreaterThan(128);
    expect(mid('blue')).toBeLessThan(128);
    // Ends untouched in the midtones range.
    for (const c of r.calls) {
      const pts = c.args.points as [number, number][];
      expect(pts[0]).toEqual([0, 0]);
      expect(pts[pts.length - 1]).toEqual([255, 255]);
    }
    // Without luminosity preservation only the channels that were asked to move get a curve.
    expect(
      colorBalanceCurves({ type: 'color_balance', cyan_red: 30, preserve_luminosity: false }).map(
        (c) => c.channel
      )
    ).toEqual(['red']);
  });
});

describe('PhotoCraft adapter', () => {
  const doc = { editor: 'photocraft' as const, id: '0' };

  it('sets black-and-white weights and tint on the layer', async () => {
    const r = recorder();
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    try {
      await bind(photocraftAdapter, 'add_adjustment', 'black_and_white').run(
        { type: 'black_and_white', weights: { reds: 60 }, tint: '#704214' },
        r.ctx(doc)
      );
    } finally {
      setPhotoCraft(undefined);
    }
    expect(fake.state.layers[0].adjustment?.params).toMatchObject({
      reds: 60,
      tint: true,
      tintColor: '#704214',
    });
  });

  it('maps adjustments onto PhotoCraft kinds, masked once this session selected', async () => {
    const r = recorder();
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    try {
      await bind(photocraftAdapter, 'add_adjustment', 'levels').run(
        { type: 'levels', gamma: 0.8 },
        r.ctx(doc)
      );
      await bind(photocraftAdapter, 'select', 'subject').run({ mode: 'subject' }, r.ctx(doc));
      await bind(photocraftAdapter, 'add_adjustment', 'color_balance').run(
        { type: 'color_balance', range: 'highlights', yellow_blue: -8 },
        r.ctx(doc)
      );
    } finally {
      setPhotoCraft(undefined);
    }
    // No tool runs: the commands go to PhotoCraft directly.
    expect(r.calls).toEqual([]);
    const made = /^layer\.newAdjustmentLayer\.|^select\.subject$/;
    expect(fake.commands().filter((id) => made.test(id))).toEqual([
      'layer.newAdjustmentLayer.levels',
      'select.subject',
      'layer.newAdjustmentLayer.colorBalance',
    ]);
    // The selection becomes the second layer's mask, and stays selected; the first has no mask.
    expect(fake.state.hasSelection).toBe(true);
    const adj = fake.sent.filter((s) => s.id.startsWith('layer.newAdjustmentLayer.'));
    expect(adj[0].params).toEqual({
      inBlack: 0,
      inWhite: 255,
      gamma: 0.8,
      outBlack: 0,
      outWhite: 255,
    });
    expect(adj[1].params).toEqual({ highlights: [0, 0, -8] });
    expect(fake.state.layers[0]).toMatchObject({ hasMask: true });
    expect(fake.state.layers[1]).toMatchObject({ hasMask: false });
  });
});

describe('layer_mask pixel masks in Photoshop', () => {
  const ps = { editor: 'photoshop' as const, id: '7' };

  it('keeps the selection after a mask made from it, and leaves the pixels targeted', () => {
    const s = newMaskScript('selection');
    const made = s.indexOf("executeAction(c('Mk  ')");
    const reloaded = s.indexOf("sr.putProperty(c('Chnl'),c('fsel'))");
    expect(made).toBeGreaterThan(0);
    expect(reloaded).toBeGreaterThan(made);
    expect(s.indexOf(TARGET_PIXELS_BODY)).toBeGreaterThan(reloaded);
    expect(s).toContain('selection_kept:kept');
  });

  it('hands the pixels back after a gradient mask', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'layer_mask', 'gradient').run(
      { op: 'gradient', layer: 'Sky', fade_to: 'bottom' },
      r.ctx(ps)
    );
    expect(r.calls.at(-1)?.tool).toBe('ps_layer_mask');
    expect(r.scripts.at(-1)).toBe(TARGET_PIXELS);
  });
});

describe('layer_mask vector masks', () => {
  const ps = { editor: 'photoshop' as const, id: '7' };
  const gimp = { editor: 'gimp' as const, id: '3' };

  it('Photoshop makes a vector mask from the current path, and deletes one', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'layer_mask', 'create').run(
      { op: 'create', layer: 'Badge', kind: 'vector', source: 'path' },
      r.ctx(ps)
    );
    expect(r.calls.at(-1)).toEqual({
      tool: 'ps_vector_mask',
      args: { op: 'add', source: 'from_current_path' },
    });
    await bind(photoshopAdapter, 'layer_mask', 'delete').run(
      { op: 'delete', layer: 'Badge', kind: 'vector' },
      r.ctx(ps)
    );
    expect(r.calls.at(-1)).toEqual({ tool: 'ps_vector_mask', args: { op: 'delete' } });
    expect(bind(photoshopAdapter, 'layer_mask', 'create').alsoTools).toEqual(['ps_vector_mask']);
  });

  it('Photoshop turns a vector mask off and unlinks it in one call', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'layer_mask', 'set').run(
      { op: 'set', layer: 'Badge', kind: 'vector', enabled: false, linked: false },
      r.ctx(ps)
    );
    expect(r.calls.filter((c) => c.tool === 'ps_vector_mask').map((c) => c.args.op)).toEqual([
      'disable',
      'unlink',
    ]);
  });

  it('refuses a pixel mask on set, a path source without kind vector, and both in GIMP', async () => {
    const r = recorder();
    expect(
      await refused(() =>
        bind(photoshopAdapter, 'layer_mask', 'set').run(
          { op: 'set', kind: 'pixel', enabled: false },
          r.ctx(ps)
        )
      )
    ).toBe('unsupported_field');
    expect(
      await refused(() =>
        bind(photoshopAdapter, 'layer_mask', 'create').run(
          { op: 'create', source: 'path' },
          r.ctx(ps)
        )
      )
    ).toBe('bad_input');
    for (const a of [
      { op: 'create', kind: 'vector' },
      { op: 'create', source: 'path' },
    ]) {
      expect(
        await refused(() => bind(gimpAdapter, 'layer_mask', 'create').run(a, r.ctx(gimp)))
      ).toBe('unsupported_field');
    }
    expect(
      await refused(() =>
        bind(gimpAdapter, 'layer_mask', 'delete').run({ op: 'delete', kind: 'vector' }, r.ctx(gimp))
      )
    ).toBe('unsupported_field');
    expect(r.calls.some((c) => c.tool === 'ps_vector_mask' || c.tool === 'gimp_layer_mask')).toBe(
      false
    );
  });
});

describe('add_adjustment restored settings', () => {
  const ps = { editor: 'photoshop' as const, id: '7' };
  const gimp = { editor: 'gimp' as const, id: '3' };
  const pc = { editor: 'photocraft' as const, id: '0' };
  const prepare = (op: string, a: Record<string, unknown>) => addAdjustment.prepare!(op, a);

  it('a curves preset becomes its points for every editor, never with points', async () => {
    expect(prepare('curves', { type: 'curves', preset: 's_curve_strong' })).toEqual({
      type: 'curves',
      points: [
        [0, 0],
        [64, 40],
        [192, 216],
        [255, 255],
      ],
    });
    expect(
      await refused(() =>
        prepare('curves', {
          type: 'curves',
          preset: 'linear',
          points: [
            [0, 0],
            [255, 255],
          ],
        })
      )
    ).toBe('bad_input');
    expect(await refused(() => prepare('clarity', { type: 'clarity' }))).toBe('bad_input');
    expect(prepare('clarity', { type: 'clarity', dehaze: 20 })).toEqual({
      type: 'clarity',
      dehaze: 20,
    });
  });

  it('Photoshop takes exposure offset and gamma, vibrance saturation, dehaze, preserve_luminosity', async () => {
    const r = recorder();
    const run = (type: string, a: Record<string, unknown>) =>
      bind(photoshopAdapter, 'add_adjustment', type).run({ type, ...a }, r.ctx(ps));
    await run('exposure', { offset: -0.05, gamma: 1.2 });
    await run('vibrance', { saturation: 12 });
    await run('clarity', { dehaze: 30 });
    await run('photo_filter', { color: '#3366ff', density: 40, preserve_luminosity: false });
    const sent = r.calls.filter((c) => c.tool === 'ps_add_adjustment_layer').map((c) => c.args);
    expect(sent[0]).toMatchObject({
      type: 'exposure',
      exp_exposure: 0,
      exp_offset: -0.05,
      exp_gamma: 1.2,
    });
    expect(sent[1]).toMatchObject({ type: 'vibrance', vib_vibrance: 0, vib_saturation: 12 });
    expect(sent[2]).toMatchObject({ type: 'clarity_dehaze', cd_clarity: 0, cd_dehaze: 30 });
    expect(sent[3]).toMatchObject({ type: 'photo_filter', pf_preserve_luminosity: false });
  });

  it('clarity below 0 softens in Photoshop and PhotoCraft; GIMP refuses it, a re-tune too', async () => {
    const r = recorder();
    const run = (a: typeof photoshopAdapter, ctx: BindContext, args: Record<string, unknown>) =>
      bind(a, 'add_adjustment', 'clarity').run(
        checkVerbArgs(addAdjustment, 'clarity', { type: 'clarity', clarity: -15, ...args }),
        ctx
      );
    await run(photoshopAdapter, r.ctx(ps), {});
    expect(r.calls.find((c) => c.tool === 'ps_add_adjustment_layer')!.args).toMatchObject({
      type: 'clarity_dehaze',
      cd_clarity: -15,
    });
    for (const args of [{}, { edit: '3' }]) {
      const e = await run(gimpAdapter, r.ctx(gimp), args).catch((x: unknown) => x);
      expect(e).toMatchObject({ code: 'unsupported_field', extra: { fields: ['clarity'] } });
      expect((e as Error).message).toMatch(/clarity 0 to 100.*surface_blur/);
    }
    expect(r.calls.some((c) => c.tool === 'gimp_add_adjustment')).toBe(false);
    const past = { type: 'clarity', clarity: -101 };
    expect(() => checkVerbArgs(addAdjustment, 'clarity', past)).toThrow(/minimum -100/);
  });

  it('GIMP maps offset to its black level and saturation to its multiplier, and refuses gamma and dehaze', async () => {
    const r = recorder();
    const run = (type: string, a: Record<string, unknown>) =>
      bind(gimpAdapter, 'add_adjustment', type).run({ type, ...a }, r.ctx(gimp));
    await run('exposure', { exposure: 1, offset: 0.1 });
    await run('exposure', { offset: -0.4 });
    await run('vibrance', { vibrance: 20, saturation: -50 });
    await run('photo_filter', { color: '#3366ff', preserve_luminosity: false });
    const sent = r.calls.filter((c) => c.tool === 'gimp_add_adjustment').map((c) => c.args);
    expect(sent[0]).toMatchObject({ exposure: 1, black_level: -0.05 });
    expect(sent[0]).not.toHaveProperty('offset');
    expect(sent[1]).toMatchObject({ black_level: 0.1 });
    expect(sent[2]).toMatchObject({ vibrance: 20, saturation: 0.5 });
    expect(sent[3]).toMatchObject({ preserve_luminosity: false });
    expect(await refused(() => run('exposure', { exposure: 1, gamma: 1.2 }))).toBe(
      'unsupported_field'
    );
    expect(await refused(() => run('clarity', { clarity: 20, dehaze: 10 }))).toBe(
      'unsupported_field'
    );
  });

  it('PhotoCraft takes the exposure offset and gamma, and the vibrance saturation', async () => {
    const r = recorder();
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    try {
      for (const a of [
        { type: 'exposure', exposure: 1, offset: 0.1, gamma: 1.2 },
        { type: 'vibrance', vibrance: 10, saturation: 5 },
      ]) {
        await bind(photocraftAdapter, 'add_adjustment', a.type).run(a, r.ctx(pc));
      }
    } finally {
      setPhotoCraft(undefined);
    }
    const [vibrance, exposure] = fake.state.layers.map((l) => l.adjustment?.params);
    expect(exposure).toMatchObject({ exposure: 1, offset: 0.1 });
    expect(vibrance).toMatchObject({ vibrance: 10, saturation: 5 });
  });

  it('old calls with these settings convert exactly', () => {
    expect(convertCall('ps_add_adjustment_layer', { type: 'curves' })).toMatchObject({
      exact: true,
      args: { type: 'curves', preset: 's_curve_medium' },
    });
    expect(
      convertCall('ps_add_adjustment_layer', { type: 'curves', curves_preset: 'sCurveStrong' })
    ).toMatchObject({ args: { preset: 's_curve_strong' } });
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'exposure',
        exp_offset: -0.02,
        exp_gamma: 0.9,
      })
    ).toMatchObject({ exact: true, args: { exposure: 0, offset: -0.02, gamma: 0.9 } });
    expect(
      convertCall('ps_add_adjustment_layer', { type: 'clarity_dehaze', cd_dehaze: 15 })
    ).toMatchObject({ exact: true, args: { type: 'clarity', dehaze: 15 } });
  });
});

describe('history checkpoints', () => {
  it('Photoshop deletes a checkpoint by deleting its History snapshot', async () => {
    const r = recorder();
    const res = await bind(photoshopAdapter, 'history', 'delete').run(
      { checkpoint_id: 'editmamei-abc' },
      r.ctx({ editor: 'photoshop', id: '1' })
    );
    expect(res.isError).toBeFalsy();
    expect(r.scripts).toHaveLength(1);
    expect(r.scripts[0]).toContain('putName(c(\'SnpS\'),"editmamei-abc")');
    expect(r.scripts[0]).toContain("executeAction(c('Dlt '),d,DialogModes.NO)");
  });

  it('GIMP deletes a checkpoint through its checkpoint tool, by id', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'history', 'delete').run(
      { checkpoint_id: 'cp-1' },
      r.ctx({ editor: 'gimp', id: '3' })
    );
    expect(r.calls).toEqual([
      { tool: 'gimp_checkpoint', args: { op: 'delete', checkpoint_id: 'cp-1' } },
    ]);
  });

  it('converts an old checkpoint delete into history op=delete', () => {
    expect(convertCall('gimp_checkpoint', { op: 'delete', checkpoint_id: 'cp-1' })).toMatchObject({
      exact: true,
      verb: 'history',
      args: { op: 'delete', checkpoint_id: 'cp-1' },
    });
  });
});

describe('history checkpoints that are gone', () => {
  for (const op of ['restore', 'delete'] as const) {
    it(`Photoshop ${op} refuses a checkpoint the document doesn't have, naming where to look`, async () => {
      const r = recorder();
      const ctx = {
        ...r.ctx({ editor: 'photoshop', id: '1' }),
        executeScript: async () => ({ missing: true }),
      };
      await expect(
        bind(photoshopAdapter, 'history', op).run({ checkpoint_id: 'editmamei-nope' }, ctx)
      ).rejects.toThrow(/No checkpoint editmamei-nope.*inspect what=history/);
    });
  }
});

describe('deleting a Photoshop checkpoint the photo stands at', () => {
  /** Runs the delete script itself, over a document whose current state is `current`. */
  async function remove(current: { snapshot: boolean; name: string }) {
    const sent: string[] = [];
    const r = recorder();
    const ctx = {
      ...r.ctx({ editor: 'photoshop', id: '1' }),
      executeScript: async (body: string) =>
        new Function(
          'app',
          'ActionReference',
          'ActionDescriptor',
          'executeAction',
          'DialogModes',
          'charIDToTypeID',
          'stringIDToTypeID',
          body
        )(
          { activeDocument: { activeHistoryState: current } },
          class {
            putName() {}
          },
          class {
            putReference() {}
          },
          (id: string) => sent.push(id),
          {},
          (s: string) => s,
          (s: string) => s
        ),
    };
    const run = () =>
      bind(photoshopAdapter, 'history', 'delete').run({ checkpoint_id: 'editmamei-one' }, ctx);
    return { run, sent };
  }

  it('is refused, and deletes nothing', async () => {
    const { run, sent } = await remove({ snapshot: true, name: 'editmamei-one' });
    const refused = await run().catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(VerbError);
    expect(refused).toMatchObject({ code: 'bad_input' });
    expect((refused as VerbError).message).toContain('The photo stands at checkpoint');
    expect(sent).toEqual([]);
  });

  it.each([
    ['another checkpoint', { snapshot: true, name: 'editmamei-two' }],
    ['an edit that has its name', { snapshot: false, name: 'editmamei-one' }],
  ])('deletes it where the photo stands at %s', async (_n, current) => {
    const { run, sent } = await remove(current);
    expect((await run()).structuredContent).toMatchObject({ deleted: 'editmamei-one' });
    expect(sent).toEqual(['Dlt ']);
  });
});

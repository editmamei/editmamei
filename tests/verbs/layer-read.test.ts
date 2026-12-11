/**
 * inspect what=layer and manage_filters list: a layer's adjustment and effects read back in the
 * fields edit takes, in Photoshop (one read-only script) and GIMP (its filter list, mapped back).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import type { BindContext, Binding, EditorId } from '../../src/verbs/types.js';
import { photoshopCore } from '../../src/verbs/families/core/photoshop.js';
import { gimpCore } from '../../src/verbs/families/core/gimp.js';
import { photoshopAdjust } from '../../src/verbs/families/adjust/photoshop.js';
import { gimpAdjust } from '../../src/verbs/families/adjust/gimp.js';
import {
  describePsLayer,
  psBlendName,
  readLayerScript,
  type PsLayerRead,
} from '../../src/verbs/families/core/ps-layer.js';
import { describeGimpFilter, gimpBlendName } from '../../src/verbs/families/core/gimp-read.js';
import { gimpEffectArgs } from '../../src/verbs/families/adjust/gimp.js';
import type { PsDesc } from '../../src/verbs/adapters/ps-descriptor.js';
import { inspect } from '../../src/verbs/families/core/spec.js';

type Args = Record<string, unknown>;

const TREES = JSON.parse(
  readFileSync(new URL('../fixtures/ps-filter-trees.json', import.meta.url), 'utf8')
) as Record<string, { cls?: string; settings: PsDesc; args: Args; type: string; fid?: string }>;

function harness(editor: EditorId, replies: Record<string, Args> = {}, scripts: unknown[] = []) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      const key = `${tool} ${String(args.op ?? args.what ?? '')}`.trim();
      return { content: [], structuredContent: replies[key] ?? replies[tool] ?? {} };
    },
    executeScript: async (body) => {
      calls.push({ tool: 'script', args: { body } });
      return scripts.length ? scripts.shift() : {};
    },
  };
  return { calls, ctx };
}
const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);

const entry = (key: string, extra: PsDesc = {}): { entry: PsDesc; fid: string } => {
  const t = TREES[key];
  return {
    entry: {
      name: { t: 's', v: key },
      enabled: { t: 'b', v: true },
      ...(t.cls ? { filter: { t: 'o', c: t.cls, v: t.settings } } : {}),
      ...extra,
    },
    fid: t.fid ?? '',
  };
};

const layer = (over: Partial<Extract<PsLayerRead, { kind: 'layer' }>> = {}) =>
  ({
    kind: 'layer',
    name: 'Sky',
    id: 7,
    lk: 1,
    visible: true,
    opacity: { t: 'i', v: 255 },
    mode: 'normal',
    width: 800,
    height: 600,
    ...over,
  }) as Extract<PsLayerRead, { kind: 'layer' }>;

describe('the Photoshop layer read', () => {
  it('finds a layer by name or takes the selected one, and never selects', () => {
    const named = readLayerScript('Sky');
    expect(named).toContain('"Sky"');
    expect(named).toContain('putIdentifier');
    expect(named).not.toContain("charIDToTypeID('slct')");
    const selected = readLayerScript();
    expect(selected).toContain("'Trgt'");
    expect(selected).toContain("kind:'no_layer'");
    expect(selected).not.toContain("charIDToTypeID('slct')");
  });

  it('names blend modes as the verbs do', () => {
    expect(psBlendName('colorBurn')).toBe('color_burn');
    expect(psBlendName('blendSubtraction')).toBe('subtract');
    expect(psBlendName('blendDivide')).toBe('divide');
    expect(psBlendName('passThrough')).toBe('pass_through');
    expect(psBlendName('linearDodge')).toBe('linear_dodge');
    expect(psBlendName('luminosity')).toBe('luminosity');
  });

  it('reads a fill or shape layer’s color, and a text layer’s type in text’s fields', () => {
    const fill = describePsLayer(
      layer({
        lk: 9,
        adj: {
          cls: 'solidColorLayer',
          settings: {
            color: {
              t: 'o',
              c: 'RGBColor',
              v: { red: { t: 'd', v: 30 }, grain: { t: 'd', v: 42 }, blue: { t: 'd', v: 56 } },
            },
          },
        },
      })
    );
    expect(fill.fill).toBe('#1e2a38');
    expect(
      describePsLayer(layer({ lk: 4, adj: { cls: 'gradientLayer', settings: {} } })).fill
    ).toBe('gradient');
    const text = describePsLayer(
      layer({
        lk: 3,
        text: {
          text: 'Step 1',
          font: 'PlayfairDisplay-Bold',
          size_px: 72.04,
          color: '#F2B544',
          align: 'Justification.CENTER',
          leading_px: 'auto',
          tracking: 20,
        },
      })
    );
    expect(text.text).toEqual({
      text: 'Step 1',
      font: 'PlayfairDisplay-Bold',
      size_px: 72,
      color: '#f2b544',
      align: 'center',
      leading_px: 'auto',
      tracking: 20,
    });
    expect(text).not.toHaveProperty('fill');
  });

  it('reads an adjustment layer in add_adjustment terms', () => {
    const d = describePsLayer(
      layer({
        lk: 2,
        visible: false,
        opacity: { t: 'i', v: 128 },
        mode: 'softLight',
        adj: {
          cls: 'exposure',
          settings: { exposure: { t: 'd', v: 0.5 }, offset: { t: 'd', v: -0.01 } },
        },
      })
    );
    expect(d).toEqual({
      layer: 'Sky',
      kind: 'adjustment',
      visible: false,
      opacity: 50.2,
      blend_mode: 'soft_light',
      adjustment: {
        verb: 'add_adjustment',
        type: 'exposure',
        settings: { exposure: 0.5, offset: -0.01, gamma: 1 },
      },
    });
  });

  it("reads grain as add_effect's, and a kind it can't read with a note", () => {
    const grain = describePsLayer(
      layer({
        lk: 2,
        adj: {
          cls: 'grainAdjustment',
          settings: {
            grainAmount: { t: 'i', v: 30 },
            grainSize: { t: 'i', v: 25 },
            grainRoughness: { t: 'i', v: 50 },
          },
        },
      })
    );
    expect(grain.adjustment).toEqual({
      verb: 'add_effect',
      type: 'grain',
      settings: { amount: 30, grain_size: 25, roughness: 50 },
    });
    const other = describePsLayer(layer({ lk: 2, adj: { cls: 'somethingNew', settings: {} } }));
    expect(other.adjustment).toMatchObject({ type: 'somethingNew', note: expect.any(String) });
  });

  it('reads each Smart Filter as the add_effect call that would make it', () => {
    const d = describePsLayer(
      layer({
        lk: 5,
        filters: [
          entry('gaussian_blur', {
            blendOptions: {
              t: 'o',
              c: 'blendOptions',
              v: {
                opacity: { t: 'u', u: 'percentUnit', v: 40 },
                mode: { t: 'e', e: 'blendMode', v: 'multiply' },
              },
            },
          }),
          entry('radial_blur', { enabled: { t: 'b', v: false } }),
          { entry: { name: { t: 's', v: 'Find Edges' } }, fid: 'FndE' },
          { entry: { name: { t: 's', v: 'Liquify' } }, fid: 'LqFy' },
        ],
      })
    );
    expect(d.kind).toBe('smart_object');
    const [blur, radial, edges, liquify] = d.filters as Args[];
    expect(blur).toEqual({
      filter_id: 1,
      name: 'gaussian_blur',
      type: 'gaussian_blur',
      enabled: true,
      opacity: 40,
      blend_mode: 'multiply',
      settings: TREES.gaussian_blur.args,
    });
    // radial_blur's style is a field of its own, read from the filter: on top, not in settings.
    expect(radial).toMatchObject({
      filter_id: 2,
      type: 'radial_blur',
      style: 'zoom',
      enabled: false,
    });
    expect((radial.settings as Args).style).toBeUndefined();
    expect(radial.settings).toMatchObject({ amount: 20 });
    expect(edges).toMatchObject({
      filter_id: 3,
      type: 'stylize',
      style: 'find_edges',
      settings: {},
    });
    expect(liquify).toMatchObject({ filter_id: 4, name: 'Liquify', note: expect.any(String) });
    expect(liquify.type).toBeUndefined();
  });

  it('every filter add_effect makes reads back to the settings that made it', () => {
    for (const [key, t] of Object.entries(TREES)) {
      if (key.startsWith('_')) continue;
      const d = describePsLayer(layer({ lk: 5, filters: [entry(key)] }));
      const f = (d.filters as Args[])[0];
      expect(f.type, key).toBe(t.type);
      const { style, ...rest } = t.args;
      if (style !== undefined) expect(f.style, key).toBe(style);
      expect(f.settings, key).toMatchObject(rest);
    }
  });

  it("rounds Photoshop's single-precision floats", () => {
    const d = describePsLayer(
      layer({
        lk: 2,
        adj: { cls: 'exposure', settings: { exposure: { t: 'd', v: 0.40000000596046 } } },
      })
    );
    expect((d.adjustment as Args).settings).toMatchObject({ exposure: 0.4 });
  });

  it('inspect what=layer runs one script and changes nothing', async () => {
    const { calls, ctx } = harness('photoshop', {}, [layer({ lk: 3 })]);
    const r = await run(photoshopCore.inspect!.layer, { what: 'layer', layer: 'Sky' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['script']);
    expect(r.structuredContent).toMatchObject({ layer: 'Sky', kind: 'text', opacity: 100 });
  });

  it('refuses a missing, repeated or unselected layer', async () => {
    for (const [got, msg] of [
      [{ kind: 'none' }, /No layer is named/],
      [{ kind: 'ambiguous', count: 2 }, /2 layers are named/],
      [{ kind: 'no_layer' }, /No layer is selected/],
    ] as const) {
      const { ctx } = harness('photoshop', {}, [got]);
      await expect(run(photoshopCore.inspect!.layer, { what: 'layer' }, ctx)).rejects.toMatchObject(
        { code: 'bad_input', message: expect.stringMatching(msg) }
      );
    }
  });
});

describe('manage_filters list in Photoshop', () => {
  it('lists another layer in one script, with settings, selecting nothing', async () => {
    const { calls, ctx } = harness('photoshop', {}, [
      layer({ lk: 5, filters: [entry('gaussian_blur'), entry('motion_blur')] }),
    ]);
    const r = await run(photoshopAdjust.manage_filters!.list, { op: 'list', layer: 'Sky' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['script']);
    expect(r.structuredContent).toMatchObject({
      layer: 'Sky',
      smart_object: true,
      count: 2,
      filters: [
        { filter_id: 1, type: 'gaussian_blur', settings: { radius_px: 3.5 } },
        { filter_id: 2, type: 'motion_blur', settings: { length_px: 25, angle_degrees: 30 } },
      ],
    });
  });

  it('says a layer that is no Smart Object has none', async () => {
    const { ctx } = harness('photoshop', {}, [layer()]);
    const r = await run(photoshopAdjust.manage_filters!.list, { op: 'list' }, ctx);
    expect(r.structuredContent).toMatchObject({ smart_object: false, count: 0, filters: [] });
  });
});

describe('the GIMP filter read', () => {
  const made = (type: string, params: Args) =>
    describeGimpFilter({
      filter_id: 9,
      name: 'x',
      type,
      params,
      source: 'editmamei',
      visible: true,
    });

  it('maps each effect back through the add path, exactly', () => {
    const cases: [string, Args][] = [
      ['gaussian_blur', { radius_px: 6 }],
      ['sharpen', { amount: 120, radius_px: 1.5, threshold: 4 }],
      ['noise_reduction', { strength: 5 }],
      ['shadows_highlights', { shadows: 40, highlights: 20, radius_px: 50 }],
      [
        'shadows_highlights',
        {
          shadows: 40,
          highlights: 20,
          radius_px: 80,
          shadow_width: 60,
          highlight_width: 60,
          color_correction: 20,
          highlight_color_correction: -8,
          white_point_shift: 3,
        },
      ],
      ['motion_blur', { length_px: 30, angle_degrees: 30 }],
      ['add_noise', { amount: 12 }],
      ['surface_blur', { radius_px: 4 }],
      ['vignette', { amount: 40, feather: 50, midpoint: 50 }],
    ];
    for (const [type, args] of cases) {
      const { args: gimp } = gimpEffectArgs({ type, ...args });
      const { type: _t, ...params } = gimp;
      const d = made(type === 'lens_blur' ? type : String(gimp.type), params);
      expect(d.type, type).toBe(type);
      expect(d.settings, type).toEqual(args);
    }
  });

  it('maps adjustments back: exposure offset and vibrance saturation', () => {
    expect(made('exposure', { exposure: 1, black_level: -0.01 }).settings).toEqual({
      exposure: 1,
      offset: 0.02,
    });
    // As the add path writes -0.02 at exposure 0.5: -offset / 2^0.5, kept to six places.
    expect(made('exposure', { exposure: 0.5, black_level: 0.014142 }).settings).toEqual({
      exposure: 0.5,
      offset: -0.02,
    });
    expect(made('vibrance', { vibrance: 30, saturation: 1.2 }).settings).toEqual({
      vibrance: 30,
      saturation: 20,
    });
    expect(
      made('curves', {
        channel: 'red',
        points: [
          [0, 0],
          [255, 240],
        ],
      })
    ).toMatchObject({
      verb: 'add_adjustment',
      type: 'curves',
      settings: {
        channel: 'red',
        points: [
          [0, 0],
          [255, 240],
        ],
      },
    });
  });

  it('notes what has no exact reverse, and what Editmamei did not make', () => {
    // Named by black_and_white, it is that; any other name is the channel mixer.
    expect(
      describeGimpFilter({
        filter_id: 9,
        name: 'Black & White',
        type: 'black_white',
        params: { red_weight: 0.3 },
        source: 'editmamei',
      })
    ).toMatchObject({ type: 'black_and_white', note: expect.any(String) });
    expect(
      made('black_white', { red_weight: 0.3, green_weight: 0.5, blue_weight: 0.2 })
    ).toMatchObject({
      type: 'channel_mixer',
      settings: { monochrome: true, gray: { red: 30, green: 50, blue: 20 } },
    });
    const foreign = describeGimpFilter({
      filter_id: 3,
      name: 'Pixelize',
      operation: 'gegl:pixelize',
      source: 'readback',
      params: { size_x: 16 },
    });
    expect(foreign).toMatchObject({ operation: 'gegl:pixelize', note: expect.any(String) });
    expect(foreign.settings).toBeUndefined();
  });

  it('names blend modes as the verbs do', () => {
    expect(gimpBlendName('softlight')).toBe('soft_light');
    expect(gimpBlendName('burn')).toBe('color_burn');
    expect(gimpBlendName('addition')).toBe('linear_dodge');
    expect(gimpBlendName('hsv-hue')).toBe('hue');
    expect(gimpBlendName('luminance')).toBe('luminosity');
    expect(gimpBlendName('pass-through')).toBe('pass_through');
  });

  it('inspect what=layer reads the layer and its own filters', async () => {
    const { calls, ctx } = harness('gimp', {
      'gimp_inspect layers': {
        layers: [
          { layer_id: 2, name: 'Top', opacity: 80, mode: 'multiply', visible: true, children: [] },
          {
            layer_id: 3,
            name: 'Group',
            mode: 'pass-through',
            is_group: true,
            children: [{ layer_id: 4, name: 'Sky', opacity: 100, mode: 'normal', children: [] }],
          },
        ],
      },
      'gimp_filter list': {
        filters: [
          {
            layer_id: 4,
            filter_id: 11,
            type: 'gaussian_blur',
            source: 'editmamei',
            params: { radius: 3 },
          },
          { layer_id: 2, filter_id: 12, type: 'invert', source: 'editmamei', params: {} },
        ],
      },
    });
    const r = await run(gimpCore.inspect!.layer, { what: 'layer', layer: 'Sky' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['gimp_inspect', 'gimp_filter']);
    expect(r.structuredContent).toEqual({
      layer: 'Sky',
      kind: 'pixel',
      visible: true,
      opacity: 100,
      blend_mode: 'normal',
      filters: [
        {
          filter_id: 11,
          enabled: true,
          verb: 'add_effect',
          type: 'gaussian_blur',
          settings: { radius_px: 3 },
        },
      ],
    });
  });

  it('inspect what=layer sizes a text layer at the image resolution', async () => {
    const { calls, ctx } = harness('gimp', {
      'gimp_inspect layers': {
        layers: [
          {
            layer_id: 5,
            name: 'Title',
            opacity: 100,
            mode: 'normal',
            is_text_layer: true,
            text: 'Sale',
            font: 'Arial',
            font_size: 24,
            color: { red: 0, green: 0, blue: 0 },
            alignment: 'left',
            children: [],
          },
        ],
      },
      'gimp_filter list': { filters: [] },
      'gimp_inspect document': { resolution: { x: 150, y: 150 } },
    });
    const r = await run(gimpCore.inspect!.layer, { what: 'layer', layer: 'Title' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['gimp_inspect', 'gimp_filter', 'gimp_inspect']);
    expect((r.structuredContent as Record<string, unknown>).text).toEqual({
      text: 'Sale',
      font: 'Arial',
      size_px: 50,
      color: '#000000',
      align: 'left',
    });
  });

  it('inspect what=layer reads a text layer at 72 ppi when the document read fails', async () => {
    const { calls, ctx } = harness('gimp', {
      'gimp_inspect layers': {
        layers: [
          {
            layer_id: 5,
            name: 'Title',
            is_text_layer: true,
            text: 'Long',
            text_truncated: true,
            text_length: 5000,
            font: 'Arial',
            font_size: 24,
            color: { red: 300, green: -4, blue: 128 },
            alignment: 'CENTER',
            children: [],
          },
        ],
      },
      'gimp_filter list': { filters: [] },
    });
    const invoke = ctx.invoke;
    ctx.invoke = async (tool, args) =>
      tool === 'gimp_inspect' && args.what === 'document'
        ? { isError: true, content: [{ type: 'text', text: 'ERROR: no image' }] }
        : invoke(tool, args);
    const r = await run(gimpCore.inspect!.layer, { what: 'layer', layer: 'Title' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['gimp_inspect', 'gimp_filter']);
    expect((r.structuredContent as Record<string, unknown>).text).toMatchObject({
      text: 'Long',
      text_length: 5000,
      size_px: 24,
      color: '#ff0080',
      align: 'center',
    });
  });

  it('asks for a layer name when the image has more than one', async () => {
    const { ctx } = harness('gimp', {
      'gimp_inspect layers': { layers: [{ name: 'A' }, { name: 'B' }] },
    });
    await expect(run(gimpCore.inspect!.layer, { what: 'layer' }, ctx)).rejects.toMatchObject({
      code: 'bad_input',
    });
  });

  it('manage_filters list gives the verbs terms', async () => {
    const { ctx } = harness('gimp', {
      'gimp_filter list': {
        filters: [
          {
            filter_id: 4,
            layer: 'Sky',
            type: 'sharpen',
            source: 'editmamei',
            params: { amount: 0.5 },
          },
          { filter_id: 5, layer: 'Ground', type: 'invert', source: 'editmamei', params: {} },
        ],
      },
    });
    const r = await run(gimpAdjust.manage_filters!.list, { op: 'list', layer: 'Sky' }, ctx);
    expect(r.structuredContent).toMatchObject({
      count: 1,
      filters: [{ filter_id: 4, layer: 'Sky', type: 'sharpen', settings: { amount: 50 } }],
    });
  });
});

describe('the inspect spec', () => {
  it('offers the layer op with the layer field', () => {
    const op = inspect.ops.find((o) => o.name === 'layer');
    expect(op?.fields).toEqual(['layer']);
    expect(inspect.input.properties).toHaveProperty('layer');
  });
});

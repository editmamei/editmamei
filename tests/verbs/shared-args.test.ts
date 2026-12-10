/**
 * Shared fields on generated verbs: one call means the same thing in each editor even where the
 * editors' tools name it differently. Schemas below are trimmed copies of the real tools'.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult, ToolSpec } from '@editmamei/core/tool-registry.ts';
import { GENERATED, type GeneratedVerb } from '@editmamei/verbs/catalog.ts';
import { buildGenerated } from '@editmamei/verbs/generate.ts';
import { resetGimpSelections } from '@editmamei/verbs/adapters/gimp.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { BindContext, EditorId } from '@editmamei/verbs/types.ts';

const spec = (name: string, properties: Record<string, unknown>, required?: string[]): ToolSpec =>
  ({ name, description: '', inputSchema: { type: 'object', properties, required } }) as ToolSpec;
const str = (...e: string[]) => ({ type: 'string', enum: e });
const num = { type: 'number' };
const point = { type: 'object', properties: { x: num, y: num } };

const SPECS = new Map(
  [
    spec(
      'gimp_fill',
      {
        image: num,
        op: str('solid', 'linear_gradient', 'radial_gradient'),
        color: { type: 'string' },
        name: { type: 'string' },
      },
      ['image', 'op']
    ),
    spec('ps_add_fill_layer', {
      fill_type: str('solid_color', 'gradient'),
      red: num,
      green: num,
      blue: num,
      angle: num,
    }),
    spec(
      'gimp_transform_layer',
      { image: num, op: str('scale', 'move'), delta: point, absolute: point, center_on: point },
      ['image', 'op']
    ),
    spec(
      'ps_transform_layer',
      {
        op: str('scale', 'move'),
        delta_x: num,
        delta_y: num,
        absolute_x: num,
        absolute_y: num,
        center_on_x: num,
        center_on_y: num,
      },
      ['op']
    ),
    spec(
      'gimp_modify_selection',
      { image: num, channel: { type: 'string' }, op: str('expand', 'feather', 'invert'), px: num },
      ['image', 'channel', 'op']
    ),
    spec(
      'ps_modify_selection',
      { op: str('expand', 'feather', 'grow'), radius_px: num, amount: num },
      ['op']
    ),
    spec(
      'gimp_transform_canvas',
      {
        image: num,
        op: str('rotate', 'flip'),
        degrees: num,
        expand: { type: 'boolean' },
        orientation: str('horizontal', 'vertical'),
      },
      ['image', 'op']
    ),
    spec('ps_transform_canvas', { op: str('rotate', 'flip'), degrees: num }, ['op']),
    spec('gimp_get_histogram', { image: num, channels: { type: 'array' } }, ['image']),
    spec('ps_get_histogram', { channel: str('composite', 'luminosity', 'red') }),
  ].map((s) => [s.name, s])
);

function harness(editor: EditorId, id = '1') {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const ctx: BindContext = {
    doc: { editor, id },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return tool === 'gimp_select' ? { content: [], structuredContent: {} } : { content: [] };
    },
    has: () => true,
  };
  return { calls, ctx };
}

// transform_image, get_histogram and fill are written in the new form now; their old generated entries
// stay as fixtures for shared-args.ts.
const FIXTURES: GeneratedVerb[] = [
  {
    name: 'transform_image',
    family: 'photos',
    title: 'Rotate or flip the image',
    from: { gimp: 'gimp_transform_canvas', photoshop: 'ps_transform_canvas' },
    activity: 'mutate',
    consistency: 'exact',
  },
  {
    name: 'get_histogram',
    family: 'photos',
    title: 'Histogram',
    from: { gimp: 'gimp_get_histogram', photoshop: 'ps_get_histogram' },
    activity: 'read',
  },
  // fill is written by hand now (families/adjust); its old generated entry still exercises how a
  // generated verb joins two editors whose op fields have different names.
  {
    name: 'fill',
    family: 'editing',
    title: 'Fill',
    from: { gimp: 'gimp_fill', photoshop: 'ps_add_fill_layer' },
    opFields: { gimp: 'op', photoshop: 'fill_type' },
    activity: 'mutate',
    consistency: 'exact',
  },
];

const build = (name: string) =>
  buildGenerated(
    [...GENERATED, ...FIXTURES].find((g) => g.name === name)!,
    (n) => SPECS.get(n)
  )!;

afterEach(() => resetGimpSelections());

describe('shared fields', () => {
  it('fill: a solid fill layer in both editors, Photoshop gradient kept as a native op', async () => {
    const fill = build('fill');
    expect(fill.verb.ops.map((o) => [o.name, !!o.native])).toEqual([
      ['solid', false],
      ['linear_gradient', false],
      ['radial_gradient', false],
      ['solid_color', true],
      ['gradient', true],
    ]);
    const { calls, ctx } = harness('photoshop');
    await fill.bindings.photoshop!.solid.run({ op: 'solid', color: '#ff8000' }, ctx);
    await fill.bindings.photoshop!.gradient.run({ op: 'gradient', angle: 90 }, ctx);
    expect(calls).toEqual([
      {
        tool: 'ps_add_fill_layer',
        args: { fill_type: 'solid_color', red: 255, green: 128, blue: 0 },
      },
      { tool: 'ps_add_fill_layer', args: { fill_type: 'gradient', angle: 90 } },
    ]);
    // A field Photoshop's fill layer can't take is refused, not dropped.
    await expect(
      fill.bindings.photoshop!.solid.run({ op: 'solid', color: '#ff8000', name: 'x' }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
    await expect(
      fill.bindings.photoshop!.solid.run({ op: 'solid', color: 'orange' }, ctx)
    ).rejects.toMatchObject({
      code: 'bad_input',
    });
  });

  it('fill keeps one shape when only Photoshop is loaded', async () => {
    const fill = buildGenerated(
      FIXTURES.find((g) => g.name === 'fill')!,
      (n) => (n.startsWith('ps_') ? SPECS.get(n) : undefined)
    )!;
    expect(fill.verb.opField).toBe('op');
    expect(fill.verb.input.properties).not.toHaveProperty('fill_type');
    expect(fill.verb.ops.map((o) => o.name)).toEqual(['solid_color', 'gradient', 'solid']);
    const { calls, ctx } = harness('photoshop');
    await fill.bindings.photoshop!.solid.run({ op: 'solid', color: '#000010' }, ctx);
    await fill.bindings.photoshop!.gradient.run({ op: 'gradient' }, ctx);
    expect(calls.map((c) => c.args)).toEqual([
      { fill_type: 'solid_color', red: 0, green: 0, blue: 16 },
      { fill_type: 'gradient' },
    ]);
  });

  it('transform_image: a GIMP rotate takes the rotated size unless told otherwise', async () => {
    const t = build('transform_image');
    const { calls, ctx } = harness('gimp', '4');
    await t.bindings.gimp!.rotate.run({ op: 'rotate', degrees: 90 }, ctx);
    await t.bindings.gimp!.rotate.run({ op: 'rotate', degrees: 5, expand: false }, ctx);
    await t.bindings.gimp!.flip.run({ op: 'flip', orientation: 'horizontal' }, ctx);
    expect(calls.map((c) => c.args)).toEqual([
      { op: 'rotate', degrees: 90, expand: true, image: 4 },
      { op: 'rotate', degrees: 5, expand: false, image: 4 },
      { op: 'flip', orientation: 'horizontal', image: 4 },
    ]);
  });

  it('get_histogram: one shared channel reads on Photoshop, several are refused', async () => {
    const h = build('get_histogram');
    const { calls, ctx } = harness('photoshop');
    await h.bindings.photoshop!.default.run({ channels: ['luminance'] }, ctx);
    expect(calls[0].args).toEqual({ channel: 'luminosity' });
    await expect(
      h.bindings.photoshop!.default.run({ channels: ['red', 'blue'] }, ctx)
    ).rejects.toMatchObject({
      code: 'bad_input',
    });
  });
});

describe('migration of the adjust tools to their hand-written verbs', () => {
  it('maps each old field onto the verb field', () => {
    expect(
      convertCall('ps_filter', { type: 'gaussian_blur', radius: 3, apply_to_active_layer: true })
    ).toMatchObject({
      verb: 'add_effect',
      args: { type: 'gaussian_blur', radius_px: 3, smart: false },
    });
    expect(
      convertCall('ps_add_fill_layer', {
        fill_type: 'gradient',
        angle: 90,
        stops: [
          { red: 0, green: 0, blue: 0, location: 0 },
          { red: 255, green: 255, blue: 255, location: 100 },
        ],
      })
    ).toMatchObject({
      verb: 'fill',
      args: { op: 'gradient_layer', angle_degrees: 90 },
    });
    // Painting the active layer's pixels is fill op=color now.
    expect(convertCall('ps_fill_layer', { red: 1, green: 2, blue: 3 })).toMatchObject({
      verb: 'fill',
      args: { op: 'color', color: '#010203' },
    });
  });
});

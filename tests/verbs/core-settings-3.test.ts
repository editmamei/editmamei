/**
 * Core settings, third batch: group placement, adjustment mask and clip flags, channel mixer old
 * fields, the luminance limits text, and one old-call-in, verb-call-out test for each renamed
 * old field the family's ledger names.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { resetGimpSelections, setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { addAdjustment } from '@editmamei/verbs/families/core/spec.ts';
import {
  VerbError,
  type BindContext,
  type DocRef,
  type EditorAdapter,
} from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

const ps = { editor: 'photoshop' as const, id: '7' };
const gimp = { editor: 'gimp' as const, id: '3' };
const pc = { editor: 'photocraft' as const, id: '0' };

function bind(a: EditorAdapter, verb: string, op: string) {
  const b = a.bindings[verb]?.[op];
  if (!b) throw new Error(`no binding ${a.editor} ${verb} ${op}`);
  return b;
}

async function refused(p: () => unknown): Promise<string> {
  try {
    await p();
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'not refused';
}

const sent = (r: ReturnType<typeof recorder>, tool: string) =>
  r.calls.filter((c) => c.tool === tool).map((c) => c.args);

/**
 * A context whose scripts answer the reads the bindings make: a selection, the new layer's name,
 * and whether a group exists (only "Sky edits" does).
 */
function ctxWith(r: ReturnType<typeof recorder>, doc: DocRef, selected = true): BindContext {
  const ctx = r.ctx(doc);
  return {
    ...ctx,
    executeScript: async (body: string) => {
      r.scripts.push(body);
      if (body.includes('activeLayer.name;') || body.includes('{name:app.activeDocument')) {
        return { name: 'Curves 1' };
      }
      if (body.startsWith('return {selected:')) return { selected };
      if (body.includes('layerSets')) return { found: /"(Sky edits|Outer)"/.test(body) };
      return { layer: 'Curves 1' };
    },
  };
}

const run = (a: EditorAdapter, verb: string, op: string, doc: DocRef, args: object) => {
  const r = recorder();
  return { r, go: () => bind(a, verb, op).run(args as Record<string, unknown>, ctxWith(r, doc)) };
};

describe('add_adjustment placement and mask flags', () => {
  it('Photoshop drops the selection, inverts the mask, groups and clips, in that order', async () => {
    const x = run(photoshopAdapter, 'add_adjustment', 'vibrance', ps, {
      type: 'vibrance',
      vibrance: 20,
      invert_mask: true,
      group: 'Sky edits',
      clip_to_below: true,
    });
    await x.go();
    expect(sent(x.r, 'ps_add_adjustment_layer')).toHaveLength(1);
    expect(x.r.scripts.some((s) => s.includes("hasKey(charIDToTypeID('fsel'))"))).toBe(true);
    expect(sent(x.r, 'ps_group')).toEqual([
      { op: 'add_layer', layer_name: 'Curves 1', group_name: 'Sky edits' },
    ]);
    expect(sent(x.r, 'ps_clipping_mask')).toEqual([{ op: 'create' }]);
  });

  it('Photoshop answers with where the layer is after those steps, not before them', async () => {
    const r = recorder();
    const ctx = ctxWith(r, ps);
    const before = { layerName: 'Curves 1', clipped: false, mask_inverted: false, parent_path: [] };
    const out = await bind(photoshopAdapter, 'add_adjustment', 'vibrance').run(
      {
        type: 'vibrance',
        vibrance: 20,
        invert_mask: true,
        group: 'Sky edits',
        clip_to_below: true,
      },
      {
        ...ctx,
        invoke: async (tool, args) => {
          if (tool !== 'ps_add_adjustment_layer') return ctx.invoke(tool, args);
          const text = `Adjustment layer added:\n${JSON.stringify(before, null, 2)}`;
          return { content: [{ type: 'text', text }], structuredContent: before };
        },
        executeScript: async (body: string) =>
          body.includes('l.grouped===true')
            ? { clipped: true, parent_path: ['Sky edits'] }
            : ctx.executeScript!(body),
      }
    );
    const after = { clipped: true, mask_inverted: true, parent_path: ['Sky edits'] };
    expect(out.structuredContent).toMatchObject(after);
    const text = (out.content![0] as { text: string }).text;
    expect(JSON.parse(text.slice(text.indexOf('{')))).toMatchObject(after);
  });

  it('Photoshop refuses a group that does not exist before making the layer', async () => {
    const x = run(photoshopAdapter, 'add_adjustment', 'vibrance', ps, {
      type: 'vibrance',
      vibrance: 20,
      group: 'No such group',
    });
    expect(await refused(x.go)).toBe('bad_input');
    expect(x.r.calls).toEqual([]);
  });

  it('mask_from_selection false clears the selection before the layer is made', async () => {
    const x = run(photoshopAdapter, 'add_adjustment', 'vibrance', ps, {
      type: 'vibrance',
      vibrance: 20,
      mask_from_selection: false,
    });
    await x.go();
    expect(x.r.calls.map((c) => c.tool).slice(0, 2)).toEqual([
      'ps_select',
      'ps_add_adjustment_layer',
    ]);
    expect(sent(x.r, 'ps_select')).toEqual([{ mode: 'none' }]);
  });

  it('GIMP honours mask_from_selection and refuses the rest', async () => {
    const g = run(gimpAdapter, 'add_adjustment', 'vibrance', gimp, {
      type: 'vibrance',
      vibrance: 20,
      mask_from_selection: false,
    });
    await g.go();
    expect(sent(g.r, 'gimp_add_adjustment')[0]).not.toHaveProperty('mask');
    for (const f of [{ invert_mask: true }, { clip_to_below: true }, { group: 'G' }]) {
      const x = run(gimpAdapter, 'add_adjustment', 'vibrance', gimp, {
        type: 'vibrance',
        vibrance: 20,
        ...f,
      });
      expect(await refused(x.go), JSON.stringify(f)).toBe('unsupported_field');
    }
  });

  it('PhotoCraft honours all of them: placement, clipping, an inverted selection mask', async () => {
    const fake = fakePhotoCraft({
      hasSelection: true,
      layers: [{ name: 'G', children: [{ name: 'In G' }] }, { name: 'Subject' }],
    });
    setPhotoCraft(fake.backend);
    try {
      await run(photocraftAdapter, 'add_adjustment', 'vibrance', pc, {
        type: 'vibrance',
        vibrance: 20,
        layer: 'Subject',
        clip_to_below: true,
        invert_mask: true,
        group: 'G',
      }).go();
      const ids = fake.commands();
      const at = (id: string) => ids.indexOf(id);
      // Above Subject, clipped, its selection mask inverted, then moved to the top of G.
      expect(fake.sent.find((c) => c.id === 'layer.select')?.params).toMatchObject({
        layer: expect.any(Number),
      });
      expect(
        fake.sent.find((c) => c.id === 'layer.newAdjustmentLayer.vibrance')?.params
      ).toMatchObject({
        clipToPrevious: true,
      });
      expect(at('channel.target.layerMask')).toBeGreaterThan(
        at('layer.newAdjustmentLayer.vibrance')
      );
      expect(at('image.adjustments.invert')).toBeGreaterThan(at('channel.target.layerMask'));
      expect(fake.sent.find((c) => c.id === 'layer.moveTo')?.params).toMatchObject({
        position: 'into',
      });
      // The selection stays. invert_mask needs one to invert; a group must be a group.
      expect(fake.state.hasSelection).toBe(true);
      fake.state.hasSelection = false;
      expect(
        await refused(
          run(photocraftAdapter, 'add_adjustment', 'vibrance', pc, {
            type: 'vibrance',
            vibrance: 1,
            invert_mask: true,
          }).go
        )
      ).toBe('bad_input');
      expect(
        await refused(
          run(photocraftAdapter, 'add_adjustment', 'vibrance', pc, {
            type: 'vibrance',
            vibrance: 1,
            mask_from_selection: false,
            group: 'Subject',
          }).go
        )
      ).toBe('bad_input');
    } finally {
      setPhotoCraft(undefined);
    }
  });

  it('PhotoCraft leaves a live selection out of it when mask_from_selection is false', async () => {
    // A live selection, and mask_from_selection false: the layer covers the image.
    const fake = fakePhotoCraft({ hasSelection: true });
    setPhotoCraft(fake.backend);
    try {
      const p = run(photocraftAdapter, 'add_adjustment', 'vibrance', pc, {
        type: 'vibrance',
        vibrance: 20,
        mask_from_selection: false,
      });
      await p.go();
      expect(fake.commands()).toContain('select.deselect');
      expect(fake.state).toMatchObject({ hasSelection: true, alpha: [] });
      expect(fake.state.layers[0]).toMatchObject({ kind: 'Adjustment', hasMask: false });
    } finally {
      setPhotoCraft(undefined);
    }
  });

  it('PhotoCraft masks each new layer to the live selection, which stays', async () => {
    const fake = fakePhotoCraft({ hasSelection: true });
    setPhotoCraft(fake.backend);
    try {
      const add = () =>
        run(photocraftAdapter, 'add_adjustment', 'vibrance', pc, {
          type: 'vibrance',
          vibrance: 20,
        }).go();
      expect(await add()).toMatchObject({ structuredContent: { masked: true } });
      expect(await add()).toMatchObject({ structuredContent: { masked: true } });
      expect(fake.state).toMatchObject({ hasSelection: true, alpha: [] });
    } finally {
      setPhotoCraft(undefined);
    }
  });

  it('a re-tune takes none of them, and invert_mask needs the selection mask', () => {
    expect(() =>
      addAdjustment.prepare!('vibrance', { type: 'vibrance', edit: 'V', group: 'G' })
    ).toThrow(VerbError);
    expect(() =>
      addAdjustment.prepare!('vibrance', {
        type: 'vibrance',
        vibrance: 1,
        invert_mask: true,
        mask_from_selection: false,
      })
    ).toThrow(VerbError);
  });

  it('old calls convert with the flags; nesting in the active group stays an old call', () => {
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'vibrance',
        vib_vibrance: 10,
        clip_to_below: true,
        mask_from_selection: false,
        mask_inverted: true,
      })
    ).toMatchObject({
      exact: true,
      args: {
        type: 'vibrance',
        vibrance: 10,
        clip_to_below: true,
        mask_from_selection: false,
        invert_mask: true,
      },
    });
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'vibrance',
        vib_vibrance: 10,
        into_active_group: true,
      }).exact
    ).toBe(false);
    expect(
      convertCall('ps_group', { op: 'create', name: 'G', into_active_group: true }).exact
    ).toBe(false);
  });
});

describe('layer group inside a group', () => {
  it('Photoshop makes the group in the named one, in one call', async () => {
    const x = run(photoshopAdapter, 'layer', 'group', ps, {
      op: 'group',
      name: 'Inner',
      layers: ['A'],
      group: 'Outer',
    });
    await x.go();
    expect(sent(x.r, 'ps_group')).toEqual([
      { op: 'create', name: 'Inner', layers: ['A'], parent_group: 'Outer' },
    ]);
    const bad = run(photoshopAdapter, 'layer', 'group', ps, { op: 'group', group: 'Outer' });
    expect(await refused(bad.go)).toBe('bad_input');
  });

  it('Photoshop makes no group when the named one is not there', async () => {
    const x = run(photoshopAdapter, 'layer', 'group', ps, {
      op: 'group',
      name: 'Inner',
      group: 'Nope',
    });
    expect(await refused(x.go)).toBe('bad_input');
    expect(sent(x.r, 'ps_group')).toEqual([]);
  });

  it('GIMP finds the group by name and passes its id as parent_group', async () => {
    const r = recorder({
      gimp_inspect: () => ({
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          layers: [
            { name: 'Outer', layer_id: 41, is_group: true, children: [] },
            { name: 'Other', layer_id: 42, is_group: false },
          ],
        },
      }),
    });
    await bind(gimpAdapter, 'layer', 'group').run(
      { op: 'group', name: 'Inner', group: 'Outer' },
      r.ctx(gimp)
    );
    expect(sent(r, 'gimp_layer')).toEqual([
      { image: 3, op: 'create_group', name: 'Inner', parent_group: 41 },
    ]);
    expect(
      await refused(() =>
        bind(gimpAdapter, 'layer', 'group').run(
          { op: 'group', name: 'Inner', group: 'Other' },
          r.ctx(gimp)
        )
      )
    ).toBe('bad_input');
  });

  it('GIMP groups a list of layers where the topmost was, keeping their order', async () => {
    const tree = {
      layers: [
        { name: 'Title', layer_id: 10, is_group: false },
        {
          name: 'Set',
          layer_id: 11,
          is_group: true,
          children: [
            { name: 'Curves', layer_id: 12, is_group: false },
            { name: 'Glow', layer_id: 13, is_group: false },
          ],
        },
        { name: 'Photo', layer_id: 14, is_group: false },
      ],
    };
    const r = recorder({
      gimp_inspect: () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: tree }),
      gimp_layer: (args: Record<string, unknown>) => ({
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: args.op === 'create_group' ? { layer_id: 20, name: 'Look' } : {},
      }),
    });
    const res = await bind(gimpAdapter, 'layer', 'group').run(
      { op: 'group', name: 'Look', layers: ['Photo', 'Glow'] },
      r.ctx(gimp)
    );
    expect(sent(r, 'gimp_layer')).toEqual([
      { image: 3, op: 'create_group', name: 'Look', parent_group: 11, position: 1 },
      { image: 3, op: 'reorder', layer_id: 13, parent_group: 20, position: 0 },
      { image: 3, op: 'reorder', layer_id: 14, parent_group: 20, position: 1 },
    ]);
    expect(res.structuredContent).toMatchObject({ layer: 'Look', layers: ['Glow', 'Photo'] });
    for (const layers of [['Set', 'Curves'], ['Nope'], ['Photo', 'Photo']]) {
      expect(
        await refused(() =>
          bind(gimpAdapter, 'layer', 'group').run({ op: 'group', layers }, r.ctx(gimp))
        )
      ).toBe('bad_input');
    }
  });
});

describe('GIMP fill color', () => {
  afterEach(() => resetGimpSelections());

  it('paints the layer itself, inside the current selection when there is one', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'fill', 'color').run(
      { op: 'color', color: '#336699', layer: 'Paper' },
      r.ctx(gimp)
    );
    setGimpSelection('3', 'editmamei-sel-1');
    await bind(gimpAdapter, 'fill', 'color').run({ op: 'color', color: '#ffffff' }, r.ctx(gimp));
    expect(sent(r, 'gimp_fill')).toEqual([
      { image: 3, layer: 'Paper', op: 'paint', color: '#336699' },
      { image: 3, mask: 'editmamei-sel-1', op: 'paint', color: '#ffffff' },
    ]);
  });
});

describe('select luminance_range text', () => {
  it('names the limits given in place of the unused fuzziness', async () => {
    const r = recorder({
      ps_select: () => ({
        content: [{ type: 'text', text: 'Luminance range selected: highlights ±40 (replace)' }],
      }),
    });
    const res = await bind(photoshopAdapter, 'select', 'luminance_range').run(
      { mode: 'luminance_range', range: 'highlights', lower_limit: 200 },
      r.ctx(ps)
    );
    expect(JSON.stringify(res.content)).toContain('highlights, lower_limit 200 (replace)');
    expect(JSON.stringify(res.content)).not.toContain('±');
    const plain = await bind(photoshopAdapter, 'select', 'luminance_range').run(
      { mode: 'luminance_range', range: 'highlights' },
      r.ctx(ps)
    );
    expect(JSON.stringify(plain.content)).toContain('±40');
  });
});

describe('channel mixer old fields', () => {
  it('convert to red, green, blue and gray', () => {
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'channel_mixer',
        cm_r_from_r: 90,
        cm_r_from_b: 10,
        cm_b_constant: -5,
      })
    ).toMatchObject({
      exact: true,
      args: {
        type: 'channel_mixer',
        red: { red: 90, blue: 10 },
        blue: { constant: -5 },
      },
    });
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'channel_mixer',
        cm_monochrome: true,
        cm_gray_from_r: 30,
        cm_gray_from_g: 60,
        cm_gray_from_b: 10,
        cm_gray_constant: 2,
      })
    ).toMatchObject({
      exact: true,
      args: {
        monochrome: true,
        gray: { red: 30, green: 60, blue: 10, constant: 2 },
      },
    });
    // The old tool ignored the other mode's fields; the verb would refuse them.
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'channel_mixer',
        cm_monochrome: true,
        cm_r_from_r: 90,
      }).exact
    ).toBe(false);
  });
});

describe('renamed old fields convert', () => {
  it('pos_levels, gm_tint_color_hex, bw_tint, curves_preset', () => {
    expect(
      convertCall('ps_add_adjustment_layer', { type: 'posterize', pos_levels: 5 })
    ).toMatchObject({
      exact: true,
      args: { type: 'posterize', levels_count: 5 },
    });
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'gradient_map',
        gm_preset: 'tint',
        gm_tint_color_hex: '#336699',
      })
    ).toMatchObject({
      exact: true,
      args: {
        stops: [
          { color: '#000000', at: 0 },
          { color: '#336699', at: 50 },
          { color: '#ffffff', at: 100 },
        ],
      },
    });
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'black_and_white',
        bw_tint: true,
        bw_tint_hue: 30,
        bw_tint_saturation: 40,
      })
    ).toMatchObject({
      exact: true,
      args: { type: 'black_and_white', tint: expect.stringMatching(/^#/) },
    });
    expect(
      convertCall('ps_add_adjustment_layer', { type: 'curves', curves_preset: 'sCurveLight' })
    ).toMatchObject({ exact: true, args: { preset: 's_curve_light' } });
  });

  it('gimp filter_id is edit, and an ungroup confirm is the op itself', () => {
    expect(
      convertCall('gimp_add_adjustment', { image: 3, type: 'vibrance', filter_id: 12, vibrance: 5 })
    ).toMatchObject({
      exact: true,
      args: { document: 'gimp:3', type: 'vibrance', edit: '12', vibrance: 5 },
    });
    expect(convertCall('ps_group', { op: 'ungroup', name: 'G', confirm: true })).toMatchObject({
      exact: true,
      verb: 'layer',
      args: { op: 'ungroup' },
    });
  });
});

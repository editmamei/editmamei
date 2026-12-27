/**
 * Core settings, fourth batch: subject and sky sample_all_layers, select invert, GIMP layer size
 * and group moves, GIMP export lossless and bit_depth, gradient map reverse and dither, and the
 * GIMP black level. Each: the binding per editor, the refusal, and the old call's conversion.
 */
import { describe, expect, it } from 'vitest';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { PS_ADJUSTMENT_CODECS } from '@editmamei/verbs/families/core/ps-adjustments.ts';
import { VerbError, type DocRef, type EditorAdapter } from '@editmamei/verbs/types.ts';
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

const tree = () =>
  recorder({
    gimp_inspect: () => ({
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        layers: [{ name: 'Outer', layer_id: 41, is_group: true, children: [] }],
      },
    }),
  });

const run = (
  a: EditorAdapter,
  verb: string,
  op: string,
  doc: DocRef,
  args: object,
  r = recorder()
) => ({ r, go: () => bind(a, verb, op).run(args as Record<string, unknown>, r.ctx(doc)) });

describe('select subject and sky sample_all_layers', () => {
  it('Photoshop passes it on; PhotoCraft, which always reads them all, refuses only false', async () => {
    for (const [mode, tool] of [
      ['subject', 'ps_select_subject'],
      ['sky', 'ps_select_sky'],
    ] as const) {
      const x = run(photoshopAdapter, 'select', mode, ps, { mode, sample_all_layers: false });
      await x.go();
      expect(sent(x.r, tool)).toEqual([{ sample_all_layers: false }]);
      const y = run(photocraftAdapter, 'select', mode, pc, { mode, sample_all_layers: false });
      expect(await refused(y.go)).toBe('unsupported_field');
    }
  });

  it('GIMP finds the sky in the photo as it looks, and refuses only false', async () => {
    const x = run(gimpAdapter, 'select', 'sky', gimp, { mode: 'sky' });
    await x.go();
    expect(sent(x.r, 'gimp_select_object')).toMatchObject([{ image: 3, sky: true }]);
    const no = run(gimpAdapter, 'select', 'sky', gimp, { mode: 'sky', sample_all_layers: false });
    expect(await refused(no.go)).toBe('unsupported_field');
  });

  it('old calls convert', () => {
    expect(
      convertCall('ps_select_subject', { selection_type: 'add', sample_all_layers: false })
    ).toMatchObject({
      exact: true,
      args: { mode: 'subject', combine: 'add', sample_all_layers: false },
    });
    expect(convertCall('ps_select_sky', { sample_all_layers: true })).toMatchObject({
      exact: true,
      args: { mode: 'sky', sample_all_layers: true },
    });
  });
});

describe('select invert', () => {
  it('GIMP passes it with the shape, PhotoCraft with subject, Photoshop inverts after', async () => {
    const g = run(gimpAdapter, 'select', 'rectangle', gimp, {
      mode: 'rectangle',
      region: { x: 0, y: 0, width: 10, height: 10 },
      invert: true,
    });
    await g.go();
    expect(sent(g.r, 'gimp_select').at(-1)).toMatchObject({ mode: 'rectangle', invert: true });
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    try {
      const p = run(photocraftAdapter, 'select', 'subject', pc, { mode: 'subject', invert: true });
      await p.go();
      expect(fake.commands().filter((id) => id.startsWith('select.'))).toEqual([
        'select.subject',
        'select.inverse',
      ]);
    } finally {
      setPhotoCraft(undefined);
    }
    const x = run(photoshopAdapter, 'select', 'ellipse', ps, {
      mode: 'ellipse',
      region: { x: 0, y: 0, width: 10, height: 10 },
      invert: true,
    });
    await x.go();
    expect(x.r.calls.map((c) => [c.tool, c.args.mode])).toEqual([
      ['ps_select', 'ellipse'],
      ['ps_select', 'inverse'],
    ]);
  });

  it('Photoshop and PhotoCraft refuse it with a combine other than replace', async () => {
    const x = run(photoshopAdapter, 'select', 'ellipse', ps, {
      mode: 'ellipse',
      region: { x: 0, y: 0, width: 10, height: 10 },
      invert: true,
      combine: 'add',
    });
    expect(await refused(x.go)).toBe('unsupported_field');
    expect(x.r.calls).toEqual([]);
    const y = run(photocraftAdapter, 'select', 'sky', pc, {
      mode: 'sky',
      invert: true,
      combine: 'subtract',
    });
    expect(await refused(y.go)).toBe('unsupported_field');
  });
});

describe('layer create width_px and height_px; reorder inside a group', () => {
  it('GIMP passes the size; Photoshop refuses it', async () => {
    const g = run(gimpAdapter, 'layer', 'create', gimp, {
      op: 'create',
      name: 'Patch',
      width_px: 200,
      height_px: 100,
    });
    await g.go();
    expect(sent(g.r, 'gimp_layer')[0]).toMatchObject({ op: 'create', width: 200, height: 100 });
    const p = run(photoshopAdapter, 'layer', 'create', ps, { op: 'create', width_px: 200 });
    expect(await refused(p.go)).toBe('unsupported_field');
    expect(p.r.calls).toEqual([]);
  });

  it('GIMP moves a layer inside a group by its name', async () => {
    const r = tree();
    await run(
      gimpAdapter,
      'layer',
      'reorder',
      gimp,
      {
        op: 'reorder',
        layer: 'Patch',
        position: 'inside',
        relative_to: 'Outer',
      },
      r
    ).go();
    expect(sent(r, 'gimp_layer')).toEqual([
      { image: 3, op: 'reorder', layer: 'Patch', position: 0, parent_group: 41 },
    ]);
    const bad = run(
      gimpAdapter,
      'layer',
      'reorder',
      gimp,
      {
        op: 'reorder',
        layer: 'Patch',
        position: 'inside',
        relative_to: 'Nope',
      },
      tree()
    );
    expect(await refused(bad.go)).toBe('bad_input');
  });

  it('old gimp_layer create converts with its size', () => {
    expect(
      convertCall('gimp_layer', { image: 3, op: 'create', name: 'P', width: 80, height: 60 })
    ).toMatchObject({ exact: true, args: { op: 'create', width_px: 80, height_px: 60 } });
  });
});

describe('export_photo lossless and bit_depth', () => {
  it('GIMP passes them for their formats and refuses elsewhere; Photoshop refuses', async () => {
    const w = run(gimpAdapter, 'export_photo', 'default', gimp, {
      file_path: 'C:/o/a.webp',
      lossless: true,
    });
    await w.go();
    expect(sent(w.r, 'gimp_export')).toMatchObject([{ lossless: true }]);
    const t = run(gimpAdapter, 'export_photo', 'default', gimp, {
      file_path: 'C:/o/a.tif',
      bit_depth: 16,
    });
    await t.go();
    expect(sent(t.r, 'gimp_export')).toMatchObject([{ bit_depth: 16 }]);
    for (const a of [
      { file_path: 'C:/o/a.jpg', lossless: true },
      { file_path: 'C:/o/a.jpg', bit_depth: 16 },
    ]) {
      expect(await refused(run(gimpAdapter, 'export_photo', 'default', gimp, a).go)).toBe(
        'bad_input'
      );
      expect(await refused(run(photoshopAdapter, 'export_photo', 'default', ps, a).go)).toBe(
        'unsupported_field'
      );
    }
  });

  it('old calls convert, leaving them off the formats that ignored them', () => {
    expect(
      convertCall('gimp_export', { image: 3, file_path: 'C:/o/a.webp', lossless: true })
    ).toMatchObject({ exact: true, args: { lossless: true } });
    expect(
      convertCall('gimp_export', { image: 3, file_path: 'C:/o/a.png', bit_depth: 16 })
    ).toMatchObject({ exact: true, args: { bit_depth: 16 } });
    const c = convertCall('gimp_export', { image: 3, file_path: 'C:/o/a.jpg', bit_depth: 16 });
    expect(c.exact && c.args).not.toHaveProperty('bit_depth');
  });
});

describe('gradient_map reverse and dither', () => {
  it('Photoshop passes them to the adjustment layer', async () => {
    const x = run(photoshopAdapter, 'add_adjustment', 'gradient_map', ps, {
      type: 'gradient_map',
      stops: [
        { color: '#000000', at: 0 },
        { color: '#ffffff', at: 100 },
      ],
      reverse: true,
      dither: true,
    });
    await x.go();
    expect(sent(x.r, 'ps_add_adjustment_layer')[0]).toMatchObject({
      type: 'gradient_map',
      gm_reverse: true,
      gm_dither: true,
    });
  });

  it('a re-tune reads and writes them', () => {
    const c = PS_ADJUSTMENT_CODECS.gradientMapClass;
    const s = { reverse: { t: 'b' as const, v: false }, dither: { t: 'b' as const, v: false } };
    expect(c.read(c.apply(s, { reverse: true }))).toMatchObject({ reverse: true, dither: false });
  });

  it('old calls convert', () => {
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'gradient_map',
        gm_preset: 'sepia',
        gm_dither: true,
      })
    ).toMatchObject({ exact: true, args: { preset: 'sepia', dither: true } });
  });
});

describe('gimp black_level', () => {
  it('converts to the exposure offset the verb maps back to it', () => {
    const c = convertCall('gimp_add_adjustment', {
      image: 3,
      type: 'exposure',
      exposure: 1,
      black_level: -0.05,
    });
    expect(c).toMatchObject({ exact: true, args: { type: 'exposure', exposure: 1, offset: 0.1 } });
    expect(
      convertCall('gimp_add_adjustment', { image: 3, type: 'levels', black_level: 0.01 }).exact
    ).toBe(false);
  });
});

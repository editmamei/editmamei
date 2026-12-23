/**
 * Core settings restored on the verbs: layer_mask fade form, layer blend_space and fill_opacity,
 * export tiff_compression, preview quality and annotations, and select's anti_alias,
 * sample_all_layers, brightness limits and focus settings. Each: the field, every editor's
 * binding, the refusal, and the old call's conversion.
 */
import { describe, expect, it } from 'vitest';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { describeGimpLayer } from '@editmamei/verbs/families/core/gimp-read.ts';
import {
  exportPhoto,
  layer,
  layerMask,
  preview,
  select,
} from '@editmamei/verbs/families/core/spec.ts';
import { VerbError, type DocRef, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';

const ps = { editor: 'photoshop' as const, id: '7' };
const gimp = { editor: 'gimp' as const, id: '3' };
const pc = { editor: 'photocraft' as const, id: '0' };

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

const sent = (r: ReturnType<typeof recorder>, tool: string) =>
  r.calls.filter((c) => c.tool === tool).map((c) => c.args);

describe('layer_mask gradient fade form', () => {
  const prepare = (a: Record<string, unknown>) => layerMask.prepare!('gradient', a);

  it('takes from and to, or the fade form, never both or half of the first', async () => {
    expect(() =>
      checkVerbArgs(layerMask, 'gradient', {
        op: 'gradient',
        fade_to: 'top',
        fade_start: 0.25,
        fade_end: 0.75,
        fade_extent: 'canvas',
      })
    ).not.toThrow();
    expect(() => checkVerbArgs(layerMask, 'gradient', { op: 'gradient' })).not.toThrow();
    expect(await refused(() => prepare({ from: [0, 0], to: [0, 9], fade_to: 'top' }))).toBe(
      'bad_input'
    );
    expect(await refused(() => prepare({ from: [0, 0] }))).toBe('bad_input');
    expect(await refused(() => prepare({ fade_extent: 'canvas' }))).toBe('not refused');
    expect(() =>
      checkVerbArgs(layerMask, 'gradient', { op: 'gradient', fade_extent: 'page' })
    ).toThrow(VerbError);
  });

  it('Photoshop passes the fade form to ps_layer_mask in its own terms', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'layer_mask', 'gradient').run(
      { op: 'gradient', fade_to: 'top', fade_start: 0.2, fade_end: 0.8, fade_extent: 'canvas' },
      r.ctx(ps)
    );
    expect(sent(r, 'ps_layer_mask')).toEqual([
      { op: 'gradient', fade_to: 'top', start: 0.2, end: 0.8, extent: 'canvas' },
    ]);
    const bare = recorder();
    await bind(photoshopAdapter, 'layer_mask', 'gradient').run({ op: 'gradient' }, bare.ctx(ps));
    expect(sent(bare, 'ps_layer_mask')).toEqual([{ op: 'gradient' }]);
  });

  it('GIMP refuses the fade form and a gradient without points', async () => {
    const r = recorder();
    const run = (a: Record<string, unknown>) =>
      bind(gimpAdapter, 'layer_mask', 'gradient').run({ op: 'gradient', ...a }, r.ctx(gimp));
    expect(await refused(() => run({ fade_to: 'bottom', fade_extent: 'layer' }))).toBe(
      'unsupported_field'
    );
    expect(await refused(() => run({}))).toBe('bad_input');
    expect(r.calls).toEqual([]);
  });

  it('GIMP starts its ramp unselected, so to goes first: shown at from, hidden at to', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'layer_mask', 'gradient').run(
      { op: 'gradient', layer: 'Glow', from: [300, 500], to: [1200, 500] },
      r.ctx(gimp)
    );
    expect(sent(r, 'gimp_select')[0]).toMatchObject({
      mode: 'gradient_linear',
      x1: 1200,
      y1: 500,
      x2: 300,
      y2: 500,
    });
  });

  it('old calls convert, each field under its verb name', () => {
    expect(
      convertCall('ps_layer_mask', {
        op: 'gradient',
        fade_to: 'left',
        start: 0.1,
        end: 0.9,
        extent: 'canvas',
      })
    ).toMatchObject({
      exact: true,
      verb: 'layer_mask',
      args: {
        op: 'gradient',
        fade_to: 'left',
        fade_start: 0.1,
        fade_end: 0.9,
        fade_extent: 'canvas',
      },
    });
    expect(convertCall('ps_layer_mask', { op: 'gradient' })).toMatchObject({
      exact: true,
      args: { op: 'gradient' },
    });
    expect(convertCall('ps_layer_mask', { op: 'apply' })).toMatchObject({
      exact: true,
      args: { op: 'apply' },
    });
  });
});

describe('layer set: fill_opacity and blend_space', () => {
  it('Photoshop sets fill with opacity in one call, and refuses blend_space', async () => {
    const r = recorder();
    const run = (a: Record<string, unknown>) =>
      bind(photoshopAdapter, 'layer', 'set').run({ op: 'set', layer: 'Glow', ...a }, r.ctx(ps));
    await run({ fill_opacity: 40 });
    await run({ opacity: 80, fill_opacity: 0 });
    expect(sent(r, 'ps_set_layer')).toEqual([
      { property: 'opacity', fill_percent: 40, layer_name: 'Glow' },
      { property: 'opacity', opacity: 80, fill_percent: 0, layer_name: 'Glow' },
    ]);
    expect(await refused(() => run({ blend_space: 'linear' }))).toBe('unsupported_field');
  });

  it('GIMP passes blend_space with the mode, and refuses fill_opacity', async () => {
    const r = recorder();
    const run = (a: Record<string, unknown>) =>
      bind(gimpAdapter, 'layer', 'set').run({ op: 'set', layer: 'Glow', ...a }, r.ctx(gimp));
    await run({ blend_mode: 'multiply', blend_space: 'perceptual' });
    expect(sent(r, 'gimp_layer')).toEqual([
      { image: 3, op: 'set', layer: 'Glow', mode: 'multiply', blend_space: 'perceptual' },
    ]);
    expect(await refused(() => run({ fill_opacity: 50 }))).toBe('unsupported_field');
    expect(() => checkVerbArgs(layer, 'set', { op: 'set', blend_space: 'srgb' })).toThrow(
      VerbError
    );
    expect(() => checkVerbArgs(layer, 'create', { op: 'create', blend_space: 'linear' })).toThrow(
      VerbError
    );
  });

  it('old calls convert', () => {
    expect(
      convertCall('ps_set_layer', { property: 'opacity', layer_name: 'Glow', fill_percent: 30 })
    ).toMatchObject({ exact: true, args: { op: 'set', layer: 'Glow', fill_opacity: 30 } });
    expect(
      convertCall('ps_set_layer', { property: 'opacity', opacity: 70, fill_percent: 30 })
    ).toMatchObject({ exact: true, args: { op: 'set', opacity: 70, fill_opacity: 30 } });
    expect(convertCall('ps_set_layer', { property: 'opacity' }).exact).toBe(false);
    expect(
      convertCall('gimp_layer', { image: 3, op: 'set', layer: 'Glow', blend_space: 'linear' })
    ).toMatchObject({
      exact: true,
      args: { document: 'gimp:3', op: 'set', layer: 'Glow', blend_space: 'linear' },
    });
    expect(
      convertCall('gimp_layer', { image: 3, op: 'set', mode: 'burn', blend_space: 'auto' })
    ).toMatchObject({ exact: true, args: { blend_mode: 'color_burn', blend_space: 'auto' } });
  });

  it('inspect reads a GIMP text layer the way it reads a Photoshop one', () => {
    const node = {
      name: 'Title',
      layer_id: 4,
      mode: 'normal',
      opacity: 100,
      is_text_layer: true,
      text: 'Hello',
      text_length: 5,
      text_truncated: false,
      has_markup: false,
      font: 'Segoe UI',
      font_size: 36,
      color: { red: 255, green: 128, blue: 0 },
      alignment: 'CENTER',
    };
    expect(describeGimpLayer(node, [], 300).text).toEqual({
      text: 'Hello',
      font: 'Segoe UI',
      size_px: 150,
      color: '#ff8000',
      align: 'center',
    });
    expect(describeGimpLayer(node, []).text).toMatchObject({ size_px: 36 });
    expect(describeGimpLayer({ ...node, text: '', has_markup: true }, [], 72).text).toMatchObject({
      text: '',
      has_markup: true,
    });
    expect(describeGimpLayer({ ...node, is_text_layer: false }, []).text).toBeUndefined();
  });

  it('inspect reads a GIMP layer blend_space back', () => {
    const d = describeGimpLayer(
      { name: 'Glow', layer_id: 1, mode: 'multiply', blend_space: 'perceptual', opacity: 100 },
      []
    );
    expect(d.blend_space).toBe('perceptual');
  });
});

describe('export_photo tiff_compression', () => {
  const run = (a: EditorAdapter, doc: DocRef, args: Record<string, unknown>) => {
    const r = recorder();
    return { r, p: () => bind(a, 'export_photo', 'default').run(args, r.ctx(doc)) };
  };

  it('GIMP passes it for .tif and refuses it for another format', async () => {
    const { r, p } = run(gimpAdapter, gimp, {
      file_path: 'C:/out/a.tif',
      tiff_compression: 'lzw',
    });
    await p();
    expect(sent(r, 'gimp_export')).toEqual([
      { image: 3, file_path: 'C:/out/a.tif', tiff_compression: 'lzw' },
    ]);
    expect(
      await refused(
        run(gimpAdapter, gimp, { file_path: 'C:/out/a.png', tiff_compression: 'lzw' }).p
      )
    ).toBe('bad_input');
    expect(
      await refused(
        run(gimpAdapter, gimp, { file_path: 'C:/out/a.xcf', tiff_compression: 'lzw' }).p
      )
    ).toBe('unsupported_field');
  });

  it('Photoshop refuses it, and PhotoCraft for another format or a scheme it lacks', async () => {
    const args = { file_path: 'C:/out/a.jpg', tiff_compression: 'lzw' };
    expect(await refused(run(photoshopAdapter, ps, args).p)).toBe('unsupported_field');
    expect(await refused(run(photocraftAdapter, pc, args).p)).toBe('bad_input');
    const jpeg = { file_path: 'C:/out/a.tif', tiff_compression: 'jpeg' };
    expect(await refused(run(photocraftAdapter, pc, jpeg).p)).toBe('unsupported_field');
    expect(() =>
      checkVerbArgs(exportPhoto, 'default', { file_path: 'C:/a.tif', tiff_compression: 'zip' })
    ).toThrow(VerbError);
  });

  it('old gimp_export calls convert, leaving it off outside .tif where it was ignored', () => {
    expect(
      convertCall('gimp_export', {
        image: 3,
        file_path: 'C:/o/a.tiff',
        tiff_compression: 'packbits',
      })
    ).toMatchObject({
      exact: true,
      args: { document: 'gimp:3', file_path: 'C:/o/a.tiff', tiff_compression: 'packbits' },
    });
    const png = convertCall('gimp_export', {
      image: 3,
      file_path: 'C:/o/a.png',
      tiff_compression: 'lzw',
    });
    expect(png).toMatchObject({ exact: true });
    expect(png.exact && png.args).not.toHaveProperty('tiff_compression');
  });
});

describe('preview quality and annotations', () => {
  it('Photoshop maps quality onto its 1-12 scale and passes annotations on', async () => {
    const r = recorder();
    const annotations = [{ type: 'guide', orientation: 'vertical', canvas_pct: 0.5 }];
    const run = (a: Record<string, unknown>) =>
      bind(photoshopAdapter, 'preview', 'default').run(a, r.ctx(ps));
    await run({ quality: 50, annotations });
    await run({ quality: 1 });
    await run({ quality: 100 });
    await run({});
    expect(sent(r, 'ps_get_preview')).toEqual([
      { quality: 6, annotations },
      { quality: 1 },
      { quality: 12 },
      {},
    ]);
  });

  it('GIMP refuses both, PhotoCraft the annotations', async () => {
    for (const a of [{ quality: 50 }, { annotations: [{ type: 'selection' }] }]) {
      const r = recorder();
      expect(await refused(() => bind(gimpAdapter, 'preview', 'default').run(a, r.ctx(gimp)))).toBe(
        'unsupported_field'
      );
      expect(r.calls).toEqual([]);
    }
    const marks = { annotations: [{ type: 'selection' }] };
    expect(
      await refused(() =>
        bind(photocraftAdapter, 'preview', 'default').run(marks, recorder().ctx(pc))
      )
    ).toBe('unsupported_field');
  });

  it('checks the range and the annotation type', () => {
    expect(() => checkVerbArgs(preview, 'default', { quality: 0 })).toThrow(VerbError);
    expect(() => checkVerbArgs(preview, 'default', { annotations: [{ type: 'arrow' }] })).toThrow(
      VerbError
    );
    expect(() =>
      checkVerbArgs(preview, 'default', { annotations: [{ type: 'rectangle', layer: 'Logo' }] })
    ).not.toThrow();
  });

  it('old calls convert, every old quality coming back as itself', () => {
    const annotations = [{ type: 'point', x: 10, y: 20 }];
    expect(convertCall('ps_get_preview', { quality: 12, annotations })).toMatchObject({
      exact: true,
      verb: 'preview',
      args: { quality: 100, annotations },
    });
    const r = recorder();
    for (let q = 1; q <= 12; q++) {
      const c = convertCall('ps_get_preview', { quality: q });
      expect(c.exact && c.args.quality, `quality ${q}`).toBeTypeOf('number');
      void bind(photoshopAdapter, 'preview', 'default').run(
        { quality: c.exact ? c.args.quality : 0 },
        r.ctx(ps)
      );
    }
    expect(sent(r, 'ps_get_preview').map((a) => a.quality)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1)
    );
  });
});

describe('select settings', () => {
  const op = (mode: string, a: Record<string, unknown>) => ({ mode, ...a });

  it('Photoshop passes anti_alias, sample_all_layers, the limits and the focus settings', async () => {
    const r = recorder();
    const run = (mode: string, a: Record<string, unknown>) =>
      bind(photoshopAdapter, 'select', mode).run(op(mode, a), r.ctx(ps));
    await run('ellipse', { region: { x: 0, y: 0, width: 10, height: 10 }, anti_alias: false });
    await run('polygon', {
      points: [
        [0, 0],
        [9, 0],
        [9, 9],
      ],
      anti_alias: false,
    });
    await run('magic_wand', { point: [5, 5], anti_alias: false, sample_all_layers: true });
    await run('luminance_range', { range: 'midtones', lower_limit: 90, upper_limit: 160 });
    await run('focus_area', { in_focus_px: 6.5, soft_edge: true });
    const [ellipse, polygon, wand, lum, focus] = sent(r, 'ps_select');
    expect(ellipse).toMatchObject({ mode: 'ellipse', anti_alias: false });
    expect(polygon).toMatchObject({ mode: 'polygon', anti_alias: false });
    expect(wand).toMatchObject({ mode: 'magic_wand', anti_alias: false, sample_all_layers: true });
    expect(lum).toMatchObject({
      mode: 'luminance_range',
      luminance: 'midtones',
      lower_limit: 90,
      upper_limit: 160,
    });
    expect(focus).toMatchObject({ mode: 'focus_area', in_focus_radius: 6.5, soft_mask: true });
  });

  it('GIMP maps sample_all_layers to sample_merged and refuses anti_alias', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'select', 'magic_wand').run(
      op('magic_wand', { point: [5, 5], sample_all_layers: false }),
      r.ctx(gimp)
    );
    expect(sent(r, 'gimp_select')[0]).toMatchObject({ mode: 'magic_wand', sample_merged: false });
    expect(
      await refused(
        bind(gimpAdapter, 'select', 'ellipse').run(
          op('ellipse', { region: { x: 0, y: 0, width: 10, height: 10 }, anti_alias: true }),
          r.ctx(gimp)
        )
      )
    ).toBe('unsupported_field');
  });

  it('is checked per mode', () => {
    expect(() =>
      checkVerbArgs(select, 'rectangle', { mode: 'rectangle', anti_alias: false })
    ).toThrow(VerbError);
    expect(() =>
      checkVerbArgs(select, 'luminance_range', {
        mode: 'luminance_range',
        range: 'shadows',
        lower_limit: 300,
      })
    ).toThrow(VerbError);
    expect(() =>
      checkVerbArgs(select, 'magic_wand', {
        mode: 'magic_wand',
        point: [1, 1],
        sample_all_layers: true,
      })
    ).not.toThrow();
  });

  it('old calls convert, each setting under its verb name', () => {
    expect(
      convertCall('ps_select', {
        mode: 'ellipse',
        left: 0,
        top: 0,
        right: 10,
        bottom: 10,
        anti_alias: false,
      })
    ).toMatchObject({ exact: true, args: { mode: 'ellipse', anti_alias: false } });
    expect(
      convertCall('ps_select', {
        mode: 'magic_wand',
        x: 3,
        y: 4,
        sample_all_layers: true,
        anti_alias: false,
      })
    ).toMatchObject({
      exact: true,
      args: { point: [3, 4], sample_all_layers: true, anti_alias: false },
    });
    expect(
      convertCall('ps_select', {
        mode: 'luminance_range',
        luminance: 'highlights',
        lower_limit: 200,
      })
    ).toMatchObject({ exact: true, args: { range: 'highlights', lower_limit: 200 } });
    expect(
      convertCall('ps_select', { mode: 'focus_area', in_focus_radius: 5, soft_mask: true })
    ).toMatchObject({ exact: true, args: { mode: 'focus_area', in_focus_px: 5, soft_edge: true } });
    // A rectangle never took anti_alias.
    expect(
      convertCall('ps_select', {
        mode: 'rectangle',
        left: 0,
        top: 0,
        right: 10,
        bottom: 10,
        anti_alias: false,
      }).exact
    ).toBe(false);
  });
});

/**
 * Core settings, second batch: open suppress_dialogs and bit_depth 32, close overwrite, metadata
 * sections, PNG compression, PSD options, flatten discard_hidden and levels points. Each: the
 * binding per editor, the refusal, and the old call's conversion.
 */
import { describe, expect, it } from 'vitest';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { exportPhoto, inspect, openPhoto } from '@editmamei/verbs/families/core/spec.ts';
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

const run = (a: EditorAdapter, verb: string, op: string, doc: DocRef | undefined, args: object) => {
  const r = recorder({
    ps_document: () => ({
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { documents: [] },
    }),
  });
  return { r, go: () => bind(a, verb, op).run(args as Record<string, unknown>, r.ctx(doc)) };
};

describe('open_photo', () => {
  it('Photoshop passes suppress_dialogs and refuses 32 bits', async () => {
    const { r, go } = run(photoshopAdapter, 'open_photo', 'default', undefined, {
      file_path: 'C:/p/a.cr3',
      bit_depth: 16,
      suppress_dialogs: false,
    });
    await go();
    expect(sent(r, 'ps_open_document')).toEqual([
      { file_path: 'C:/p/a.cr3', bit_depth: 16, suppress_dialogs: false },
    ]);
    const big = run(photoshopAdapter, 'open_photo', 'default', undefined, {
      file_path: 'C:/p/a.cr3',
      bit_depth: 32,
    });
    expect(await refused(big.go)).toBe('unsupported_field');
    expect(big.r.calls).toEqual([]);
  });

  it('GIMP maps bit_depth 16 and 32 to its precision, and refuses suppress_dialogs', async () => {
    for (const depth of [16, 32]) {
      const { r, go } = run(gimpAdapter, 'open_photo', 'default', undefined, {
        file_path: 'C:/p/a.jpg',
        bit_depth: depth,
      });
      await go();
      expect(sent(r, 'gimp_open_document')).toEqual([
        { file_path: 'C:/p/a.jpg', precision: String(depth) },
      ]);
    }
    const bad = run(gimpAdapter, 'open_photo', 'default', undefined, {
      file_path: 'C:/p/a.jpg',
      suppress_dialogs: true,
    });
    expect(await refused(bad.go)).toBe('unsupported_field');
    const pcr = run(photocraftAdapter, 'open_photo', 'default', undefined, {
      file_path: 'C:/p/a.jpg',
      suppress_dialogs: true,
    });
    expect(await refused(pcr.go)).toBe('unsupported_field');
    expect(() =>
      checkVerbArgs(openPhoto, 'default', { file_path: 'C:/a.jpg', bit_depth: 64 })
    ).toThrow(VerbError);
  });

  it('old calls convert', () => {
    expect(
      convertCall('ps_open_document', { file_path: 'C:/p/a.cr3', suppress_dialogs: false })
    ).toMatchObject({
      exact: true,
      args: { file_path: 'C:/p/a.cr3', editor: 'photoshop', suppress_dialogs: false },
    });
    expect(
      convertCall('gimp_open_document', { file_path: 'C:/p/a.jpg', precision: '32' })
    ).toMatchObject({
      exact: true,
      args: { bit_depth: 32 },
    });
    const keep = convertCall('gimp_open_document', { file_path: 'C:/p/a.jpg', precision: 'keep' });
    expect(keep.exact && keep.args).not.toHaveProperty('bit_depth');
  });
});

describe('close_photo overwrite', () => {
  it('Photoshop passes it with save, GIMP and PhotoCraft refuse it', async () => {
    const a = run(photoshopAdapter, 'close_photo', 'default', ps, { save: true, overwrite: true });
    await a.go();
    expect(sent(a.r, 'ps_close_document')).toEqual([{ id: 7, save: true, overwrite: true }]);
    for (const [ad, doc] of [
      [gimpAdapter, gimp],
      [photocraftAdapter, pc],
    ] as const) {
      const x = run(ad, 'close_photo', 'default', doc, { overwrite: true });
      expect(await refused(x.go)).toBe('unsupported_field');
    }
  });

  it('old calls convert, but a document named by name is kept', () => {
    expect(convertCall('ps_close_document', { id: 4, save: true, overwrite: true })).toMatchObject({
      exact: true,
      args: { document: 'ps:4', save: true, overwrite: true },
    });
    expect(convertCall('ps_close_document', { name: 'a.psd' }).exact).toBe(false);
  });
});

describe('inspect metadata sections', () => {
  it('Photoshop passes sections on', async () => {
    const a = run(photoshopAdapter, 'inspect', 'metadata', ps, {
      what: 'metadata',
      sections: ['context'],
    });
    await a.go();
    expect(sent(a.r, 'ps_inspect')).toEqual([{ what: 'metadata', sections: ['context'] }]);
    expect(() =>
      checkVerbArgs(inspect, 'metadata', { what: 'metadata', sections: ['exif'] })
    ).toThrow(VerbError);
    expect(() => checkVerbArgs(inspect, 'layers', { what: 'layers', sections: ['gps'] })).toThrow(
      VerbError
    );
  });

  it('old calls convert, document alone still being the document read', () => {
    expect(
      convertCall('ps_inspect', { what: 'metadata', sections: ['gps', 'camera'] })
    ).toMatchObject({
      exact: true,
      args: { what: 'metadata', sections: ['gps', 'camera'] },
    });
    expect(convertCall('ps_inspect', { what: 'metadata' })).toMatchObject({
      exact: true,
      args: { what: 'metadata' },
    });
    expect(convertCall('ps_inspect', { what: 'metadata', sections: ['document'] })).toMatchObject({
      args: { what: 'document' },
    });
    expect(convertCall('ps_inspect', { what: 'layer_tree' })).toMatchObject({
      args: { what: 'layers' },
    });
  });
});

describe('export_photo png_compression and psd options', () => {
  it('PNG compression: Photoshop and GIMP pass it, elsewhere it is refused', async () => {
    const p = run(photoshopAdapter, 'export_photo', 'default', ps, {
      file_path: 'C:/o/a.png',
      png_compression: 2,
    });
    await p.go();
    expect(sent(p.r, 'ps_export')).toMatchObject([{ format: 'png', compression: 2 }]);
    const g = run(gimpAdapter, 'export_photo', 'default', gimp, {
      file_path: 'C:/o/a.png',
      png_compression: 9,
    });
    await g.go();
    expect(sent(g.r, 'gimp_export')).toMatchObject([{ png_compression: 9 }]);
    for (const [ad, doc] of [
      [photoshopAdapter, ps],
      [gimpAdapter, gimp],
    ] as const) {
      const x = run(ad, 'export_photo', 'default', doc, {
        file_path: 'C:/o/a.jpg',
        png_compression: 2,
      });
      expect(await refused(x.go), ad.editor).not.toBe('not refused');
    }
    const c = run(photocraftAdapter, 'export_photo', 'default', pc, {
      file_path: 'C:/o/a.png',
      png_compression: 2,
    });
    expect(await refused(c.go)).toBe('unsupported_field');
    expect(() =>
      checkVerbArgs(exportPhoto, 'default', { file_path: 'C:/a.png', png_compression: 10 })
    ).toThrow(VerbError);
  });

  it('PSD options go to ps_save_psd; other formats and editors refuse them', async () => {
    const p = run(photoshopAdapter, 'export_photo', 'default', ps, {
      file_path: 'C:/o/a.psd',
      maximize_compatibility: false,
      keep_scene_channels: true,
    });
    await p.go();
    expect(sent(p.r, 'ps_save_psd')).toEqual([
      { output_path: 'C:/o/a.psd', maximize_compatibility: false, keep_scene_channels: true },
    ]);
    const jpg = run(photoshopAdapter, 'export_photo', 'default', ps, {
      file_path: 'C:/o/a.jpg',
      keep_scene_channels: true,
    });
    expect(await refused(jpg.go)).toBe('unsupported_field');
    const g = run(gimpAdapter, 'export_photo', 'default', gimp, {
      file_path: 'C:/o/a.psd',
      maximize_compatibility: true,
    });
    expect(await refused(g.go)).toBe('unsupported_field');
  });

  it('old calls convert', () => {
    expect(
      convertCall('ps_export', { format: 'png', output_path: 'C:/o/a.png', compression: 3 })
    ).toMatchObject({ exact: true, args: { file_path: 'C:/o/a.png', png_compression: 3 } });
    expect(
      convertCall('ps_save_psd', {
        output_path: 'C:/o/a.psd',
        maximize_compatibility: false,
        keep_scene_channels: true,
      })
    ).toMatchObject({
      exact: true,
      args: { file_path: 'C:/o/a.psd', maximize_compatibility: false, keep_scene_channels: true },
    });
    expect(
      convertCall('gimp_export', { image: 3, file_path: 'C:/o/a.png', png_compression: 1 })
    ).toMatchObject({ exact: true, args: { png_compression: 1 } });
    const jpg = convertCall('gimp_export', {
      image: 3,
      file_path: 'C:/o/a.jpg',
      png_compression: 1,
    });
    expect(jpg.exact && jpg.args).not.toHaveProperty('png_compression');
  });
});

describe('layer flatten discard_hidden', () => {
  it('GIMP passes it, defaulting to the verb flatten that drops hidden layers', async () => {
    const a = run(gimpAdapter, 'layer', 'flatten', gimp, { op: 'flatten' });
    await a.go();
    const b = run(gimpAdapter, 'layer', 'flatten', gimp, { op: 'flatten', discard_hidden: false });
    await b.go();
    expect(sent(a.r, 'gimp_layer')[0]).toMatchObject({ discard_hidden: true });
    expect(sent(b.r, 'gimp_layer')[0]).toMatchObject({ discard_hidden: false });
  });

  it('Photoshop refuses false, since it always drops hidden layers', async () => {
    const x = run(photoshopAdapter, 'layer', 'flatten', ps, {
      op: 'flatten',
      discard_hidden: false,
    });
    expect(await refused(x.go)).toBe('unsupported_field');
    const y = run(photoshopAdapter, 'layer', 'flatten', ps, {
      op: 'flatten',
      discard_hidden: true,
    });
    await y.go();
    expect(sent(y.r, 'ps_merge')).toEqual([{ mode: 'flatten' }]);
  });

  it('old gimp flatten calls convert with the old default (refuse on hidden)', () => {
    expect(convertCall('gimp_layer', { image: 2, op: 'flatten' })).toMatchObject({
      exact: true,
      args: { op: 'flatten', discard_hidden: false },
    });
    expect(
      convertCall('gimp_layer', { image: 2, op: 'flatten', discard_hidden: true })
    ).toMatchObject({
      args: { discard_hidden: true },
    });
  });
});

describe('levels points', () => {
  it('an old levels call converts, black_point and white_point as in_low and in_high', () => {
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'levels',
        black_point: 12,
        white_point: 240,
        gamma: 1.2,
      })
    ).toMatchObject({
      exact: true,
      args: { type: 'levels', in_low: 12, in_high: 240, gamma: 1.2 },
    });
    expect(convertCall('ps_add_adjustment_layer', { type: 'levels' })).toMatchObject({
      exact: true,
      args: { type: 'levels' },
    });
  });
});

/**
 * Core settings, fifth batch: the round gradient mask (gimp_select's radial ramp) and the old
 * gimp_select call's conversion.
 */
import { describe, expect, it } from 'vitest';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { layerMask } from '@editmamei/verbs/families/core/spec.ts';
import { VerbError, type DocRef, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';

const ps = { editor: 'photoshop' as const, id: '7' };
const gimp = { editor: 'gimp' as const, id: '3' };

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

const run = (a: EditorAdapter, doc: DocRef, args: Record<string, unknown>) => {
  const r = recorder();
  return { r, go: () => bind(a, 'layer_mask', 'gradient').run(args, r.ctx(doc)) };
};
const sent = (r: ReturnType<typeof recorder>, tool: string) =>
  r.calls.filter((c) => c.tool === tool).map((c) => c.args);

describe('layer_mask round gradient', () => {
  it('GIMP draws a radial ramp and makes it the mask', async () => {
    const x = run(gimpAdapter, gimp, {
      op: 'gradient',
      layer: 'Glow',
      center: [400, 300],
      radius_px: 250,
    });
    await x.go();
    expect(sent(x.r, 'gimp_select')[0]).toMatchObject({
      mode: 'gradient_radial',
      cx: 400,
      cy: 300,
      radius: 250,
    });
    expect(sent(x.r, 'gimp_layer_mask')[0]).toMatchObject({
      op: 'create',
      layer: 'Glow',
      source: 'channel',
    });
    const bare = run(gimpAdapter, gimp, { op: 'gradient', radius_px: 100 });
    await bare.go();
    expect(sent(bare.r, 'gimp_select')[0]).not.toHaveProperty('cx');
  });

  it("Photoshop says it isn't available yet, and the forms can't be mixed", async () => {
    const x = run(photoshopAdapter, ps, { op: 'gradient', center: [1, 2], radius_px: 5 });
    expect(await refused(x.go)).toBe('unsupported_field');
    expect(x.r.calls).toEqual([]);
    expect(() =>
      layerMask.prepare!('gradient', { center: [1, 1], from: [0, 0], to: [0, 9] })
    ).toThrow(VerbError);
    expect(() => layerMask.prepare!('gradient', { radius_px: 5, fade_to: 'top' })).toThrow(
      VerbError
    );
  });
});

describe('old gimp_select calls', () => {
  it('shapes convert, the 0-255 threshold becoming the verb scale', () => {
    expect(
      convertCall('gimp_select', {
        image: 3,
        mode: 'rectangle',
        x: 1,
        y: 2,
        width: 30,
        height: 40,
        invert: true,
      })
    ).toMatchObject({
      exact: true,
      args: {
        document: 'gimp:3',
        mode: 'rectangle',
        region: { x: 1, y: 2, width: 30, height: 40 },
        invert: true,
      },
    });
    expect(
      convertCall('gimp_select', {
        image: 3,
        mode: 'magic_wand',
        x: 5,
        y: 6,
        threshold: 40,
        sample_merged: false,
      }).exact
    ).toBe(false);
    expect(convertCall('gimp_select', { image: 3, mode: 'magic_wand', x: 5, y: 6 })).toMatchObject({
      exact: true,
      args: { point: [5, 6], tolerance: 15, sample_all_layers: true },
    });
    const cr = convertCall('gimp_select', {
      image: 3,
      mode: 'color_range',
      color: '#336699',
      threshold: 51,
    });
    expect(cr).toMatchObject({ exact: true, args: { color: '#336699' } });
    expect(cr.exact && Number(cr.args.fuzziness)).toBeCloseTo(40, 5);
    expect(convertCall('gimp_select', { image: 3, mode: 'alpha', layer: 'Logo' })).toMatchObject({
      exact: true,
      args: { mode: 'layer_pixels', layer: 'Logo' },
    });
  });

  it('a named channel, a copy or a gradient stays an old call', () => {
    for (const a of [
      { mode: 'all', name: 'Sky' },
      { mode: 'channel', source: 'Sky' },
      { mode: 'gradient_linear', x1: 0, y1: 0, x2: 10, y2: 0 },
      { mode: 'color_range', x: 3, y: 4 },
    ]) {
      expect(convertCall('gimp_select', { image: 3, ...a }).exact, JSON.stringify(a)).toBe(false);
    }
  });
});

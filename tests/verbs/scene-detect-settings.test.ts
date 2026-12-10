/**
 * find_objects thresholds and size, read_scene size and refresh, replace_sky's label, and the
 * relight ledger home: the binding, the refusal, and the old call's conversion.
 */
import { describe, expect, it } from 'vitest';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { findObjects } from '@editmamei/verbs/families/retouch/spec.ts';
import { readScene, replaceSky } from '@editmamei/verbs/families/scene/spec.ts';
import { VerbError, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';

const ps = { editor: 'photoshop' as const, id: '7' };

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

describe('find_objects thresholds and size', () => {
  const run = (a: Record<string, unknown>) => {
    const r = recorder({
      ps_detect: () => ({
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { faces: [], objects: [] },
      }),
    });
    return { r, go: () => bind(photoshopAdapter, 'find_objects', 'default').run(a, r.ctx(ps)) };
  };

  it('Photoshop sends each kind its own threshold and the size', async () => {
    const x = run({ min_face_confidence: 0.5, min_object_confidence: 0.2, max_px: 2048 });
    await x.go();
    expect(sent(x.r, 'ps_detect')).toEqual([
      { target: 'both', face_threshold: 0.5, object_threshold: 0.2, max_dimension: 2048 },
    ]);
  });

  it('refuses a mix of one confidence and the two, and a threshold for a kind it skips', async () => {
    expect(await refused(run({ min_confidence: 0.5, min_face_confidence: 0.6 }).go)).toBe(
      'bad_input'
    );
    expect(await refused(run({ kind: 'objects', min_face_confidence: 0.6 }).go)).toBe('bad_input');
    expect(await refused(run({ kind: 'faces', min_object_confidence: 0.6 }).go)).toBe('bad_input');
    expect(() => checkVerbArgs(findObjects, 'default', { max_px: 100 })).toThrow(VerbError);
  });

  it('old calls convert', () => {
    expect(
      convertCall('ps_detect', { face_threshold: 0.5, object_threshold: 0.2, max_dimension: 2048 })
    ).toMatchObject({
      exact: true,
      args: { min_face_confidence: 0.5, min_object_confidence: 0.2, max_px: 2048 },
    });
    expect(convertCall('ps_detect', { face_threshold: 0.5, object_threshold: 0.5 })).toMatchObject({
      exact: true,
      args: { min_confidence: 0.5 },
    });
    expect(
      convertCall('ps_detect', { target: 'faces', face_threshold: 0.3, object_threshold: 0.9 })
    ).toMatchObject({ exact: true, args: { kind: 'faces', min_confidence: 0.3 } });
  });
});

describe('read_scene max_px and refresh', () => {
  it('Photoshop passes them to the old tool, which measures and returns', async () => {
    const r = recorder({
      ps_read_scene: () => ({
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { subjects: [], faces: [], horizon: {}, tonal_zones: {} },
      }),
    });
    await bind(photoshopAdapter, 'read_scene', 'default').run(
      { max_px: 512, refresh: true },
      r.ctx(ps)
    );
    expect(sent(r, 'ps_read_scene')).toEqual([{ max_dimension: 512, refresh: true }]);
    expect(() => checkVerbArgs(readScene, 'default', { max_px: 5000 })).toThrow(VerbError);
  });

  it('old calls convert, but the region menu and its context stay old calls', () => {
    expect(
      convertCall('ps_read_scene', { max_dimension: 2048, refresh: true, annotate: true })
    ).toMatchObject({
      exact: true,
      args: { max_px: 2048, refresh: true, show_boxes: true },
    });
    expect(convertCall('ps_read_scene', { save_regions: true }).exact).toBe(false);
    expect(
      convertCall('ps_read_scene', { composition_context: { profile: 'big_sky' } }).exact
    ).toBe(false);
  });
});

describe('replace_sky sky_name', () => {
  it('Photoshop passes it as the label; the old call converts', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'replace_sky', 'replace').run(
      { op: 'replace', sky: 'Blue Sky 002', sky_name: 'Mine' },
      r.ctx(ps)
    );
    expect(sent(r, 'ps_replace_sky')[0]).toMatchObject({ sky: 'Blue Sky 002', sky_name: 'Mine' });
    expect(() =>
      checkVerbArgs(replaceSky, 'list_skies', { op: 'list_skies', sky_name: 'x' })
    ).toThrow(VerbError);
    expect(convertCall('ps_replace_sky', { sky: 'Blue Sky 002', sky_name: 'Mine' })).toMatchObject({
      exact: true,
      args: { op: 'replace', sky: 'Blue Sky 002', sky_name: 'Mine' },
    });
  });
});

describe('relight original_lighting', () => {
  it('converts to original_light_pct', () => {
    expect(
      convertCall('ps_relight', { lights: [{ left_right: 20 }], original_lighting: 60 })
    ).toMatchObject({
      exact: true,
      args: { op: 'render', original_light_pct: 60 },
    });
  });
});

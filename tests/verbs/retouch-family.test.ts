/**
 * The retouch family's translations: retouch and find_objects onto Photoshop's and GIMP's tools,
 * the selection rule in each editor, and old calls converted or refused.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { gimpAdapter, resetGimpSelections } from '@editmamei/verbs/adapters/gimp.ts';
import { setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { oldCall } from '@editmamei/verbs/legacy.ts';
import { schemaProblems, type Schema } from '@editmamei/verbs/schema-check.ts';
import {
  AREA_CHANNEL,
  areaScript,
  AS_PIXELS,
  placeScript,
  spotsScript,
  boxOf,
  RESTORE_AREA,
  strokePath,
} from '@editmamei/verbs/families/retouch/photoshop.ts';
import { findObjects, retouch } from '@editmamei/verbs/families/retouch/spec.ts';
import { VerbError, type BindContext, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';
import { realSpecs } from './real-specs.ts';

const SPECS = realSpecs();
const ps = { editor: 'photoshop' as const, id: '7' };
const gimp = { editor: 'gimp' as const, id: '3' };

function bind(a: EditorAdapter, verb: string, op: string) {
  const b = a.bindings[verb]?.[op];
  if (!b) throw new Error(`no binding ${a.editor} ${verb} ${op}`);
  return b;
}

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'not refused';
}

/** A context whose scripts answer `reply`. */
function scripted(reply: unknown, base = recorder()): BindContext {
  return { ...base.ctx(ps), executeScript: async () => reply };
}

const problems = (tool: string, args: Record<string, unknown>) =>
  schemaProblems(args, SPECS.get(tool)!.inputSchema as Schema, tool);

describe('retouch in Photoshop', () => {
  it('makes the region the selection, cut to the one already there, then fills it', async () => {
    const r = recorder({
      ps_retouch: () => ({ content: [], structuredContent: { target_layer_name: 'Fill (Bg)' } }),
    });
    const res = await bind(photoshopAdapter, 'retouch', 'fill').run(
      { op: 'fill', layer: 'Bg', region: { x: 10, y: 20, width: 30, height: 40 }, mirror: true },
      r.ctx(ps)
    );
    expect(r.calls.map((c) => c.tool)).toEqual(['ps_select_layer', 'ps_retouch']);
    // Which layer to paint, the area, then the selection put back as it was.
    expect(r.scripts).toHaveLength(3);
    expect(r.scripts[0]).toBe(placeScript(false));
    expect(r.scripts[2]).toBe(RESTORE_AREA);
    expect(r.calls[1].args).toEqual({ method: 'content_aware_fill', mirror: true });
    expect(res.structuredContent).toMatchObject({ layer: 'Fill (Bg)' });
  });

  it('puts the selection back when the repair throws, and saves an earlier one first', async () => {
    const r = recorder({
      ps_retouch: () => {
        throw new Error('boom');
      },
    });
    await expect(
      bind(photoshopAdapter, 'retouch', 'patch').run(
        { op: 'patch', region: { x: 1, y: 2, width: 3, height: 4 }, offset_px: [5, 0] },
        r.ctx(ps)
      )
    ).rejects.toThrow('boom');
    expect(r.scripts[r.scripts.length - 1]).toBe(RESTORE_AREA);
    const s = areaScript({ x: 1, y: 2, width: 3, height: 4 });
    expect(s).toContain(`__ach.name='${AREA_CHANNEL}';__d.selection.store(__ach)`);
    expect(RESTORE_AREA).toContain('selection.load(__ach);__ach.remove()');
    expect(RESTORE_AREA).toContain('selection.deselect()');
  });

  it('intersects with an existing selection, and refuses when nothing is left', async () => {
    const s = areaScript({ x: 10, y: 20, width: 30, height: 40 });
    expect(s).toContain("c(had?'IntW':'setd')");
    expect(s).toContain("c('Rght'),c('#Pxl'),40");
    expect(s).toContain("c('Btom'),c('#Pxl'),60");
    const r = recorder();
    const code = await refused(
      bind(photoshopAdapter, 'retouch', 'fill').run(
        { op: 'fill', region: { x: 0, y: 0, width: 5, height: 5 } },
        scripted({ selected: false, confined: true }, r)
      )
    );
    expect(code).toBe('bad_input');
    expect(r.calls).toEqual([]);
  });

  it('uses the selection as it is when region is left out', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'retouch', 'move').run(
      { op: 'move', offset_px: [240, -10], structure: 3, color_amount: 7, in_place: true },
      r.ctx(ps)
    );
    // Nothing about an area: only whether the layer can be painted in place.
    expect(r.scripts).toEqual([placeScript(true)]);
    expect(r.calls[0]).toEqual({
      tool: 'ps_retouch',
      args: {
        method: 'content_aware_move',
        offset_x: 240,
        offset_y: -10,
        patch_structure: 3,
        patch_color: 7,
        apply_to_active_layer: true,
      },
    });
    expect(problems('ps_retouch', r.calls[0].args)).toEqual([]);
  });

  it('paints a copy of a smart object, which in place would turn into pixels', async () => {
    const smart = { smart: 'Car' };
    for (const [op, args] of [
      ['fill', {}],
      ['heal', { points: [[5, 5]], offset_px: [10, 0] }],
    ] as const) {
      const r = recorder();
      const res = await bind(photoshopAdapter, 'retouch', op).run(
        { op, ...args, in_place: true },
        scripted(smart, r)
      );
      // The brushes paint pixels only, so theirs is a copy made of pixels beforehand.
      const copied = r.calls.some((c) => c.tool === 'ps_duplicate_layer');
      expect(copied).toBe(op === 'heal');
      expect(r.calls.at(-1)!.args).toMatchObject({ apply_to_active_layer: copied });
      expect(JSON.stringify(res.content)).toMatch(/Car.*is a smart object.*under the copy/);
    }
  });

  it('adds a repair to the copy the last one made, which covers the layer', async () => {
    for (const [op, args] of [
      ['fill', {}],
      ['heal', { points: [[5, 5]], offset_px: [10, 0] }],
      ['spot_heal', { spots: [{ x: 5, y: 5, radius_px: 3 }] }],
    ] as const) {
      const r = recorder();
      await bind(photoshopAdapter, 'retouch', op).run(
        { op, ...args },
        scripted({ smart: 'Car', copy: 'Patch (Car)' }, r)
      );
      expect(r.calls).toHaveLength(1);
      expect(r.calls[0]!.args).toMatchObject({ apply_to_active_layer: true });
    }
  });

  it('takes the pixel copy away again when the brush fails', async () => {
    const r = recorder({
      ps_apply_brush_stroke: () => {
        throw new Error('boom');
      },
    });
    const ran: string[] = [];
    const ctx = {
      ...r.ctx(ps),
      executeScript: async (body: string) => {
        ran.push(body);
        return body === AS_PIXELS ? { id: 42 } : { smart: 'Car' };
      },
    };
    await expect(
      bind(photoshopAdapter, 'retouch', 'heal').run(
        { op: 'heal', points: [[5, 5]], offset_px: [10, 0] },
        ctx
      )
    ).rejects.toThrow('boom');
    expect(ran.at(-1)).toContain('if(l.id===42)l.remove()');
  });

  it('heals spots by filling them together, inside the selection when there is one', async () => {
    const r = recorder({
      ps_retouch: () => ({ content: [], structuredContent: { target_layer_name: 'Fill (Bg)' } }),
    });
    const spots = [
      { x: 50, y: 60, radius_px: 10 },
      { x: 90, y: 60, radius_px: 5 },
    ];
    const res = await bind(photoshopAdapter, 'retouch', 'spot_heal').run(
      { op: 'spot_heal', spots },
      r.ctx(ps)
    );
    expect(r.calls).toEqual([{ tool: 'ps_retouch', args: { method: 'content_aware_fill' } }]);
    expect(r.scripts[1]).toBe(spotsScript(spots));
    expect(r.scripts[1]).toContain('[[40,50,60,70],[85,55,95,65]]');
    expect(r.scripts[1]).toContain('SelectionType.INTERSECT');
    expect(r.scripts.at(-1)).toBe(RESTORE_AREA);
    expect(res.structuredContent).toEqual({ layer: 'Fill (Bg)', spots: 2 });
    expect(
      await refused(
        bind(photoshopAdapter, 'retouch', 'spot_heal').run(
          { op: 'spot_heal', spots },
          scripted({ selected: false, confined: true })
        )
      )
    ).toBe('bad_input');
  });

  it('patches from offset_px', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'retouch', 'patch').run(
      { op: 'patch', offset_px: [-90, 0] },
      r.ctx(ps)
    );
    expect(r.calls[0].args).toEqual({ method: 'patch', offset_x: -90, offset_y: 0 });
  });

  it('heals and clones along a stroke, sampling offset_px from its first point', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'retouch', 'clone').run(
      {
        op: 'clone',
        points: [
          [100, 900],
          [260, 900],
        ],
        offset_px: [0, -40],
        size_px: 30.4,
        hardness_pct: 80,
      },
      r.ctx(ps)
    );
    expect(r.calls[0]).toEqual({
      tool: 'ps_apply_brush_stroke',
      args: {
        tool: 'clone_stamp',
        path: [
          { x: 100, y: 900 },
          { x: 260, y: 900 },
        ],
        brush_size: 30,
        hardness_pct: 80,
        source_point: { x: 100, y: 860 },
      },
    });
    expect(problems('ps_apply_brush_stroke', r.calls[0].args)).toEqual([]);
    expect(strokePath([[5, 6]])).toEqual([
      { x: 5, y: 6 },
      { x: 6, y: 6 },
    ]);
  });

  it('is not in GIMP for an area: it heals along strokes and in spots', () => {
    expect(gimpAdapter.bindings.retouch?.fill).toBeUndefined();
  });
});

describe('retouch in GIMP', () => {
  beforeEach(() => resetGimpSelections());

  it('maps heal onto gimp_retouch, offset and hardness in its own terms', async () => {
    const r = recorder({
      gimp_retouch: () => ({ content: [], structuredContent: { layer_name: 'Retouch' } }),
    });
    const res = await bind(gimpAdapter, 'retouch', 'heal').run(
      {
        op: 'heal',
        layer: 'Bg',
        points: [
          [812, 455],
          [840, 470],
        ],
        offset_px: [0, -30],
        size_px: 24,
        hardness_pct: 40,
        in_place: false,
      },
      r.ctx(gimp)
    );
    expect(r.calls[0].args).toEqual({
      image: 3,
      method: 'heal',
      layer: 'Bg',
      target: 'retouch_layer',
      points: [
        [812, 455],
        [840, 470],
      ],
      source_offset: { dx: 0, dy: -30 },
      brush_size: 24,
      hardness: 0.4,
    });
    expect(problems('gimp_retouch', r.calls[0].args)).toEqual([]);
    expect(res.structuredContent).toMatchObject({ layer: 'Retouch' });
  });

  it('maps every example onto fields gimp_retouch declares', async () => {
    for (const op of ['heal', 'clone', 'spot_heal']) {
      const r = recorder();
      const example = retouch.ops.find((o) => o.name === op)!.example!;
      await bind(gimpAdapter, 'retouch', op).run(checkVerbArgs(retouch, op, example), r.ctx(gimp));
      expect(r.calls).toHaveLength(1);
      expect(problems('gimp_retouch', r.calls[0].args), op).toEqual([]);
    }
  });

  it('gives spot_heal its spots with GIMP’s radius', async () => {
    const r = recorder();
    await bind(gimpAdapter, 'retouch', 'spot_heal').run(
      { op: 'spot_heal', spots: [{ x: 5, y: 6, radius_px: 7 }], in_place: true },
      r.ctx(gimp)
    );
    expect(r.calls[0].args).toEqual({
      image: 3,
      method: 'spot_heal',
      target: 'in_place',
      spots: [{ x: 5, y: 6, radius: 7 }],
    });
  });

  it('refuses while a selection is current, instead of painting outside it', async () => {
    setGimpSelection('3', 'editmamei-selection-t-1');
    const r = recorder();
    const code = await refused(
      bind(gimpAdapter, 'retouch', 'clone').run(
        { op: 'clone', points: [[1, 1]], offset_px: [5, 0] },
        r.ctx(gimp)
      )
    );
    expect(code).toBe('unsupported_op');
    expect(r.calls).toEqual([]);
  });
});

describe('the retouch verb', () => {
  it('takes a stroke only on heal and clone, and refuses a region there', () => {
    expect(() =>
      checkVerbArgs(retouch, 'heal', {
        op: 'heal',
        points: [[1, 1]],
        offset_px: [1, 1],
        region: { x: 0, y: 0, width: 1, height: 1 },
      })
    ).toThrow(/op=heal doesn.t take region/);
    expect(() => checkVerbArgs(retouch, 'patch', { op: 'patch' })).toThrow(/needs offset_px/);
  });
});

describe('find_objects', () => {
  it('asks for one kind with one confidence, and keeps a label to objects', async () => {
    const r = recorder();
    await bind(photoshopAdapter, 'find_objects', 'default').run(
      { kind: 'faces', min_confidence: 0.5, show_boxes: true },
      r.ctx(ps)
    );
    expect(r.calls[0]).toEqual({
      tool: 'ps_detect',
      args: { target: 'faces', face_threshold: 0.5, annotate: true },
    });
    expect(
      await refused(
        bind(photoshopAdapter, 'find_objects', 'default').run(
          { kind: 'faces', label: 'dog' },
          r.ctx(ps)
        )
      )
    ).toBe('bad_input');
    const example = checkVerbArgs(findObjects, 'default', findObjects.ops[0].example!);
    const r2 = recorder();
    await bind(photoshopAdapter, 'find_objects', 'default').run(example, r2.ctx(ps));
    expect(problems('ps_detect', r2.calls[0].args)).toEqual([]);
  });

  it('returns boxes as regions, narrowed to the label', async () => {
    const r = recorder({
      ps_detect: () => ({
        content: [
          { type: 'image', data: 'x', mimeType: 'image/jpeg' },
          { type: 'text', text: 'boxes are [x1, y1, x2, y2]' },
        ],
        structuredContent: {
          image: { width: 4000, height: 3000 },
          faces: [{ bbox: [10.4, 20, 110, 140.6], confidence: 0.912 }],
          objects: [
            { label: 'dog', class_id: 16, bbox: [500, 600, 900, 1000], confidence: 0.88 },
            { label: 'person', class_id: 0, bbox: [1, 2, 3, 4], confidence: 0.7 },
          ],
        },
      }),
    });
    const res = await bind(photoshopAdapter, 'find_objects', 'default').run(
      { label: 'Dog' },
      r.ctx(ps)
    );
    expect(res.structuredContent).toEqual({
      faces: [{ box: { x: 10, y: 20, width: 100, height: 121 }, confidence: 0.91 }],
      objects: [
        { label: 'dog', box: { x: 500, y: 600, width: 400, height: 400 }, confidence: 0.88 },
      ],
      size: { width: 4000, height: 3000 },
    });
    const text = res.content!.filter((c) => c.type === 'text').map((c) => c.text);
    expect(text).toEqual([
      'Found 1 face and 1 object (dog 1). Each box is {x, y, width, height} in document pixels.',
    ]);
    expect(res.content![0].type).toBe('image');
    expect(boxOf([1, 2])).toBeUndefined();
  });
});

describe('old calls', () => {
  it('converts the content-aware and brush calls exactly', () => {
    expect(convertCall('ps_retouch', { method: 'content_aware_fill', rotate: true })).toEqual({
      verb: 'retouch',
      args: { op: 'fill', rotate: true },
      exact: true,
    });
    expect(
      convertCall('ps_retouch', {
        method: 'patch',
        offset_x: 12,
        offset_y: -3,
        patch_structure: 6,
        apply_to_active_layer: true,
      })
    ).toEqual({
      verb: 'retouch',
      args: { op: 'patch', offset_px: [12, -3], structure: 6, in_place: true },
      exact: true,
    });
    expect(
      convertCall('gimp_retouch', {
        image: 2,
        method: 'clone',
        points: [[10, 10]],
        source: { x: 30, y: 4 },
        hardness: 0.35,
        target: 'in_place',
      })
    ).toEqual({
      verb: 'retouch',
      args: {
        document: 'gimp:2',
        in_place: true,
        op: 'clone',
        points: [[10, 10]],
        offset_px: [20, -6],
        hardness_pct: 35,
      },
      exact: true,
    });
    expect(
      convertCall('gimp_retouch', {
        image: 2,
        method: 'spot_heal',
        spots: [{ x: 1, y: 2, radius: 3 }],
      })
    ).toMatchObject({ args: { op: 'spot_heal', spots: [{ x: 1, y: 2, radius_px: 3 }] } });
    expect(convertCall('ps_detect', { target: 'objects', object_threshold: 0.5 })).toEqual({
      verb: 'find_objects',
      args: { kind: 'objects', min_confidence: 0.5 },
      exact: true,
    });
  });

  it('keeps a call the verb would do differently', () => {
    // A named placement, a layer id: no place in the verb.
    expect(
      convertCall('ps_retouch', { method: 'patch', source_placement: { anchors: [] } }).exact
    ).toBe(false);
    expect(
      convertCall('gimp_retouch', {
        image: 2,
        method: 'heal',
        layer_id: 4,
        points: [[1, 1]],
        source_offset: { dx: 1, dy: 1 },
      }).exact
    ).toBe(false);
    expect(convertCall('ps_detect', { face_threshold: 0.5 })).toMatchObject({
      exact: true,
      args: { min_face_confidence: 0.5 },
    });
  });

  it('refuses the face touch-up, saying why it is gone and what does it now', () => {
    const r = oldCall(
      'ps_portrait_touchup',
      { op: 'soften_skin' },
      {
        op: { enum: ['dodge_face', 'soften_skin'] },
      }
    );
    expect(r.run).toBe(false);
    expect(r.run === false && r.message).toMatch(/is gone: .*find_objects/);
  });
});

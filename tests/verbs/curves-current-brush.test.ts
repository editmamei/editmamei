/**
 * Curves and the current brush in Photoshop: bezier handles on paint and path create, and a path
 * stroke with the brush as it is set. The old calls that used either convert exactly.
 */
import { describe, expect, it } from 'vitest';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import {
  anchorsOf,
  paintArgs,
  pathFromPointsScript,
  photoshopText,
} from '@editmamei/verbs/families/text/photoshop.ts';
import { paint, path } from '@editmamei/verbs/families/text/spec.ts';
import { recorder } from './helpers.ts';

const ps = (verb: string, op: string) => photoshopText[verb]![op]!;
const points = [
  [100, 300],
  [300, 100],
  [500, 300],
];
const handles = [{}, { in: [200, 100], out: [400, 100] }, {}];

describe('bezier handles', () => {
  it('give a point its in and out; {} keeps a corner', () => {
    expect(anchorsOf(points, handles)).toEqual([
      { x: 100, y: 300 },
      { x: 300, y: 100, in: [200, 100], out: [400, 100] },
      { x: 500, y: 300 },
    ]);
    expect(anchorsOf(points, undefined)).toEqual(points.map(([x, y]) => ({ x, y })));
  });

  it('need one entry per point, and both handles or neither', () => {
    expect(() => anchorsOf(points, [{}])).toThrow(/one entry per point/);
    expect(() => anchorsOf(points, [{}, { in: [1, 2] }, {}])).toThrow(/both in and out/);
  });

  it('ride on paint as the brush-stroke tool’s anchors', () => {
    expect(paintArgs('brush', { points, handles, size_px: 8 }).path).toEqual(
      anchorsOf(points, handles)
    );
    expect(() =>
      checkVerbArgs(paint, 'brush', { tool: 'brush', points, handles, size_px: 8 })
    ).not.toThrow();
  });

  it('curve a new path: out is leftDirection, in is rightDirection, smooth with both', () => {
    const s = pathFromPointsScript('Arc', points, false, handles);
    expect(s).toContain('[300,100,400,100,200,100,1]');
    expect(s).toContain('[100,300,100,300,100,300,0]');
    expect(s).toContain('PointKind.SMOOTHPOINT');
    expect(() =>
      checkVerbArgs(path, 'create', { op: 'create', name: 'Arc', points, handles })
    ).not.toThrow();
  });
});

describe('path stroke with the current brush', () => {
  it('runs the old stroke with the brush, as it is set', async () => {
    const r = recorder();
    await ps('path', 'stroke').run({ path: 'Arc', current_brush: true, in_place: true }, r.ctx());
    expect(r.calls.at(-1)).toEqual({
      tool: 'ps_path',
      args: { op: 'stroke', name: 'Arc', tool: 'brush', apply_to_active_layer: true },
    });
  });

  it('names the painted copy under the shared key', async () => {
    const r = recorder({
      ps_path: () => ({
        content: [{ type: 'text' as const, text: 'ok' }],
        structuredContent: { target_layer_name: 'Stroke Path (Photo)' },
      }),
    });
    const res = await ps('path', 'stroke').run({ path: 'Arc', current_brush: true }, r.ctx());
    expect(res.structuredContent).toMatchObject({ layer: 'Stroke Path (Photo)' });
  });

  it('refuses a size or color with it', async () => {
    const r = recorder();
    await expect(
      ps('path', 'stroke').run({ path: 'Arc', current_brush: true, size_px: 4 }, r.ctx())
    ).rejects.toThrow(/current_brush paints with the current brush/);
    expect(r.calls).toEqual([]);
  });
});

describe('old calls', () => {
  it('a stroke with smooth anchors converts, handles and all', () => {
    expect(
      convertCall('ps_apply_brush_stroke', {
        tool: 'brush',
        brush_size: 5,
        path: [
          { x: 100, y: 300 },
          { x: 300, y: 100, in: [200, 100], out: [400, 100] },
          { x: 500, y: 300, in: [450, 250] },
        ],
      })
    ).toMatchObject({
      exact: true,
      verb: 'paint',
      args: { tool: 'brush', points, handles, size_px: 5 },
    });
  });

  it('a plain path stroke converts to current_brush; another tool keeps its tool', () => {
    expect(convertCall('ps_path', { op: 'stroke', name: 'Arc' })).toMatchObject({
      exact: true,
      args: { op: 'stroke', path: 'Arc', current_brush: true },
    });
    expect(convertCall('ps_path', { op: 'stroke', tool: 'brush' })).toMatchObject({
      args: { op: 'stroke', current_brush: true },
    });
    expect(convertCall('ps_path', { op: 'stroke', name: 'Arc', tool: 'dodge' })).toMatchObject({
      args: { tool: 'dodge' },
    });
  });
});

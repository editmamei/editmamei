/**
 * find_objects and read_scene in PhotoCraft against a fake PhotoCraft (a 100 by 80 gradient) and
 * stand-in detectors: boxes lifted to document pixels, the shared result shapes, and the
 * horizon and tonal zones measured from the composite.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

const seen = vi.hoisted(() => ({ opts: [] as unknown[], size: [] as number[][] }));
vi.mock('@editmamei/detection/detection-client.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@editmamei/detection/detection-client.ts')>();
  class OnnxDetectionClient {
    async detect(
      _p: string,
      opts: { faces?: boolean; objects?: boolean },
      img: { width: number; height: number }
    ) {
      seen.opts.push(opts);
      seen.size.push([img.width, img.height]);
      return {
        image: { width: img.width, height: img.height },
        backends: {},
        ...(opts.faces ? { faces: [{ bbox: [5, 5, 15, 15], confidence: 0.91 }] } : {}),
        ...(opts.objects
          ? {
              objects: [
                { label: 'dog', class_id: 16, bbox: [10, 20, 30, 40], confidence: 0.8 },
                { label: 'person', class_id: 0, bbox: [40, 10, 90, 70], confidence: 0.6 },
              ],
            }
          : {}),
      };
    }
  }
  return { ...actual, OnnxDetectionClient };
});

afterEach(() => {
  setPhotoCraft(undefined);
  seen.opts.length = 0;
  seen.size.length = 0;
});

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function run(name: string, op: string, args: Record<string, unknown>) {
  setPhotoCraft(fakePhotoCraft({ layers: [{ name: 'Photo' }] }).backend);
  return photocraftAdapter.bindings[name]![op]!.run(args, ctx);
}

describe('find_objects in PhotoCraft', () => {
  it('returns boxes as regions in document pixels, narrowed to a label', async () => {
    const r = await run('find_objects', 'default', { kind: 'objects', label: 'dog', max_px: 50 });
    expect(seen.opts[0]).toMatchObject({ faces: false, objects: true });
    expect(seen.size[0]).toEqual([50, 40]);
    // Measured at half size: boxes double back to document pixels.
    expect(r.structuredContent).toEqual({
      objects: [{ label: 'dog', box: { x: 20, y: 40, width: 40, height: 40 }, confidence: 0.8 }],
      size: { width: 100, height: 80 },
    });
  });

  it('draws the boxes when asked and checks its fields as Photoshop does', async () => {
    const r = await run('find_objects', 'default', { show_boxes: true, min_confidence: 0.5 });
    expect(r.content?.map((c) => c.type)).toEqual(['image', 'text']);
    expect(seen.opts[0]).toMatchObject({ faceThreshold: 0.5, objectThreshold: 0.5 });
    await expect(run('find_objects', 'default', { kind: 'faces', label: 'dog' })).rejects.toThrow(
      VerbError
    );
  });
});

describe('read_scene in PhotoCraft', () => {
  it('reads objects, faces, the horizon and the tonal zones', async () => {
    const r = await run('read_scene', 'default', { show_boxes: true });
    const s = r.structuredContent as {
      objects: { label: string; main: boolean }[];
      faces: { primary: boolean }[];
      horizon: { found: boolean };
      tonal_zones: Record<string, { share_pct: number }>;
      size: unknown;
    };
    expect(s.objects.map((o) => [o.label, o.main])).toEqual([
      ['dog', false],
      ['person', true],
    ]);
    expect(s.faces[0]?.primary).toBe(true);
    expect(s.size).toEqual({ width: 100, height: 80 });
    expect(typeof s.horizon.found).toBe('boolean');
    expect(Object.keys(s.tonal_zones)).toEqual(['shadows', 'midtones', 'highlights']);
    expect(r.content?.[0]?.type).toBe('image');
  });
});

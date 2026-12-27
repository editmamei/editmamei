/** place_image op=cut_out: size and place, what is selected, and what is left open afterwards. */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import {
  openCuts,
  placeCutOut,
  planCutOut,
  type CutOutKit,
} from '@editmamei/verbs/families/layers/cut-out.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import type { BindContext, DocRef } from '@editmamei/verbs/types.ts';
import { engineCall } from './engine-call.ts';

const FROM = { width: 1000, height: 2000 };
const CANVAS = { width: 3000, height: 1000 };
const THING = { x: 400, y: 800, width: 200, height: 600 };

describe('the size and place of a cut-out', () => {
  it('left out: as tall in the photo as in its own, at the same spot', () => {
    const p = planCutOut({}, FROM, THING, CANVAS);
    expect(p.at).toEqual({ x: 1450, y: 400, width: 100, height: 300 });
    expect(p.cutAt).toEqual([]);
  });

  it('is shrunk to fit a canvas of another shape', () => {
    const wide = { x: 50, y: 900, width: 900, height: 400 };
    const p = planCutOut({}, FROM, wide, { width: 400, height: 2000 });
    expect(p.at.width).toBe(380);
    expect(p.at.x).toBeGreaterThanOrEqual(0);
    expect(p.at.x + p.at.width).toBeLessThanOrEqual(400);
  });

  it('puts a side its own photo cuts off at the same edge', () => {
    const bust = { x: 300, y: 1000, width: 400, height: 999 };
    const p = planCutOut({}, FROM, bust, CANVAS);
    expect(p.cutAt).toEqual(['bottom']);
    expect(p.at.y + p.at.height).toBe(CANVAS.height);
    expect(openCuts(p, CANVAS)).toEqual([]);
    const left = planCutOut({}, FROM, { ...THING, x: 0 }, CANVAS);
    expect([left.cutAt, left.at.x]).toEqual([['left'], 0]);
  });

  it('says which cut sides show when the place was given', () => {
    const bust = { x: 300, y: 1000, width: 400, height: 1000 };
    const p = planCutOut({ at: [100, 100], height_px: 300 }, FROM, bust, CANVAS);
    expect(openCuts(p, CANVAS)).toEqual(['bottom']);
  });

  it('counts at and the sizes for the visible thing, not the room around it', () => {
    const p = planCutOut({ at: [10, 20], height_px: 300 }, FROM, THING, CANVAS);
    expect(p.at).toEqual({ x: 10, y: 20, width: 100, height: 300 });
    // 8% of its longer side is kept around it, scaled by half with it.
    expect(p.keep).toEqual({ x: 352, y: 752, width: 296, height: 696 });
    expect(p.to).toEqual({ x: -14, y: -4, width: 148, height: 348 });
    const box = planCutOut({ width_px: 400, height_px: 300 }, FROM, THING, CANVAS);
    expect([box.at.width, box.at.height, box.scale]).toEqual([400, 300, { x: 2, y: 0.5 }]);
    expect(planCutOut({ scale_percent: 25 }, FROM, THING, CANVAS).at.width).toBe(50);
  });

  it('keeps no more of the photo than there is', () => {
    const { keep } = planCutOut({}, FROM, { x: 5, y: 0, width: 990, height: 2000 }, CANVAS);
    expect(keep).toEqual({ x: 0, y: 0, width: 1000, height: 2000 });
  });
});

/** An editor where a photo is open as 1, another as 2, and files open as 7. */
function stage(o: { open?: string[]; fails?: string[]; empty?: boolean; put?: () => never } = {}) {
  const log: string[] = [];
  const failed = (text: string): ToolResult => ({
    content: [{ type: 'text', text }],
    isError: true,
  });
  const ctx = {
    doc: { editor: 'photoshop', id: '1' },
    has: () => true,
    invoke: async () => ({ content: [] }),
  } as unknown as BindContext;
  ctx.beside = {
    at: async (doc) => {
      log.push(`at ${doc.id}`);
      return { ...ctx, doc };
    },
    run: async (verb, op, args, doc) => {
      log.push(`${verb} ${op} ${doc?.id ?? '-'}`);
      if (o.fails?.includes(op)) return failed(`No ${String(args.label ?? 'subject')} was found.`);
      return { content: [], structuredContent: verb === 'open_photo' ? { document: 'ps:7' } : {} };
    },
    open: async () => o.open ?? ['1'],
    parse: (id) => ({ editor: 'photoshop', id: String(id).slice(3) }) as DocRef,
  };
  const kit: CutOutKit = {
    copy: async (c) => {
      log.push(`copy ${c.doc!.id}`);
      return { editor: 'photoshop', id: '8' } as DocRef;
    },
    measure: async (c) =>
      c.doc!.id === '1' ? CANVAS : { ...FROM, ...(o.empty ? {} : { box: THING }) },
    put: async (_c, from, how) => {
      log.push(`put ${from.id} "${how.name}"`);
      o.put?.();
      return { layer: how.name };
    },
    close: async (c) => void log.push(`close ${c.doc!.id}`),
  };
  return { ctx, kit, log };
}

const said = (r: ToolResult) => r.structuredContent as Record<string, unknown>;

describe('cutting something out', () => {
  it('works in the file it opened, closes it, and ends on the photo', async () => {
    const { ctx, kit, log } = stage();
    const r = await placeCutOut({ label: 'dog', file_path: 'C:/a.jpg' }, ctx, kit);
    expect(log).toContain('select named_object 7');
    expect(log).toContain('put 7 "Dog"');
    expect(log.slice(-2)).toEqual(['close 7', 'at 1']);
    expect(said(r)).toMatchObject({ layer: 'Dog', scale_percent: 50 });
    expect(said(r).warning).toBeUndefined();
  });

  it('never works in, or closes, a photo that was open before', async () => {
    for (const [args, open] of [
      [{ from_document: 'ps:2' }, ['1', '2']],
      // The file is open already, so opening it gave the person's own document.
      [{ file_path: 'C:/a.jpg' }, ['1', '7']],
    ] as const) {
      const { ctx, kit, log } = stage({ open: [...open] });
      await placeCutOut({ label: 'dog', ...args }, ctx, kit);
      const own = 'from_document' in args ? '2' : '7';
      expect(log).toContain(`copy ${own}`);
      expect(log.filter((l) => /^(select|put|close)/.test(l) && !/ 8/.test(l))).toEqual([]);
      expect(log).toContain('close 8');
    }
  });

  it('takes the box when there is one, and the main subject for a name it cannot find', async () => {
    const boxed = stage();
    const region = { x: 1, y: 2, width: 30, height: 40 };
    await placeCutOut({ label: 'mug', region, from_document: 'ps:2' }, boxed.ctx, boxed.kit);
    expect(boxed.log).toContain('select object 8');
    const unknown = stage({ fails: ['named_object'] });
    const r = await placeCutOut(
      { label: 'gnome', from_document: 'ps:2' },
      unknown.ctx,
      unknown.kit
    );
    expect(unknown.log).toContain('select subject 8');
    expect(said(r).warning).toMatch(/gnome wasn’t found by name.*region/);
    const main = stage();
    await placeCutOut({ label: 'the subject', from_document: 'ps:2' }, main.ctx, main.kit);
    expect(main.log.filter((l) => l.startsWith('select'))).toEqual(['select subject 8']);
  });

  it('asks for a box when nothing is found, and still closes what it opened', async () => {
    const boom = () => {
      throw new Error('boom');
    };
    for (const [o, message] of [
      [{ fails: ['named_object', 'subject'] }, /No dog was found.*region/],
      [{ empty: true }, /Nothing was found.*region/],
      [{ put: boom }, /boom/],
    ] as const) {
      const { ctx, kit, log } = stage(o as never);
      await expect(placeCutOut({ label: 'dog', file_path: 'C:/a.jpg' }, ctx, kit)).rejects.toThrow(
        message
      );
      expect(log.slice(-2)).toEqual(['close 7', 'at 1']);
    }
  });
});

describe('the op a place_image call means', () => {
  const ran = { main: () => ({ content: [], structuredContent: {} }) };
  const file_path = 'C:/Photos/beach.jpg';

  it.each([
    [
      { op: 'file', file_path, label: 'dog' },
      { op: 'cut_out', label: 'dog', file_path },
    ],
    [
      { label: 'dog', file_path },
      { op: 'cut_out', label: 'dog', file_path },
    ],
    [
      { op: 'cut_out', file_path },
      { op: 'cut_out', label: 'subject', file_path },
    ],
    [
      { file_path, at: [4, 5] },
      { op: 'file', file_path, at: [4, 5] },
    ],
  ])('%j', async (sent, means) => {
    const r = await engineCall(photoshopAdapter, 'place_image', sent, ran);
    expect(r.refused, r.text).toBe(false);
    expect(r.main).toEqual(means);
  });
});

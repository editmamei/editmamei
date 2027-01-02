/** place_image op=cut_out: size and place, what is selected, and what is left open afterwards. */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import {
  openCuts,
  placeCutOut,
  planCutOut,
  shadowBox,
  shadowPicture,
  type CutOutKit,
} from '@editmamei/verbs/families/layers/cut-out.ts';
import { decodePng } from '@editmamei/verbs/reference/image.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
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
function stage(
  o: {
    open?: string[];
    fails?: string[];
    empty?: boolean;
    put?: () => never;
    thing?: typeof THING;
    foot?: typeof THING;
    /** What is selected in the photo it comes from. */
    selected?: typeof THING;
    /** What select says the subject is. */
    found?: string;
    /** Select finds no outline of a thing. */
    noOutlines?: boolean;
    /** That is a rectangle: as wide at its top and bottom as in the middle. */
    drawn?: boolean;
  } = {}
) {
  const log: string[] = [];
  const ran: { verb: string; op: string; args: Record<string, unknown>; doc?: string }[] = [];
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
      ran.push({ verb, op, args, doc: doc?.id });
      if (o.fails?.includes(op)) return failed(`No ${String(args.label ?? 'subject')} was found.`);
      if (op === 'subject' && o.found) {
        return { content: [], structuredContent: { found: { label: o.found } } };
      }
      return { content: [], structuredContent: verb === 'open_photo' ? { document: 'ps:7' } : {} };
    },
    open: async () => o.open ?? ['1'],
    parse: (id) => ({ editor: 'photoshop', id: String(id).slice(3) }) as DocRef,
  };
  const kit: CutOutKit = {
    ...(o.noOutlines ? { findsThings: () => false } : {}),
    copy: async (c, selected) => {
      log.push(`copy ${c.doc!.id}${selected ? ' selected' : ''}`);
      return { editor: 'photoshop', id: '8' } as DocRef;
    },
    measure: async (c, strip) => {
      if (c.doc!.id === '1') return CANVAS;
      const temporary = c.doc!.id === '8' || (c.doc!.id === '7' && !o.open?.includes('7'));
      if (!temporary) return { ...FROM, box: o.selected };
      if (strip && o.selected && strip.height < 30) {
        return { ...FROM, box: o.drawn ? strip : { ...strip, width: strip.width / 3 } };
      }
      if (strip) log.push(`foot in ${strip.y}+${strip.height}`);
      const box = strip ? o.foot : (o.thing ?? o.selected ?? THING);
      return { ...FROM, ...(o.empty || !box ? {} : { box }) };
    },
    put: async (_c, from, how) => {
      log.push(`put ${from.id} "${how.name}"`);
      o.put?.();
      return { layer: how.name };
    },
    close: async (c) => void log.push(`close ${c.doc!.id}`),
  };
  return { ctx, kit, log, ran };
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

  it('asks which photo it goes into when that may be the one it comes from', async () => {
    for (const [args, id] of [
      [{ from_document: 'ps:2' }, '2'],
      [{ file_path: 'C:/a.jpg' }, '1'],
    ] as const) {
      const { ctx, kit, log } = stage({ open: ['1', '2'] });
      const here = { ...ctx, doc: { editor: 'photoshop', id } } as typeof ctx;
      const unnamed = { ...here, documentAssumed: true };
      await expect(placeCutOut({ label: 'dog', ...args }, unnamed, kit)).rejects.toMatchObject({
        code: 'no_document',
        extra: { fields: ['document'] },
      });
      expect(log).toEqual([]);
      // Named on purpose: another one of the same thing in the same photo.
      await expect(placeCutOut({ label: 'dog', ...args }, here, kit)).resolves.toBeDefined();
    }
    const { ctx, kit } = stage({ open: ['1', '2'] });
    const other = { label: 'dog', from_document: 'ps:2' };
    await expect(placeCutOut(other, { ...ctx, documentAssumed: true }, kit)).resolves.toBeDefined();
  });

  it.each([
    ['ps', photoshopAdapter],
    ['gimp', gimpAdapter],
  ] as const)('goes by what the call named, through the engine: %s', async (prefix, editor) => {
    const call = (args: Record<string, unknown>) =>
      engineCall(editor, 'place_image', { op: 'cut_out', label: 'dog', ...args });
    const here = `${prefix}:1`;
    for (const from of [{ from_document: here }, { file_path: 'C:/a.jpg' }]) {
      expect(await call(from)).toMatchObject({ refused: true, code: 'no_document' });
      expect((await call({ ...from, document: here })).code).not.toBe('no_document');
    }
    expect((await call({ from_document: `${prefix}:2` })).code).not.toBe('no_document');
  });

  it('writes no raw settings beside a photo it only reads', async () => {
    const { ctx, kit, ran } = stage();
    await placeCutOut({ label: 'dog', file_path: 'C:/a.nef' }, ctx, kit);
    expect(ran.find((c) => c.verb === 'open_photo')!.args).toMatchObject({ raw_setup: false });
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

  it('says what the subject was when the editor knows', async () => {
    const { ctx, kit } = stage({ found: 'boat', fails: ['named_object'] });
    const text = async (label: string) => {
      const r = await placeCutOut({ label, from_document: 'ps:2' }, ctx, kit);
      expect(said(r).found).toBe('boat');
      return r.content[0]!.type === 'text' ? r.content[0]!.text : '';
    };
    expect(await text('subject')).toMatch(/^Cut out subject \(boat\) and/);
    const guess = await text('gnome');
    expect(guess).toMatch(/main subject \(boat\) was cut out.*delete what was placed/);
    // Not every editor has an undo.
    expect(guess).not.toMatch(/undo/i);
  });

  it('takes what is selected in that photo, and looks for nothing', async () => {
    const args = { label: 'dog', from_document: 'ps:2' };
    // Two corners read as a box: the left half of what is selected.
    for (const region of [undefined, { x: 400, y: 800, width: 90, height: 600 }]) {
      const { ctx, kit, log } = stage({ selected: THING });
      const r = await placeCutOut({ ...args, region }, ctx, kit);
      expect(log).toContain('copy 2 selected');
      expect(log.filter((l) => /^(select|modify)/.test(l))).toEqual(['modify_selection feather 8']);
      const text = r.content[0]!;
      expect(text.type === 'text' && text.text).toMatch(/what was selected in that photo.*"Dog"/);
    }
  });

  it('looks for the thing where a drawn rectangle or a box elsewhere says it is', async () => {
    const args = { label: 'dog', from_document: 'ps:2' };
    const drawn = stage({ selected: THING, drawn: true });
    await placeCutOut(args, drawn.ctx, drawn.kit);
    expect(drawn.ran).toContainEqual(
      expect.objectContaining({
        op: 'object',
        doc: '8',
        args: expect.objectContaining({ region: THING }),
      })
    );
    const elsewhere = stage({ selected: THING });
    const region = { x: 0, y: 0, width: 300, height: 700 };
    await placeCutOut({ ...args, region }, elsewhere.ctx, elsewhere.kit);
    expect(elsewhere.log).toContain('copy 2');
    expect(elsewhere.log).toContain('select object 8');
    const all = stage({ selected: { x: 0, y: 0, ...FROM } });
    await placeCutOut(args, all.ctx, all.kit);
    expect(all.log).toContain('select named_object 8');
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

describe('a clean-up that fails', () => {
  const from_document = 'ps:2';
  const notClosed = async () => {
    throw new Error('busy');
  };

  it('is said, naming the document left open, and the thing is still placed', async () => {
    const { ctx, kit } = stage();
    kit.close = notClosed;
    const r = await placeCutOut({ label: 'dog', from_document }, ctx, kit);
    expect(r.isError).toBeUndefined();
    expect(said(r)).toMatchObject({
      layer: 'Dog',
      warning: expect.stringMatching(/temporary document \(ps:8\) could not be closed/),
    });
    expect(r.content[0]).toMatchObject({ text: expect.stringContaining('ps:8') });
  });

  it('is added to what went wrong, which keeps its code', async () => {
    const { ctx, kit } = stage({ fails: ['named_object', 'subject'] });
    kit.close = notClosed;
    await expect(placeCutOut({ label: 'dog', from_document }, ctx, kit)).rejects.toMatchObject({
      code: 'bad_input',
      message: expect.stringMatching(/No dog was found.*\(ps:8\) could not be closed/),
      extra: { fields: ['region'] },
    });
  });

  it('names a shadow left behind, refused or thrown, but not one that was never made', async () => {
    const boom = () => {
      throw new Error('boom');
    };
    const call = { label: 'dog', from_document, shadow: true };
    const refused = stage({ put: boom, fails: ['delete'] });
    await expect(placeCutOut(call, refused.ctx, refused.kit)).rejects.toThrow(
      /^boom .*"Dog shadow [0-9a-f]{8}" could not be removed/
    );
    const thrown = stage({ fails: ['set'] });
    const run = thrown.ctx.beside!.run;
    thrown.ctx.beside!.run = async (verb, op, a, doc) =>
      op === 'delete' ? boom() : run(verb, op, a, doc);
    await expect(placeCutOut(call, thrown.ctx, thrown.kit)).rejects.toThrow(
      /"Dog shadow [0-9a-f]{8}" could not be removed/
    );
    const never = stage({ fails: ['file', 'delete'] });
    const failed = await placeCutOut(call, never.ctx, never.kit).catch((e: Error) => e.message);
    expect(failed).not.toMatch(/could not be removed/);
  });
});

describe('where select finds no outlines', () => {
  const from_document = 'ps:2';

  it('says how to select the thing, and leaves nothing open or changed', async () => {
    const region = { x: 1, y: 2, width: 30, height: 40 };
    for (const args of [{ label: 'dog' }, { label: 'subject' }, { label: 'mug', region }]) {
      const { ctx, kit, log } = stage({ noOutlines: true });
      await expect(placeCutOut({ from_document, ...args }, ctx, kit)).rejects.toMatchObject({
        code: 'not_on_this_host',
        message: expect.stringMatching(/select mode=polygon.*from_document/),
      });
      expect(log.join()).not.toMatch(/put|select/);
      expect(log.slice(-2)).toEqual(['close 8', 'at 1']);
    }
  });

  it('cuts out exactly what is selected in that photo', async () => {
    const { ctx, kit, log } = stage({ noOutlines: true, selected: THING });
    const r = await placeCutOut({ from_document, label: 'gnome' }, ctx, kit);
    expect(log).toContain('copy 2 selected');
    expect(log).toContain('put 8 "Gnome"');
    expect(said(r).warning).toBeUndefined();
  });
});

describe('the shadow under a cut-out', () => {
  const args = { label: 'dog', from_document: 'ps:2', shadow: true };

  it('goes in first, under the foot, so the thing lands above it', async () => {
    const foot = { x: 440, y: 1310, width: 100, height: 90 };
    const { ctx, kit, log, ran } = stage({ foot });
    const r = await placeCutOut({ ...args, group: 'Pets' }, ctx, kit);
    // The lowest 15% of the thing: 90 of its 600 px.
    expect(log).toContain('foot in 1310+90');
    const order = ['place_image file 1', 'layer set 1', 'put 8 "Dog"'];
    expect(log.filter((l) => order.includes(l))).toEqual([...order, 'layer set 1']);
    // The thing is 100 x 300 at [1450, 400] there, and its foot the middle 50 px of that.
    const box = shadowBox({ x: 1470, width: 50 }, 700);
    expect(ran.find((c) => c.verb === 'place_image')!.args).toMatchObject({
      at: [box.x, box.y],
      width_px: box.width,
      height_px: box.height,
      name: expect.stringMatching(/^Dog shadow [0-9a-f]{8}$/),
      group: 'Pets',
    });
    // Its plain name comes last: another cut-out's shadow can have it already.
    expect(ran.at(-1)).toMatchObject({ verb: 'layer', op: 'set', args: { name: 'Dog shadow' } });
    expect(said(r)).toMatchObject({ layer: 'Dog', shadow_layer: 'Dog shadow' });
  });

  it('stays, under the name it has, when only its new name fails', async () => {
    const { ctx, kit, ran } = stage();
    const run = ctx.beside!.run;
    ctx.beside!.run = async (verb, op, a, doc) => {
      if (verb === 'layer' && a.name !== undefined) throw new Error('no');
      return run(verb, op, a, doc);
    };
    const r = await placeCutOut(args, ctx, kit);
    expect(said(r).shadow_layer).toMatch(/^Dog shadow [0-9a-f]{8}$/);
    expect(ran.some((c) => c.op === 'delete')).toBe(false);
  });

  it.each(['name', 'layer'])('is called what the editor called it, in %s', async (field) => {
    const { ctx, kit } = stage();
    const run = ctx.beside!.run;
    // GIMP gives a name that is taken a number.
    ctx.beside!.run = async (verb, op, a, doc) => {
      const r = await run(verb, op, a, doc);
      return a.name === 'Dog shadow' ? { ...r, structuredContent: { [field]: 'Dog shadow 2' } } : r;
    };
    const r = await placeCutOut(args, ctx, kit);
    expect(said(r).shadow_layer).toBe('Dog shadow 2');
    expect(r.content[0]).toMatchObject({ text: expect.stringContaining('"Dog shadow 2"') });
  });

  it('is only made when asked for, and not for a thing cut off at the bottom', async () => {
    const plain = stage();
    await placeCutOut({ ...args, shadow: undefined }, plain.ctx, plain.kit);
    expect(plain.log.join()).not.toMatch(/place_image|foot/);
    const bust = stage({ thing: { x: 300, y: 1000, width: 400, height: 1000 } });
    const r = await placeCutOut(args, bust.ctx, bust.kit);
    expect(bust.log.join()).not.toMatch(/place_image/);
    expect(said(r).warning).toMatch(/no shadow/);
  });

  it('is taken back when the thing cannot be placed', async () => {
    const { ctx, kit, ran } = stage({
      put: () => {
        throw new Error('boom');
      },
    });
    await expect(placeCutOut(args, ctx, kit)).rejects.toThrow('boom');
    expect(ran.at(-1)).toMatchObject({
      verb: 'layer',
      op: 'delete',
      args: { layer: expect.stringMatching(/^Dog shadow [0-9a-f]{8}$/) },
    });
  });

  it('is looked for by its own name when placing it failed part way', async () => {
    const { ctx, kit, ran } = stage({ fails: ['file'] });
    await expect(placeCutOut(args, ctx, kit)).rejects.toThrow();
    const name = ran.find((c) => c.verb === 'place_image')!.args.name;
    expect(ran.at(-1)).toMatchObject({ op: 'delete', args: { layer: name } });
  });

  it('is taken back when it cannot be made light', async () => {
    const { ctx, kit, ran, log } = stage({ fails: ['set'] });
    await expect(placeCutOut(args, ctx, kit)).rejects.toThrow();
    expect(ran.at(-1)).toMatchObject({
      verb: 'layer',
      op: 'delete',
      args: { layer: expect.stringMatching(/^Dog shadow [0-9a-f]{8}$/) },
    });
    expect(log.join()).not.toMatch(/put/);
  });

  it('is a flat oval around the ground line, black, dark in the middle and clear at its edge', () => {
    const box = shadowBox({ x: 100, width: 200 }, 500);
    expect(box.x + box.width / 2).toBe(200);
    expect(box.width).toBeGreaterThan(200);
    expect(box.y).toBeLessThan(500);
    expect(box.y + box.height).toBeGreaterThan(500);
    const { data } = decodePng(shadowPicture(32));
    const at = (x: number, y: number) => [...data.slice((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)];
    expect(at(16, 16)).toEqual([0, 0, 0, 255]);
    expect(at(0, 0)[3]).toBe(0);
    expect(at(0, 16)[3]).toBeLessThan(4);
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

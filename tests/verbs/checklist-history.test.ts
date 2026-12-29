/**
 * A checklist over steps back and forward, replaced edits, and several saves: what it is measured
 * against stays the right part of the right photo. The editor here keeps a history of whole states.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { generalPlan } from '@editmamei/verbs/general-plan.ts';
import { planEdit } from '@editmamei/verbs/plan/plan-edit.ts';
import type { Binding, EditorAdapter } from '@editmamei/verbs/types.ts';
import { GRAY, jpeg, PURPLE, YELLOW } from '../fixtures/color-fields.ts';
import { verbNamed, type Args } from './probe.ts';

interface State {
  photo: Buffer;
  width: number;
  height: number;
}
interface Found {
  goal: string;
  result: string;
  found?: string;
  region?: Args;
}

const CUP = { goal: 'The cup is white', check: 'neutral', region: [1000, 250, 2000, 750] };
const ok = (sc: Args = {}): ToolResult => ({
  content: [{ type: 'text', text: 'done' }],
  structuredContent: sc,
});
const no = (text: string): ToolResult => ({ isError: true, content: [{ type: 'text', text }] });
const textOf = (r: ToolResult): string =>
  (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');

describe('a checklist over the history of its photo', () => {
  let states: State[];
  let undone: State[];
  let engine: VerbEngine;
  let failNext: boolean;

  const now = () => states.at(-1)!;
  const push = (s: Partial<State>) => {
    states.push({ ...now(), ...s });
    undone = [];
    return ok();
  };

  beforeEach(() => {
    states = [{ photo: jpeg(GRAY, YELLOW), width: 2000, height: 1000 }];
    undone = [];
    failNext = false;
    const kept = new Map<string, State[]>();
    const run = (f: (a: Args) => ToolResult): Binding => ({ run: async (a) => f(a) });
    const adapter: EditorAdapter = {
      editor: 'photoshop',
      presenceTool: 'there',
      listDocuments: async () => [{ id: '1', name: 'a.jpg', active: true }],
      undoable: () => states.length - 1,
      bindings: {
        open_photo: { default: run(() => ok({ document: 'ps:1' })) },
        preview: {
          default: run(() => ({
            content: [
              { type: 'image', data: now().photo.toString('base64'), mimeType: 'image/jpeg' },
            ],
          })),
        },
        inspect: {
          document: run(() => ok({ width: now().width, height: now().height })),
          layers: run(() => ok({ layers: [] })),
        },
        // Exposure +1 turns the photo purple, any other value leaves it as it is.
        add_adjustment: {
          exposure: run((a) => push(a.exposure === 1 ? { photo: jpeg(PURPLE, PURPLE) } : {})),
        },
        layer: {
          set: run((a) => push({ photo: a.visible === false ? jpeg(GRAY) : jpeg(PURPLE) })),
        },
        // What is left of the photo is all of the cup's color.
        crop: {
          default: run((a) => {
            if (failNext) return no('no');
            const { width, height } = a.region as { width: number; height: number };
            return push({
              width,
              height,
              photo: jpeg(YELLOW, YELLOW, 200, (200 * height) / width),
            });
          }),
        },
        resize: {
          default: run((a) => push({ width: Number(a.width), height: Number(a.height) })),
        },
        history: {
          undo: run((a) => {
            for (let i = 0; i < Number(a.steps ?? 1); i++) undone.push(states.pop()!);
            return ok();
          }),
          redo: run(() => {
            states.push(undone.pop()!);
            return ok();
          }),
          checkpoint: run(() => {
            kept.set('cp', [...states]);
            return ok({ checkpoint_id: 'cp' });
          }),
          restore: run(() => {
            states = [...kept.get('cp')!];
            return ok();
          }),
          delete: run(() => ok()),
        },
        export_photo: {
          default: run((a) => {
            const by = Number(a.long_edge_px ?? now().width) / Math.max(now().width, now().height);
            return ok({
              width: Math.round(now().width * by),
              height: Math.round(now().height * by),
            });
          }),
        },
      },
    };
    engine = new VerbEngine({
      adapters: [adapter],
      invoke: async () => ok(),
      has: () => true,
      previewsAllowed: () => true,
      sessionKey: () => 'one',
    });
  });

  const call = async (verb: string, args: Args = {}) => {
    const r = await engine.call(verbNamed(verb), args);
    if (!failNext) expect(r.isError, textOf(r)).toBeFalsy();
    return r;
  };
  const begin = async (...checklist: Args[]) => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    if (checklist.length) await planEdit(engine, { checklist }, async (a) => generalPlan(a.op));
  };
  const crop = (x: number, y: number, width: number, height: number, more: Args = {}) =>
    call('crop', { region: { x, y, width, height }, ...more });
  const history = (op: string, more: Args = {}) => call('history', { op, ...more });
  const exposure = (v: number) => call('add_adjustment', { type: 'exposure', exposure: v });
  const save = (more: Args = {}) => call('export_photo', { file_path: 'C:/out/a.jpg', ...more });
  const found = (r: ToolResult): Found[] =>
    (r.structuredContent?.critic as { checklist: Found[] } | undefined)?.checklist ?? [];
  const cup = async () => found(await save()).find((p) => p.goal === CUP.goal)!;

  it('stays lost where a later crop of a lost frame is taken back', async () => {
    await begin(CUP);
    await crop(500, 250, 1500, 500);
    await history('undo');
    await history('redo');
    expect((await cup()).result).toBe('look');
    await crop(0, 0, 1000, 500);
    await history('undo');
    const seen = await cup();
    expect(seen.result).toBe('look');
    expect(seen.region).toBeUndefined();
  });

  it('gives its places up when one size can stand for two frames', async () => {
    await begin(CUP);
    await crop(1000, 0, 1000, 500);
    await call('resize', { width: 2000, height: 1000 });
    await history('undo', { steps: 2 });
    expect(await cup()).toEqual({ goal: CUP.goal, result: 'look' });
  });

  it('keeps its places over one step back that is no crop', async () => {
    await begin(CUP);
    await crop(500, 250, 1500, 500);
    await exposure(0);
    await history('undo');
    expect(await cup()).toMatchObject({
      result: 'not_met',
      region: { x: 500, y: 0, width: 1000, height: 500 },
    });
  });

  it('follows a crop made in place of the last one', async () => {
    await begin(CUP);
    await crop(500, 250, 1500, 500);
    const r = await crop(500, 0, 1500, 1000, { replace_last: true });
    expect(r.structuredContent).toMatchObject({ replaced: true });
    expect((await cup()).region).toEqual({ x: 500, y: 250, width: 1000, height: 500 });
  });

  it('is as it was when the crop in place of another one fails', async () => {
    await begin(CUP);
    await crop(500, 250, 1500, 500);
    failNext = true;
    const r = await crop(0, 0, 100, 50, { replace_last: true });
    failNext = false;
    expect(r.structuredContent).toMatchObject({ replaced: false, last_edit: 'kept' });
    expect((await cup()).region).toEqual({ x: 500, y: 0, width: 1000, height: 500 });
    await history('undo');
    expect((await cup()).region).toEqual({ x: 1000, y: 250, width: 1000, height: 500 });
  });

  describe('and a cast that an edit made', () => {
    const PURPLE_NOW = /has turned purple/;
    beforeEach(async () => {
      states[0]!.photo = jpeg(GRAY);
      await begin();
    });

    it('is told when it is undone and redone', async () => {
      expect(textOf(await exposure(1))).toMatch(PURPLE_NOW);
      await history('undo');
      expect(textOf(await save())).not.toMatch(PURPLE_NOW);
      await history('redo');
      expect(textOf(await save())).toMatch(PURPLE_NOW);
    });

    it('is told when its layer was hidden and shown again', async () => {
      await exposure(1);
      await call('layer', { op: 'set', layer: 'E', visible: false });
      await call('layer', { op: 'set', layer: 'E', visible: true });
      expect(textOf(await save())).toMatch(PURPLE_NOW);
    });

    it('is told when a layer was changed in the same steps', async () => {
      const r = await engine.withOnePicture(async () => {
        await exposure(1);
        await call('layer', { op: 'set', layer: 'E', visible: true });
        return ok();
      });
      expect(textOf(r)).toMatch(PURPLE_NOW);
      expect(textOf(await save())).toMatch(PURPLE_NOW);
    });

    it('is not laid to a layer that only shows what was there', async () => {
      await call('layer', { op: 'set', layer: 'E', visible: true });
      expect(textOf(await save())).not.toMatch(PURPLE_NOW);
    });
  });

  describe('and several saves in one list of steps', () => {
    const WEB = { goal: 'Web size', check: 'size', value: '1000x500' };
    const steps = (work: () => Promise<unknown>) =>
      engine.withOnePicture(async () => {
        await work();
        return ok();
      });

    it.each([
      ['the large copy first', [{}, { long_edge_px: 1000 }]],
      ['the small copy first', [{ long_edge_px: 1000 }, {}]],
    ])('a size is met by any copy, %s', async (_what, copies) => {
      await begin(WEB);
      const r = await steps(async () => {
        for (const c of copies) await save(c);
      });
      expect(found(r)).toEqual([{ goal: 'Web size', result: 'met', found: 'it is 1000 x 500' }]);
      expect(textOf(r)).not.toContain('Fix what is off');
    });

    it('the photo made smaller between two saves is checked again', async () => {
      await begin(WEB);
      const r = await steps(async () => {
        await save();
        await call('resize', { width: 1000, height: 500 });
        await save();
      });
      expect(found(r)[0]!.result).toBe('met');
    });

    it('a fault taken back before the last save is told of the earlier one alone', async () => {
      states[0]!.photo = jpeg(GRAY);
      await begin({ goal: 'Gray stays gray', check: 'neutral', region: [0, 0, 2000, 1000] });
      const r = await steps(async () => {
        await exposure(1);
        await save();
        await history('undo');
        await save();
      });
      const [first, last] = r.structuredContent!.critics as { checklist: Found[] }[];
      expect(first).toMatchObject({ earlier_save: true, checklist: [{ result: 'not_met' }] });
      expect(last).toMatchObject({ checklist: [{ result: 'met' }] });
      expect(textOf(r)).toContain('Critic of ps:1 at an earlier save: 0 of 1');
    });
  });

  it('judges a saved copy by its own size, and advises only a size that comes out exactly', async () => {
    await begin({ goal: 'Size', check: 'size', value: '2000x1000' });
    expect(found(await save({ long_edge_px: 1000 }))[0]).toMatchObject({
      result: 'not_met',
      found: 'it is 1000 x 500',
    });
    const review = async (value: string) => {
      await planEdit(engine, { checklist: [{ goal: 'Size', check: 'size', value }] }, async (a) =>
        generalPlan(a.op)
      );
      return found(await planEdit(engine, { op: 'review' }, async (a) => generalPlan(a.op)))[0];
    };
    expect(await review('1000x500')).toMatchObject({ found: 'save it with long_edge_px 1000' });
    expect(await review('1000x505')).toMatchObject({ result: 'not_met' });
  });

  it('refuses a review with a field it does not have', async () => {
    await begin(CUP);
    const r = await planEdit(engine, { op: 'review', document_id: 'ps:2' }, async (a) =>
      generalPlan(a.op)
    );
    expect(r).toMatchObject({ isError: true, structuredContent: { code: 'unsupported_field' } });
  });
});

/**
 * replace_last over the two histories it relies on (families/core/ps-history.ts, the PhotoCraft
 * backend), where a call that fails part way leaves states of its own behind.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import {
  photoshopHistory,
  resetPhotoshopHistory,
  trackedHistory,
} from '@editmamei/verbs/families/core/ps-history.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';
import { setPhotoCraft, withPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { verbNamed, type Args } from './probe.ts';

useSessionLogSandbox();
afterEach(() => {
  resetPhotoshopHistory();
  setPhotoCraft(undefined);
});

const ok: ToolResult = { content: [{ type: 'text', text: 'ok' }] };
const exposure = (v: number, more: Args = {}) => ({ type: 'exposure', exposure: v, ...more });
const again = { replace_last: true };

type Run = (verb: string, args: Args) => Promise<ToolResult>;
const caller =
  (engine: VerbEngine): Run =>
  (verb, args) =>
    engine.call(verbNamed(verb), args);
const said = (r: ToolResult) => (r.structuredContent ?? {}) as Args;

/** Photoshop's history as its scripts see it: states, snapshots of them, and which is current. */
function photoshop(
  edit: (a: Args, add: (state: string) => void) => ToolResult | void,
  other?: (tool: string, add: (state: string) => void) => ToolResult | void,
  /** Whether a selection is there once something was selected. */
  selects = false
) {
  let names = ['Open'];
  let index = 0;
  const kept = new Map<string, string[]>();
  const add = (state: string) => {
    names = [...names.slice(0, index + 1), state];
    index = names.length - 1;
  };
  const engine = new VerbEngine({
    adapters: [photoshopAdapter],
    has: () => true,
    previewsAllowed: () => false,
    invoke: async (tool, a) => {
      const instead = other?.(tool, add);
      if (instead) return instead;
      if (tool === 'ps_add_adjustment_layer') {
        const own = edit(a as Args, add);
        if (own) return own;
        add(`Exposure ${JSON.stringify(a)}`);
      }
      if (tool === 'ps_undo') index -= Number(a.steps);
      if (tool === 'ps_redo') index += Number(a.steps);
      return ok;
    },
    executeScript: async (body) => {
      const snapshot = /"(editmamei-[a-z0-9]+)"/.exec(body)?.[1];
      if (snapshot && body.includes("c('CrnH')")) kept.set(snapshot, names.slice(0, index + 1));
      else if (snapshot && body.includes("c('slct')")) {
        // What Photoshop leaves: the states before are gone, and the one added on top is current.
        names = [`from ${kept.get(snapshot)!.at(-1)}`];
        index = 0;
      } else if (snapshot && body.includes("c('Dlt ')")) kept.delete(snapshot);
      const read = { names: [...names], index };
      // The look at the selection, which finds none.
      if (body.includes('return getSelectionInfo();')) {
        const has = selects && names[index] === 'Select Subject';
        const bounds = { left: 1, top: 2, right: 11, bottom: 22 };
        return { result: { has_selection: has, bounds }, before: read, after: read };
      }
      return body.includes('var __fid') && body.includes('historyStates')
        ? { history: read }
        : body.includes('historyStates') && !snapshot
          ? read
          : {};
    },
  });
  engine.remember({ editor: 'photoshop', id: '5' });
  return { call: caller(engine), photo: () => names.slice(0, index + 1), kept, engine };
}

describe('replace_last in Photoshop', () => {
  it('replaces the edit, and the new one is one undo', async () => {
    const e = photoshop(() => undefined);
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(2, again));
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    expect(e.photo()).toHaveLength(2);
    expect(e.photo()[1]).toContain('2');
    expect(e.kept.size).toBe(0);
    await e.call('history', { op: 'undo' });
    expect(e.photo()).toEqual(['Open']);
  });

  it.each([
    [
      'refused',
      (): ToolResult => ({ content: [{ type: 'text', text: 'no room' }], isError: true }),
    ],
    [
      'thrown',
      (): ToolResult => {
        throw new Error('General Photoshop error');
      },
    ],
  ])('one that fails part way (%s) brings the old edit back whole', async (_n, fail) => {
    const e = photoshop((a, add) => {
      if (!JSON.stringify(a).includes('9')) return undefined;
      add('half an edit');
      return fail();
    });
    await e.call('add_adjustment', exposure(1));
    const old = e.photo().at(-1);
    const r = await e.call('add_adjustment', exposure(9, again));
    expect(r.isError).toBe(true);
    expect(e.photo()).toEqual([`from ${old}`]);
    expect(said(r)).toMatchObject({ replaced: false, last_edit: 'kept' });
    expect(e.kept.size).toBe(0);
    // What is there now is no call of this history any more.
    const next = await e.call('add_adjustment', exposure(2, again));
    expect(next.isError).toBe(true);
    expect(e.photo()).toEqual([`from ${old}`]);
  });

  it('is refused inside a call whose history is counted from outside', async () => {
    const e = photoshop(() => undefined);
    await e.call('add_adjustment', exposure(1));
    await e.engine.openSpan('ps:5');
    const r = await e.call('add_adjustment', exposure(2, again));
    expect(r.isError).toBe(true);
    expect(e.photo()).toHaveLength(2);
  });
});

describe('a call that stopped before its own work, in Photoshop', () => {
  it('is no undo step of its own: its states go back with the call before', async () => {
    const doc = { editor: 'photoshop' as const, id: '5' };
    const reads = [
      { names: ['Open'], index: 0 },
      { names: ['Open', 'A'], index: 1 },
      { names: ['Open', 'A'], index: 1 },
      { names: ['Open', 'A', 'Save Selection', 'Load Selection'], index: 3 },
    ];
    const ctx: BindContext = {
      doc,
      has: () => true,
      invoke: async () => ok,
      executeScript: async () => reads.shift(),
    };
    await photoshopHistory.after(doc, ctx, await photoshopHistory.before(doc, ctx));
    const mark = await photoshopHistory.before(doc, ctx);
    await photoshopHistory.after(doc, ctx, mark, true);
    expect(trackedHistory(doc)).toMatchObject({ undo: [3], redo: [] });
  });
});

describe('a targeted edit that finds nothing, in Photoshop', () => {
  it('leaves the next undo the whole of the edit before it', async () => {
    const e = photoshop(
      () => undefined,
      // Dropping the selection again is a state, as every selecting call is.
      (tool, add) => {
        if (tool === 'ps_select') add('Deselect');
        return undefined;
      }
    );
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(2, { on: 'dog' }));
    expect(r.isError).toBe(true);
    expect(e.photo().at(-1)).toBe('Deselect');
    await e.call('history', { op: 'undo' });
    expect(e.photo()).toEqual(['Open']);
  });
});

describe('a targeted edit that Photoshop refuses once its thing is selected', () => {
  const targeted = (fail: (add: (state: string) => void) => ToolResult) =>
    photoshop(
      (a, add) => (JSON.stringify(a).includes('9') ? fail(add) : undefined),
      (tool, add) => {
        if (tool === 'ps_select_subject') add('Select Subject');
        if (tool === 'ps_select') add('Deselect');
        return undefined;
      },
      true
    );
  const no: ToolResult = { content: [{ type: 'text', text: 'no room' }], isError: true };

  it('is no undo step of its own: the next undo takes back the edit before it', async () => {
    const e = targeted(() => no);
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(9, { on: 'subject' }));
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain('no room');
    expect(e.photo().length).toBeGreaterThan(2);
    await e.call('history', { op: 'undo' });
    expect(e.photo()).toEqual(['Open']);
  });

  it('but is one when it left part of its work behind', async () => {
    const e = targeted((add) => {
      add('half an edit');
      return no;
    });
    await e.call('add_adjustment', exposure(1));
    const before = e.photo();
    await e.call('add_adjustment', exposure(9, { on: 'subject' }));
    expect(e.photo()).toContain('half an edit');
    await e.call('history', { op: 'undo' });
    expect(e.photo()).toEqual(before);
  });
});

describe('an undo meant for one edit', () => {
  it('is kept back when another came in between', async () => {
    const doc = { editor: 'photoshop' as const, id: '5' };
    const e = photoshop(() => undefined);
    await e.call('add_adjustment', exposure(1));
    await e.call('add_adjustment', exposure(2));
    const photo = e.photo();
    const undo = photoshopAdapter.bindings.history!.undo!;
    const read = { names: photo, index: photo.length - 1 };
    const sent: string[] = [];
    const ctx: BindContext = {
      doc,
      undoableIs: 1,
      has: () => true,
      invoke: async (tool) => (sent.push(tool), ok),
      executeScript: async () => read,
    };
    await expect(undo.run({ steps: 1 }, ctx)).rejects.toThrow(/Another edit was made/);
    expect(sent).toEqual([]);
    expect(trackedHistory(doc)?.undo).toHaveLength(2);
    await undo.run({ steps: 1 }, { ...ctx, undoableIs: 2 });
    expect(sent).toEqual(['ps_undo']);
  });

  it('and in PhotoCraft', async () => {
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    const engine = new VerbEngine({
      adapters: [photocraftAdapter],
      has: () => true,
      previewsAllowed: () => false,
      invoke: async () => ok,
    });
    const doc = { editor: 'photocraft' as const, id: '0' };
    engine.remember(doc);
    for (const v of [1, 2]) await caller(engine)('add_adjustment', exposure(v));
    const at = fake.state.current;
    const undo = photocraftAdapter.bindings.history!.undo!;
    const ctx: BindContext = { doc, undoableIs: 1, has: () => true, invoke: async () => ok };
    await expect(undo.run({ steps: 1 }, ctx)).rejects.toThrow(/Another edit was made/);
    expect(fake.state.current).toBe(at);
    await undo.run({ steps: 1 }, { ...ctx, undoableIs: 2 });
    expect(fake.state.current).toBeLessThan(at);
  });
});

describe('conversations with PhotoCraft documents of their own', () => {
  it('each replace their own last edit, though the documents are numbered alike', async () => {
    const own = {
      a: fakePhotoCraft({ mode: 'headless' }),
      b: fakePhotoCraft({ mode: 'headless' }),
    };
    let who: keyof typeof own = 'a';
    const engine = new VerbEngine({
      adapters: [photocraftAdapter],
      has: () => true,
      previewsAllowed: () => false,
      invoke: async () => ok,
      sessionKey: () => who,
    });
    for (const key of ['a', 'b']) engine.remember({ editor: 'photocraft', id: '0' }, key);
    const call = (as: keyof typeof own, args: Args) => {
      who = as;
      return withPhotoCraft(own[as].backend, () => caller(engine)('add_adjustment', args));
    };
    await call('a', exposure(1));
    await call('b', exposure(1));
    const [a, b] = [own.a.state.current, own.b.state.current];
    const bSent = own.b.sent.length;

    const first = await call('a', exposure(2, again));
    expect(said(first), JSON.stringify(first.content)).toMatchObject({ replaced: true });
    expect(own.a.state.current).toBe(a);
    expect(own.b.sent).toHaveLength(bSent);

    const aSent = own.a.sent.length;
    const second = await call('b', exposure(3, again));
    expect(said(second), JSON.stringify(second.content)).toMatchObject({ replaced: true });
    expect(own.b.state.current).toBe(b);
    expect(own.a.sent).toHaveLength(aSent);
  });
});

describe('replace_last in PhotoCraft', () => {
  function photocraft() {
    const opts: Parameters<typeof fakePhotoCraft>[0] & object = {};
    const fake = fakePhotoCraft(opts);
    setPhotoCraft(fake.backend);
    const engine = new VerbEngine({
      adapters: [photocraftAdapter],
      has: () => true,
      previewsAllowed: () => false,
      invoke: async () => ok,
    });
    engine.remember({ editor: 'photocraft', id: '0' });
    return { call: caller(engine), fake, opts };
  }

  it('replaces the edit', async () => {
    const e = photocraft();
    await e.call('add_adjustment', exposure(1));
    const one = e.fake.state.current;
    const r = await e.call('add_adjustment', exposure(2, again));
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    expect(said(r)).toMatchObject({ replaced: true });
    expect(e.fake.state.current).toBe(one);
  });

  it('never redoes onto what a failed call left: the photo comes from the checkpoint', async () => {
    const e = photocraft();
    const first = await e.call('add_adjustment', exposure(1, { on: 'subject' }));
    expect(first.isError, JSON.stringify(first.content)).toBeFalsy();
    e.opts.classical = { selected: false, coverage: 0 };
    const at = e.fake.sent.length;
    const r = await e.call('add_adjustment', exposure(2, { ...again, on: 'subject' }));
    expect(r.isError).toBe(true);
    expect(said(r)).toMatchObject({ replaced: false, last_edit: 'kept' });
    expect(e.fake.sent.slice(at).map((s) => s.id)).toContain('history.selectSnapshot');
  });

  it('looks for another thing first, and takes nothing back when it is not there', async () => {
    const e = photocraft();
    await e.call('add_adjustment', exposure(1));
    const photo = [...e.fake.state.history];
    e.opts.classical = { selected: false, coverage: 0 };
    const at = e.fake.sent.length;
    const r = await e.call('add_adjustment', exposure(2, { ...again, on: 'subject' }));
    expect(r.isError).toBe(true);
    expect(said(r)).toMatchObject({ replaced: false });
    expect(e.fake.sent.slice(at).map((s) => s.id)).not.toContain('history.newSnapshot');
    expect(e.fake.state.history.slice(0, e.fake.state.current + 1)).toEqual(photo);
    // It is still the last edit.
    delete e.opts.classical;
    const next = await e.call('add_adjustment', exposure(2, { ...again, on: 'subject' }));
    expect(said(next)).toMatchObject({ replaced: true });
  });
});

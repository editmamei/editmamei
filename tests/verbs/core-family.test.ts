/**
 * The core family's pure pieces: counting a verb call's history states, Photoshop's gradient mask
 * from two points, GIMP's preview sizes, and the history tracker around calls.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  photoshopHistory,
  resetPhotoshopHistory,
  statesAdded,
  trackedHistory,
} from '@editmamei/verbs/families/core/ps-history.ts';
import { gradientArgs } from '@editmamei/verbs/families/core/photoshop.ts';
import { gimpPreviewSize } from '@editmamei/verbs/families/core/gimp.ts';
import { editorDetail } from '@editmamei/verbs/module.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { VerbError, type BindContext } from '@editmamei/verbs/types.ts';

describe('statesAdded', () => {
  const h = (names: string[], index = names.length - 1) => ({ names, index });

  it('counts the states a call added', () => {
    expect(statesAdded(h(['Open']), h(['Open', 'Curves', 'Mask']))).toBe(2);
    expect(statesAdded(h(['Open', 'A']), h(['Open', 'A']))).toBe(0);
  });

  it('still counts when Photoshop dropped its oldest states', () => {
    expect(statesAdded(h(['Open', 'A', 'B']), h(['B', 'C', 'D']))).toBe(2);
    expect(statesAdded(h(['Open', 'A', 'B']), h(['A', 'B', 'C']))).toBe(1);
  });

  it('counts from the current state when later ones were undone and replaced', () => {
    // Current was A; B (undone) is thrown away by the new call's C.
    expect(statesAdded(h(['Open', 'A', 'B'], 1), h(['Open', 'A', 'C']))).toBe(1);
  });

  it("can't tell when a snapshot is current or every old state is gone", () => {
    expect(statesAdded(h(['Open'], -1), h(['Open', 'A']))).toBeUndefined();
    expect(statesAdded(h(['Open', 'A']), h(['X', 'Y']))).toBeUndefined();
  });
});

describe('the Photoshop history tracker', () => {
  afterEach(() => resetPhotoshopHistory());
  const doc = { editor: 'photoshop' as const, id: '5' };

  /** A context whose history reads come from `reads`, in order. */
  function ctx(reads: { names: string[]; index: number }[]): BindContext {
    return {
      doc,
      has: () => true,
      invoke: async () => ({ content: [] }),
      executeScript: async () => reads.shift(),
    };
  }

  it('records each call, and drops the record when the history changed in between', async () => {
    const c = ctx([
      { names: ['Open'], index: 0 },
      { names: ['Open', 'Curves', 'Mask'], index: 2 },
      { names: ['Open', 'Curves', 'Mask'], index: 2 },
      { names: ['Open', 'Curves', 'Mask', 'Levels'], index: 3 },
      // Someone painted by hand before the third call.
      { names: ['Open', 'Curves', 'Mask', 'Levels', 'Brush'], index: 4 },
    ]);
    let mark = await photoshopHistory.before(doc, c);
    await photoshopHistory.after(doc, c, mark);
    mark = await photoshopHistory.before(doc, c);
    await photoshopHistory.after(doc, c, mark);
    expect(trackedHistory(doc)?.undo).toEqual([2, 1]);
    await photoshopHistory.before(doc, c);
    expect(trackedHistory(doc)).toBeUndefined();
  });

  it('records no call that added no state, so undo still reaches the one before', async () => {
    const c = ctx([
      { names: ['Open'], index: 0 },
      { names: ['Open', 'Curves'], index: 1 },
      // A refused call: the history is unchanged.
      { names: ['Open', 'Curves'], index: 1 },
      { names: ['Open', 'Curves'], index: 1 },
    ]);
    let mark = await photoshopHistory.before(doc, c);
    await photoshopHistory.after(doc, c, mark);
    mark = await photoshopHistory.before(doc, c);
    await photoshopHistory.after(doc, c, mark);
    expect(trackedHistory(doc)?.undo).toEqual([1]);
  });

  it('around a changing call: focus and the history before in one script, then one after', async () => {
    const scripts: string[] = [];
    const calls: string[] = [];
    const reads = [
      { history: { names: ['Open'], index: 0 } },
      { kept: false },
      { names: ['Open', 'Exposure 1'], index: 1 },
      {},
    ];
    const engine = new VerbEngine({
      adapters: [photoshopAdapter],
      invoke: async (tool) => {
        calls.push(tool);
        return { content: [{ type: 'text', text: 'ok' }] };
      },
      has: () => true,
      executeScript: async (body) => {
        scripts.push(body);
        return reads.shift();
      },
    });
    const verb = (n: string) => CORE_VERBS.find((v) => v.name === n)!;
    const r = await engine.call(verb('add_adjustment'), {
      document: 'ps:5',
      type: 'exposure',
      exposure: 0.5,
    });
    expect(r.isError).toBeFalsy();
    expect(calls).toEqual(['ps_add_adjustment_layer']);
    // Before (focus and history), keep the selection, after (history).
    expect(scripts).toHaveLength(3);
    expect(scripts[0]).toContain('var __fid=5;');
    expect(scripts[0]).toContain('historyStates');
    expect(trackedHistory(doc)?.undo).toEqual([1]);
    // close_photo: focus only; the closed document's record is dropped.
    scripts.length = 0;
    await engine.call(verb('close_photo'), { document: 'ps:5', save: false });
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).not.toContain('historyStates');
    expect(trackedHistory(doc)).toBeUndefined();
  });
});

describe('a history span around a whole call', () => {
  afterEach(() => resetPhotoshopHistory());
  const doc = { editor: 'photoshop' as const, id: '5' };

  /** A Photoshop whose history the calls move: `work` adds states as an interceptor's own calls would. */
  function photoshop() {
    const history = { names: ['Open'], index: 0 };
    const add = (name: string) => {
      history.names = [...history.names.slice(0, history.index + 1), name];
      history.index = history.names.length - 1;
    };
    const undone: number[] = [];
    const read = () => ({ names: [...history.names], index: history.index });
    const engine = new VerbEngine({
      adapters: [photoshopAdapter],
      invoke: async (tool, a) => {
        if (tool === 'ps_add_adjustment_layer') add('New Exposure Layer');
        if (tool === 'ps_undo') {
          undone.push(Number(a.steps));
          history.index -= Number(a.steps);
        }
        return { content: [{ type: 'text', text: 'ok' }] };
      },
      has: () => true,
      executeScript: async (body) =>
        body.includes('__fid') ? { history: read() } : body.includes('historyStates') ? read() : {},
    });
    const verb = (n: string) => CORE_VERBS.find((v) => v.name === n)!;
    return { engine, add, undone, verb };
  }

  it('counts the work around the call into it, so one undo takes back all of it', async () => {
    const { engine, add, undone, verb } = photoshop();
    const end = await engine.openSpan('ps:5');
    expect(end).toBeDefined();
    add('Delete Layer'); // before the call
    await engine.call(verb('add_adjustment'), { document: 'ps:5', type: 'exposure', exposure: 1 });
    add('New Hue/Saturation Layer'); // after it
    add('Name Change');
    await end!();
    expect(trackedHistory(doc)?.undo).toEqual([4]);
    const r = await engine.call(verb('history'), { document: 'ps:5', op: 'undo' });
    expect(r.isError).toBeFalsy();
    expect(undone).toEqual([4]);
  });

  it('without a span, work around the call is outside it, and undo refuses', async () => {
    const { engine, add, undone, verb } = photoshop();
    await engine.call(verb('add_adjustment'), { document: 'ps:5', type: 'exposure', exposure: 1 });
    add('New Hue/Saturation Layer');
    const r = await engine.call(verb('history'), { document: 'ps:5', op: 'undo' });
    expect(r.isError).toBe(true);
    expect(undone).toEqual([]);
  });

  it('opens one span at a time on a document, and none where no history is kept', async () => {
    const { engine } = photoshop();
    const end = await engine.openSpan('ps:5');
    expect(await engine.openSpan('ps:5')).toBeUndefined();
    await end!();
    await end!(); // ending twice is harmless
    expect(await engine.openSpan('ps:5')).toBeDefined();
    expect(await engine.openSpan('gimp:3')).toBeUndefined();
  });
});

describe('gradientArgs', () => {
  const size = { width: 1000, height: 500 };

  it('fades along a row or a column, measured from where the fade starts', () => {
    expect(gradientArgs([100, 250], [900, 250], size)).toEqual({
      op: 'gradient',
      fade_to: 'right',
      start: 0.1,
      end: 0.9,
      extent: 'canvas',
    });
    expect(gradientArgs([900, 250], [100, 250], size)).toMatchObject({
      fade_to: 'left',
      start: 0.1,
      end: 0.9,
    });
    expect(gradientArgs([500, 0], [500, 250], size)).toMatchObject({
      fade_to: 'bottom',
      start: 0,
      end: 0.5,
    });
  });

  it('refuses a diagonal and two equal points', () => {
    expect(() => gradientArgs([0, 0], [500, 400], size)).toThrow(VerbError);
    expect(() => gradientArgs([10, 10], [10, 10], size)).toThrow(/differ/);
  });
});

describe('status: each editor from its ping', () => {
  const ping = (structuredContent: Record<string, unknown>, text = 'Connected.') => ({
    content: [{ type: 'text' as const, text }],
    structuredContent,
  });

  it('reads the version, failed checks and update notice, and adds GIMP’s working notes', () => {
    const ps = editorDetail(
      'photoshop',
      ping(
        {
          version: '27.1',
          degraded: ['pingState'],
          update_available: { latest: '2.0.0' },
          notify_user: true,
        },
        'Connected to Photoshop 27.1. IMPORTANT — tell the user before continuing: Editmamei v2.0.0 is available.'
      )
    );
    expect(ps).toMatchObject({
      version: '27.1',
      degraded: ['pingState'],
      update_notice: 'IMPORTANT — tell the user before continuing: Editmamei v2.0.0 is available.',
      notes: [],
    });
    const gimp = editorDetail('gimp', ping({ gimp_version: '3.2.0', notify_user: false }));
    expect(gimp.version).toBe('3.2.0');
    expect(gimp).not.toHaveProperty('update_notice');
    expect(gimp.notes.join(' ')).toMatch(/\.xcf/);
  });

  it('keeps the session state an editor reports, and only a known one', () => {
    expect(
      editorDetail('gimp', ping({ gimp_version: '3.2.0', session_state: 'restarted' }))
    ).toMatchObject({ session_state: 'restarted' });
    expect(
      editorDetail('gimp', ping({ gimp_version: '3.2.0', session_state: 'asleep' }))
    ).not.toHaveProperty('session_state');
    expect(editorDetail('photoshop', ping({ version: '27.1' }))).not.toHaveProperty(
      'session_state'
    );
  });

  it('reports a missing or failed ping as no version, never as an error', () => {
    expect(editorDetail('photocraft', undefined)).toEqual({
      version: null,
      degraded: [],
      update_available: null,
      notes: [],
    });
  });
});

describe('gimpPreviewSize', () => {
  it('takes the smallest size GIMP renders that covers the request', () => {
    expect(gimpPreviewSize(undefined)).toBe(1024);
    expect(gimpPreviewSize(256)).toBe(512);
    expect(gimpPreviewSize(512)).toBe(512);
    expect(gimpPreviewSize(1500)).toBe(2048);
    expect(gimpPreviewSize(2048)).toBe(2048);
  });
});

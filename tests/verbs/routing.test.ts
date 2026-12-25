/**
 * Engine 2 routing: editor-tagged document ids, the router's order, its refusals, and the
 * engine's envelope and session memory.
 */
import { describe, expect, it } from 'vitest';
import { formatDoc, parseDoc } from '@editmamei/verbs/documents.ts';
import {
  defaultEditorFromEnv,
  defaultEditorSetting,
  parseEditor,
  Router,
} from '@editmamei/verbs/router.ts';
import { VerbEngine, envelope } from '@editmamei/verbs/engine.ts';
import { VerbError, type VerbSpec } from '@editmamei/verbs/types.ts';
import { fakeAdapter } from './helpers.ts';

const docVerb: VerbSpec = {
  name: 'paint_it',
  family: 'editing',
  title: 't',
  description: 'd',
  opField: 'op',
  ops: [
    { name: 'red', consistency: 'exact' },
    { name: 'blue', consistency: 'exact' },
    { name: 'list', consistency: 'n/a', scope: 'none' },
  ],
  input: {
    type: 'object',
    properties: { amount: { type: 'number', description: 'How much, 0-10.' } },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: [],
};
const freeVerb: VerbSpec = {
  ...docVerb,
  name: 'make_it',
  opField: undefined,
  ops: [{ name: 'default', consistency: 'n/a' }],
  scope: 'none',
};

function code(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return undefined;
}

describe('document ids', () => {
  it('formats and parses editor-tagged ids', () => {
    expect(formatDoc({ editor: 'photoshop', id: '12' })).toBe('ps:12');
    expect(formatDoc({ editor: 'gimp', id: '3' })).toBe('gimp:3');
    expect(formatDoc({ editor: 'photocraft', id: '0' })).toBe('pc:0');
    expect(parseDoc('gimp:3', ['photoshop', 'gimp'])).toEqual({ editor: 'gimp', id: '3' });
    expect(parseDoc(undefined, [])).toBeUndefined();
    expect(parseDoc('', [])).toBeUndefined();
  });

  it('reads a bare id as the only loaded editor, and refuses it when several are loaded', () => {
    expect(parseDoc(7, ['photoshop'])).toEqual({ editor: 'photoshop', id: '7' });
    expect(parseDoc('7', ['gimp'])).toEqual({ editor: 'gimp', id: '7' });
    expect(code(() => parseDoc('7', ['photoshop', 'gimp']))).toBe('ambiguous_document');
  });

  it('refuses an unknown prefix and a non-string', () => {
    expect(code(() => parseDoc('lr:1', ['photoshop']))).toBe('bad_input');
    expect(code(() => parseDoc({}, ['photoshop']))).toBe('bad_input');
  });

  it('parses the editor argument and the default editor setting', () => {
    expect(parseEditor('gimp')).toBe('gimp');
    expect(parseEditor(undefined)).toBeUndefined();
    expect(code(() => parseEditor('lightroom'))).toBe('bad_input');
    expect(defaultEditorFromEnv({ EDITMAMEI_DEFAULT_EDITOR: ' GIMP ' })).toBe('gimp');
    expect(defaultEditorFromEnv({ EDITMAMEI_DEFAULT_EDITOR: 'nope' })).toBeUndefined();
  });

  it('lets the env var win over the saved setting, and reads the setting live', () => {
    let saved: 'gimp' | undefined = 'gimp';
    expect(defaultEditorSetting({}, () => saved)).toBe('gimp');
    expect(defaultEditorSetting({ EDITMAMEI_DEFAULT_EDITOR: 'photoshop' }, () => saved)).toBe(
      'photoshop'
    );
    saved = undefined;
    expect(defaultEditorSetting({}, () => saved)).toBeUndefined();
  });
});

describe('router', () => {
  const ps = fakeAdapter('photoshop', { paint_it: ['red', 'list'], make_it: ['default'] });
  const gimp = fakeAdapter('gimp', { paint_it: ['red', 'blue', 'list'], make_it: ['default'] });
  const all = new Set([
    'photoshop_ping',
    'gimp_ping',
    'photoshop_paint_it',
    'gimp_paint_it',
    'photoshop_make_it',
    'gimp_make_it',
  ]);

  it('lists loaded editors in quality order', () => {
    const r = new Router([gimp, ps], (t) => all.has(t));
    expect(r.loaded()).toEqual(['photoshop', 'gimp']);
  });

  it('routes a document to its own editor, and refuses a contradicting editor', () => {
    const r = new Router([ps, gimp], (t) => all.has(t));
    expect(r.route(docVerb, 'red', { doc: { editor: 'gimp', id: '1' } }).editor).toBe('gimp');
    expect(
      code(() => r.route(docVerb, 'red', { doc: { editor: 'gimp', id: '1' }, editor: 'photoshop' }))
    ).toBe('bad_input');
  });

  it('refuses an op the document editor lacks, naming the editors that can', () => {
    const r = new Router([ps, gimp], (t) => all.has(t));
    try {
      r.route(docVerb, 'blue', { doc: { editor: 'photoshop', id: '1' } });
      expect.unreachable();
    } catch (e) {
      expect((e as VerbError).code).toBe('unsupported_op');
      expect((e as VerbError).extra.can_run_in).toEqual(['gimp']);
    }
  });

  it('asks which document when several editors are loaded and nothing says which', () => {
    const r = new Router([ps, gimp], (t) => all.has(t));
    expect(code(() => r.route(docVerb, 'red', {}))).toBe('ambiguous_document');
    expect(r.route(docVerb, 'red', { recent: { editor: 'gimp', id: '4' } }).editor).toBe('gimp');
  });

  it('a per-op scope of none skips the document question', () => {
    const r = new Router([ps, gimp], (t) => all.has(t));
    expect(r.route(docVerb, 'list', {}).editor).toBe('photoshop');
  });

  it('for non-document verbs: default editor, then recent, then quality order', () => {
    const r = new Router(
      [ps, gimp],
      (t) => all.has(t),
      () => 'gimp'
    );
    expect(r.route(freeVerb, 'default', {}).why).toBe('your default editor');
    const r2 = new Router([ps, gimp], (t) => all.has(t));
    expect(r2.route(freeVerb, 'default', { recent: { editor: 'gimp', id: '1' } }).editor).toBe(
      'gimp'
    );
    expect(r2.route(freeVerb, 'default', {}).editor).toBe('photoshop');
  });

  it('keeps the editor you were working in after its document closed, but not the document', () => {
    const r = new Router([ps, gimp], (t) => all.has(t));
    const route = r.route(freeVerb, 'default', { recentEditor: 'gimp' });
    expect(route.editor).toBe('gimp');
    expect(route.why).toBe('the editor you were working in');
    expect(code(() => r.route(docVerb, 'red', { recentEditor: 'gimp' }))).toBe(
      'ambiguous_document'
    );
  });

  it('reports no editor, an unloaded editor, and a Pro-only op', () => {
    expect(code(() => new Router([ps], () => false).route(freeVerb, 'default', {}))).toBe(
      'editor_unavailable'
    );
    const r = new Router([ps, gimp], (t) => t === 'photoshop_ping' || t === 'photoshop_make_it');
    expect(code(() => r.route(freeVerb, 'default', { editor: 'gimp' }))).toBe('editor_unavailable');
    const pro = fakeAdapter('photoshop', { make_it: ['default'] }, [], () => 'ps_batch');
    const r3 = new Router([pro], (t) => t === 'photoshop_ping');
    expect(code(() => r3.route(freeVerb, 'default', {}))).toBe('needs_pro');
  });
});

describe('an editor that is loaded but not on this computer', () => {
  const ops = { paint_it: ['red', 'list'], make_it: ['default'] };
  const adapters = (['photoshop', 'gimp', 'photocraft'] as const).map((e) => fakeAdapter(e, ops));
  const router = (
    installed: string[],
    loaded = ['photoshop', 'gimp', 'photocraft'],
    saved?: 'photoshop' | 'photocraft'
  ) =>
    new Router(
      adapters,
      (tool) => loaded.some((e) => tool.startsWith(`${e}_`)),
      () => saved,
      (e) => !installed.includes(e)
    );

  it('opens a photo in the only editor there is, whichever it is', () => {
    for (const only of ['photoshop', 'gimp', 'photocraft']) {
      const r = router([only]);
      expect(r.here()).toEqual([only]);
      expect(r.route(freeVerb, 'default', {}).editor).toBe(only);
      const doc = r.route(docVerb, 'red', {});
      expect(doc.editor).toBe(only);
      expect(doc.why).toBe('the only editor on this computer');
    }
  });

  it('chooses among the ones that are here, in the usual order', () => {
    expect(router(['gimp', 'photocraft']).route(freeVerb, 'default', {}).editor).toBe('gimp');
    const all = router(['photoshop', 'gimp', 'photocraft']);
    expect(all.route(freeVerb, 'default', {}).editor).toBe('photoshop');
    try {
      router(['gimp', 'photocraft']).route(docVerb, 'red', {});
      expect.unreachable();
    } catch (e) {
      expect((e as VerbError).code).toBe('ambiguous_document');
      expect((e as VerbError).message).toContain('(GIMP, PhotoCraft)');
    }
  });

  it('is still reached by name, by its document, and as the saved default', () => {
    const r = router(['photocraft']);
    expect(r.route(freeVerb, 'default', { editor: 'photoshop' }).editor).toBe('photoshop');
    expect(r.route(docVerb, 'red', { doc: { editor: 'gimp', id: '1' } }).editor).toBe('gimp');
    const saved = router(['photocraft'], undefined, 'photoshop');
    expect(saved.route(freeVerb, 'default', {}).editor).toBe('photoshop');
  });

  it('counts every loaded editor when none was found, so the call still names a reason', () => {
    const r = router([], ['photoshop']);
    expect(r.here()).toEqual(['photoshop']);
    expect(r.route(docVerb, 'red', {}).why).toBe('the only editor loaded');
  });

  it('waits for the search only when there are several editors to choose from', async () => {
    let missing = false;
    let looked = 0;
    const engineWith = (editors: string[]) =>
      new VerbEngine({
        adapters,
        invoke: async () => ({ content: [] }),
        has: (tool) => editors.some((e) => tool.startsWith(`${e}_`)),
        missing: (e) => e === 'photoshop' && missing,
        lookedForEditors: async () => {
          looked++;
          missing = true;
        },
      });
    const both = await engineWith(['photoshop', 'photocraft']).call(freeVerb, {});
    expect((both.structuredContent as { editor: string }).editor).toBe('photocraft');
    expect(looked).toBe(1);
    missing = false;
    const one = await engineWith(['photoshop']).call(freeVerb, {});
    expect((one.structuredContent as { editor: string }).editor).toBe('photoshop');
    expect(looked).toBe(1);
    // Nothing to choose: the call says where it goes.
    const e = engineWith(['photoshop', 'photocraft']);
    await e.call(freeVerb, { editor: 'photocraft' });
    await e.call(docVerb, { op: 'red', document: 'pc:3' });
    expect(looked).toBe(1);
    await e.call(docVerb, { op: 'red', document: '3' });
    expect(looked).toBe(2);
  });
});

describe('engine', () => {
  function engine(docs = [{ id: '5', name: 'a.psd', active: true }]) {
    const ps = fakeAdapter(
      'photoshop',
      { paint_it: ['red', 'list'], close_photo: ['default'] },
      docs
    );
    const has = (t: string) => t.startsWith('photoshop_');
    return {
      ps,
      e: new VerbEngine({ adapters: [ps], invoke: async () => ({ content: [] }), has }),
    };
  }
  const closeVerb: VerbSpec = {
    ...docVerb,
    name: 'close_photo',
    opField: undefined,
    ops: [{ name: 'default', consistency: 'n/a' }],
  };

  it('reports a changing call made only of direct scripts, and no other call', async () => {
    const ps = fakeAdapter('photoshop', { paint_it: ['red', 'blue'] }, [
      { id: '5', name: 'a.psd', active: true },
    ]);
    const ok = { content: [{ type: 'text' as const, text: 'ok' }] };
    ps.bindings.paint_it!.red!.run = async (_a, ctx) => {
      await ctx.executeScript!('1');
      return ok;
    };
    ps.bindings.paint_it!.blue!.run = async (_a, ctx) => {
      await ctx.executeScript!('1');
      await ctx.invoke('photoshop_paint_it', {});
      return ok;
    };
    const work: string[] = [];
    const e = new VerbEngine({
      adapters: [ps],
      invoke: async () => ok,
      has: (t) => t.startsWith('photoshop_'),
      executeScript: async () => ({}),
      onScriptWork: (editor) => work.push(editor),
    });
    await e.call(docVerb, { op: 'red' });
    expect(work).toEqual(['photoshop']);
    // A tool ran: that inner call records the work itself.
    await e.call(docVerb, { op: 'blue' });
    // A read verb, and a failed call, are not work.
    await e.call({ ...docVerb, activity: 'read' }, { op: 'red' });
    ps.bindings.paint_it!.red!.run = async (_a, ctx) => {
      await ctx.executeScript!('1');
      return { ...ok, isError: true };
    };
    await e.call(docVerb, { op: 'red' });
    expect(work).toEqual(['photoshop']);
  });

  it('runs deferred steps after the binding, last first, even when it throws', async () => {
    const { ps, e } = engine();
    const order: string[] = [];
    ps.bindings.paint_it!.red!.run = async (_a, ctx) => {
      ctx.defer!(async () => void order.push('first'));
      ctx.defer!(async () => {
        order.push('second');
        throw new Error('ignored');
      });
      order.push('run');
      return { content: [{ type: 'text', text: 'ok' }] };
    };
    const r = await e.call(docVerb, { op: 'red' });
    expect(r.isError).toBeFalsy();
    expect(order).toEqual(['run', 'second', 'first']);

    order.length = 0;
    ps.bindings.paint_it!.red!.run = async (_a, ctx) => {
      ctx.defer!(async () => void order.push('cleanup'));
      throw new Error('edit failed');
    };
    await e.call(docVerb, { op: 'red' }).catch(() => undefined);
    expect(order).toEqual(['cleanup']);
  });

  it("uses the editor's active document, focuses it, and wraps the result", async () => {
    const { ps, e } = engine();
    const r = await e.call(docVerb, { op: 'red', amount: 3 });
    expect(r.isError).toBeFalsy();
    expect(ps.focused).toEqual([{ editor: 'photoshop', id: '5' }]);
    expect(r.content?.[0]).toEqual({
      type: 'text',
      text: '[Photoshop ps:5] (the only editor loaded)',
    });
    const sc = r.structuredContent as Record<string, unknown>;
    expect(sc).toMatchObject({
      editor: 'photoshop',
      document: 'ps:5',
      routed_because: 'the only editor loaded',
    });
    expect((sc.ran as { args: unknown }).args).toEqual({ op: 'red', amount: 3 });
    expect(e.recentDocument).toEqual({ editor: 'photoshop', id: '5' });
  });

  it('strips document and editor before the binding sees the call', async () => {
    const { e } = engine();
    const r = await e.call(docVerb, { op: 'red', document: 'ps:9', editor: 'photoshop' });
    const ran = (r.structuredContent as { ran: { args: unknown; doc: unknown } }).ran;
    expect(ran.args).toEqual({ op: 'red' });
    expect(ran.doc).toEqual({ editor: 'photoshop', id: '9' });
  });

  it('refuses a missing or unknown op as bad_input', async () => {
    const { e } = engine();
    expect((await e.call(docVerb, {})).structuredContent).toMatchObject({ code: 'bad_input' });
    expect((await e.call(docVerb, { op: 'green' })).structuredContent).toMatchObject({
      code: 'bad_input',
    });
  });

  it('says so when no document is open, or several and none active', async () => {
    expect((await engine([]).e.call(docVerb, { op: 'red' })).structuredContent).toMatchObject({
      code: 'no_document',
    });
    const two = [
      { id: '1', name: 'a', active: false },
      { id: '2', name: 'b', active: false },
    ];
    expect((await engine(two).e.call(docVerb, { op: 'red' })).structuredContent).toMatchObject({
      code: 'ambiguous_document',
    });
  });

  it('runs a scope-none op without any document', async () => {
    const { ps, e } = engine([]);
    const r = await e.call(docVerb, { op: 'list' });
    expect(r.isError).toBeFalsy();
    expect(ps.focused).toEqual([]);
  });

  it('forgets a document once it is closed', async () => {
    const { e } = engine();
    await e.call(docVerb, { op: 'red' });
    await e.call(closeVerb, { document: 'ps:5' });
    expect(e.recentDocument).toBeUndefined();
  });
});

describe('envelope', () => {
  const content = [{ type: 'text' as const, text: 'Error in ps_path: No path named "x".' }];
  const texts = (isError: boolean) =>
    envelope({ content, isError }, 'photoshop', undefined, 'you asked for it').content.map((c) =>
      c.type === 'text' ? c.text : c.type
    );

  it('leads a success with the routing note', () => {
    expect(texts(false)[0]).toBe('[Photoshop] (you asked for it)');
  });

  it('leads a failure with the error, the note after it', () => {
    expect(texts(true)).toEqual([
      'Error in path: No path named "x".',
      '[Photoshop] (you asked for it)',
    ]);
  });
});

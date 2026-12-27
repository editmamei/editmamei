/**
 * `replace_last` (src/verbs/correct/last.ts): an edit made again in one call. An editor here keeps
 * its edits as a list, so each case can say what is on the photo afterwards.
 */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { VerbError, type Binding, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { verbNamed, type Args } from './probe.ts';

useSessionLogSandbox();

const ok = (sc: Args = {}): ToolResult => ({
  content: [{ type: 'text', text: 'ok' }],
  structuredContent: sc,
});
const failed = (text: string): ToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});

interface Setup {
  /** Stands in for an edit: what it does to the list, or how it fails. */
  edit?: (args: Args, photo: string[]) => ToolResult | undefined;
  /** History ops that fail, with the text. */
  history?: Record<string, string>;
  noUndo?: boolean;
  session?: () => string;
}

function editor({ edit, history = {}, noUndo, session }: Setup = {}) {
  let photo: string[] = [];
  let redo: string[] = [];
  const kept = new Map<string, string[]>();
  const did: string[] = [];
  const bind = (run: Binding['run']): Binding => ({ tool: 'photoshop_any', run });
  const step = (op: string, run: (a: Args) => ToolResult) =>
    bind(async (a) => {
      did.push(op);
      return history[op] ? failed(history[op]) : run(a);
    });
  const editing = (verb: string, op: string) =>
    bind(async (a) => {
      const own = edit?.(a, photo);
      if (own) return own;
      photo.push(`${verb} ${op} ${Object.values(a).at(-1)}`);
      redo = [];
      return ok();
    });
  const ops = (verb: string, names: string[]) =>
    Object.fromEntries(names.map((o) => [o, editing(verb, o)]));
  const adapter: EditorAdapter = {
    editor: 'photoshop',
    presenceTool: 'photoshop_ping',
    listDocuments: async () => [{ id: '1', name: 'a.jpg', active: true }],
    ...(noUndo ? {} : { undoable: () => photo.length }),
    bindings: {
      add_adjustment: ops('add_adjustment', ['exposure', 'curves']),
      crop: ops('crop', ['default']),
      text: ops('text', ['create', 'set']),
      manage_filters: { list: bind(async () => ok()) },
      export_photo: { default: bind(async () => ok()) },
      history: noUndo
        ? {}
        : {
            undo: step('undo', () => {
              if (!photo.length) return failed('nothing to undo');
              redo.push(photo.pop()!);
              return ok();
            }),
            redo: step('redo', () => {
              if (!redo.length) return failed('nothing to redo');
              photo.push(redo.pop()!);
              return ok();
            }),
            checkpoint: step('checkpoint', () => {
              kept.set('cp', [...photo]);
              return ok({ checkpoint_id: 'cp' });
            }),
            restore: step('restore', () => {
              photo = [...kept.get('cp')!];
              return ok();
            }),
            delete: step('delete', () => {
              kept.delete('cp');
              return ok();
            }),
          },
    },
  };
  const engine = new VerbEngine({
    adapters: [adapter],
    invoke: async () => ok(),
    has: () => true,
    ...(session ? { sessionKey: session } : {}),
  });
  engine.remember({ editor: 'photoshop', id: '1' });
  const call = async (verb: string, args: Args) => {
    const r = await engine.call(verbNamed(verb), args);
    return {
      error: r.isError === true,
      text: r.content.map((c) => ('text' in c ? String(c.text) : '')).join('\n'),
      sc: (r.structuredContent ?? {}) as Args,
    };
  };
  return {
    call,
    engine,
    did,
    kept,
    photo: () => photo,
    byHand: (name: string) => photo.push(name),
    loseRedo: () => (redo = []),
  };
}

const exposure = (v: number, more: Args = {}) => ({ type: 'exposure', exposure: v, ...more });
const again = { replace_last: true };

describe('replace_last', () => {
  it('takes the last edit back and makes this one in its place', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(2, again));
    expect(r.error, r.text).toBe(false);
    expect(e.photo()).toEqual(['add_adjustment exposure 2']);
    expect(e.did).toEqual(['checkpoint', 'undo', 'delete']);
    expect(e.kept.size).toBe(0);
    expect(r.sc).toMatchObject({ replaced: true });
    expect(r.text).toContain('in place of the last edit (add_adjustment type=exposure)');
  });

  it('works over and over, and with another op of the same verb', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    await e.call('add_adjustment', exposure(2, again));
    await e.call('add_adjustment', { type: 'curves', preset: 's_curve_light', ...again });
    expect(e.photo()).toEqual([expect.stringMatching(/^add_adjustment curves /)]);
  });

  it('says so when nearly the same edit is made and replaced again and again', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    await e.call('add_adjustment', exposure(1.1, again));
    const r = await e.call('add_adjustment', exposure(1.2, again));
    expect(r.text).toContain('2 times in a row');
  });

  it('false, or the word for it, is an ordinary call', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    await e.call('add_adjustment', exposure(2, { replace_last: false }));
    await e.call('add_adjustment', exposure(3, { replace_last: 'false' }));
    expect(e.photo()).toHaveLength(3);
    expect(e.did).toEqual([]);
    await e.call('add_adjustment', exposure(4, { replace_last: 'true' }));
    expect(e.photo().at(-1)).toBe('add_adjustment exposure 4');
    expect(e.photo()).toHaveLength(3);
  });
});

describe('replace_last never takes back anything else', () => {
  const refusesFor = async (e: ReturnType<typeof editor>, args: Args, verb = 'add_adjustment') => {
    const before = [...e.photo()];
    const r = await e.call(verb, args);
    expect(r.error).toBe(true);
    expect(e.photo()).toEqual(before);
    expect(e.did).not.toContain('undo');
    expect(r.sc.replaced).toBe(false);
    return r.text;
  };

  it('with no edit before it', async () => {
    expect(await refusesFor(editor(), exposure(1, again))).toContain('Nothing was changed');
  });

  it('when another verb came after', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    await e.call('crop', { region: { x: 0, y: 0, width: 9, height: 9 } });
    expect(await refusesFor(e, exposure(2, again))).toContain('the last edit was crop');
  });

  it('when something was done by hand after', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    e.byHand('a brush stroke');
    await refusesFor(e, exposure(2, again));
  });

  it('not after a call that only looks or saves', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    await e.call('manage_filters', { op: 'list' });
    await e.call('export_photo', { file_path: 'C:/out/a.jpg' });
    const r = await e.call('add_adjustment', exposure(2, again));
    expect([r.error, r.sc.replaced], r.text).toEqual([false, true]);
    expect(e.photo()).toHaveLength(1);
  });

  it('when the last call left nothing to undo', async () => {
    const e = editor({ edit: (a) => (a.exposure === 0 ? ok() : undefined) });
    await e.call('add_adjustment', exposure(1));
    await e.call('add_adjustment', exposure(0));
    await refusesFor(e, exposure(2, again));
  });

  it('when another conversation made it', async () => {
    let who = 'a';
    const e = editor({ session: () => who });
    for (const s of ['a', 'b']) e.engine.remember({ editor: 'photoshop', id: '1' }, s);
    await e.call('add_adjustment', exposure(1));
    who = 'b';
    await refusesFor(e, exposure(2, again));
    who = 'a';
    expect((await e.call('add_adjustment', exposure(2, again))).error).toBe(false);
  });

  it('after a redo or a restore', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    await e.call('history', { op: 'undo' });
    await e.call('history', { op: 'redo' });
    e.did.length = 0;
    await refusesFor(e, exposure(2, again));
  });

  it('in an editor without undo', async () => {
    const e = editor({ noUndo: true });
    await e.call('add_adjustment', exposure(1));
    expect(await refusesFor(e, exposure(2, again))).toContain('has no undo here');
  });

  it('when what it says is neither yes nor no', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(2, { replace_last: 'maybe' }));
    expect(r.error).toBe(true);
    expect(e.photo()).toHaveLength(1);
  });

  it('when the photo can’t be kept safe first', async () => {
    const e = editor({ history: { checkpoint: 'the scratch disk is full' } });
    await e.call('add_adjustment', exposure(1));
    expect(await refusesFor(e, exposure(2, again))).toContain('the scratch disk is full');
  });

  it('when another call edits the photo while it is being kept', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    const [r] = await Promise.all([
      e.call('add_adjustment', exposure(2, again)),
      e.call('crop', { region: { x: 0, y: 0, width: 9, height: 9 } }),
    ]);
    expect(e.photo()).toContain('add_adjustment exposure 1');
    expect(r.sc.replaced).toBe(false);
  });

  it('when the call itself is wrong', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    const text = await refusesFor(e, { type: 'saturation', ...again });
    expect(text).toContain('The last edit is still there.');
  });
});

describe('replace_last where there is nothing to replace', () => {
  it('makes the edit when the last one was undone already', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    await e.call('history', { op: 'undo' });
    const r = await e.call('add_adjustment', exposure(2, again));
    expect(r.error, r.text).toBe(false);
    expect(e.photo()).toEqual(['add_adjustment exposure 2']);
    expect(e.did).toEqual(['undo']);
    expect(r.sc.replaced).toBe(false);
  });

  it('keeps the edit that a re-tune, or an op on it, changes', async () => {
    const e = editor();
    await e.call('add_adjustment', exposure(1));
    await e.call('add_adjustment', exposure(2, { edit: 'Exposure 1', ...again }));
    await e.call('text', { op: 'create', text: 'Hi' });
    await e.call('text', { op: 'set', layer: 'Hi', text: 'Ho', ...again });
    expect(e.photo()).toHaveLength(4);
    expect(e.did).toEqual([]);
  });
});

describe('replace_last when the new edit fails', () => {
  const fails = (a: Args) => (a.exposure === 9 ? failed('that went wrong') : undefined);

  it('puts the old one back, which can still be replaced', async () => {
    const e = editor({ edit: fails });
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(9, again));
    expect(r.error).toBe(true);
    expect(e.photo()).toEqual(['add_adjustment exposure 1']);
    expect(e.did).toEqual(['checkpoint', 'undo', 'redo', 'delete']);
    expect(r.sc).toMatchObject({ replaced: false, last_edit: 'kept' });
    expect((await e.call('add_adjustment', exposure(2, again))).error).toBe(false);
    expect(e.photo()).toEqual(['add_adjustment exposure 2']);
  });

  it('from the checkpoint when the failed call left nothing to redo', async () => {
    const e = editor({
      edit: (a) => {
        if (a.exposure === 9) e.loseRedo();
        return fails(a);
      },
    });
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(9, again));
    expect(e.photo()).toEqual(['add_adjustment exposure 1']);
    expect(e.did).toEqual(['checkpoint', 'undo', 'redo', 'restore', 'delete']);
    expect(r.sc.last_edit).toBe('kept');
  });

  it('keeps the checkpoint and names it when neither works', async () => {
    const e = editor({ edit: fails, history: { redo: 'no', restore: 'no' } });
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(9, again));
    expect(r.sc.last_edit).toBe('taken_back');
    expect(r.text).toContain('checkpoint_id=cp');
    expect(e.kept.size).toBe(1);
  });

  it('puts nothing back when the editor stopped answering, as the edit may be there', async () => {
    const e = editor({
      edit: (a) => (a.exposure === 9 ? failed('Photoshop did not answer within 60 s') : undefined),
    });
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(9, again));
    expect(e.did).not.toContain('redo');
    expect(r.sc).toMatchObject({ replaced: false, last_edit: 'taken_back' });
    expect(r.text).toContain('look at the photo');
    expect(r.sc.checkpoint_id).toBe('cp');
    // Sent again, it would come on top of one that may be there.
    const count = e.photo().length;
    expect((await e.call('add_adjustment', exposure(2, again))).error).toBe(true);
    expect(e.photo()).toHaveLength(count);
  });

  it('makes no edit when the undo fails or is not answered', async () => {
    for (const [text, says] of [
      ['history changed', 'could not be taken back. history changed'],
      ['the call timed out', 'Look at the photo first'],
    ]) {
      const e = editor({ history: { undo: text! } });
      await e.call('add_adjustment', exposure(1));
      const r = await e.call('add_adjustment', exposure(2, again));
      expect(r.error).toBe(true);
      expect(r.text).toContain(says);
      expect(e.photo()).toEqual(['add_adjustment exposure 1']);
    }
  });

  it('passes on a refusal thrown after the undo the same way', async () => {
    const e = editor({
      edit: (a) => {
        if (a.exposure === 9) throw new VerbError('no such thing', 'edit_failed');
        return undefined;
      },
    });
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(9, again));
    expect(r.text).toContain('no such thing');
    expect(e.photo()).toEqual(['add_adjustment exposure 1']);
  });
});

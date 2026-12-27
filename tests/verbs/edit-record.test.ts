/**
 * What the engine records of a photo's edits, and what it may take back or put back on the strength
 * of that record.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { restoreScript } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import type { Binding, DocRef, EditorAdapter } from '@editmamei/verbs/types.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { relightLayer, RELIGHT } from '@editmamei/editors/photocraft/relight.ts';
import { fakePhotoCraft, type FakeLayer } from '../fixtures/photocraft-fake.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { verbNamed, type Args } from './probe.ts';

useSessionLogSandbox();
afterEach(() => setPhotoCraft(undefined));

const ok = (sc: Args = {}): ToolResult => ({
  content: [{ type: 'text', text: 'ok' }],
  structuredContent: sc,
});
const failed = (text: string): ToolResult => ({
  content: [{ type: 'text', text }],
  isError: true,
});
const exposure = (v: number, more: Args = {}) => ({ type: 'exposure', exposure: v, ...more });
const again = { replace_last: true };
const crop = { region: { x: 0, y: 0, width: 9, height: 9 } };

const said = (r: ToolResult) => (r.structuredContent ?? {}) as Args;
const textOf = (r: ToolResult) => r.content.map((c) => ('text' in c ? c.text : '')).join('\n');

interface Setup {
  /** Stands in for an exposure edit's answer, after it has reached the photo. */
  answer?: (exposure: number) => ToolResult | undefined;
  /** Runs while a checkpoint is being made. */
  onCheckpoint?: (engine: VerbEngine) => Promise<unknown>;
  focus?: () => void;
  sessionKey?: () => string | undefined;
}

/** An editor with two photos, each a list of its edits. */
function editor({ answer, onCheckpoint, focus, sessionKey }: Setup = {}) {
  const photos: Record<string, string[]> = { '1': [], '2': [] };
  const redo: Record<string, string[]> = { '1': [], '2': [] };
  const kept = new Map<string, string[]>();
  const did: string[] = [];
  const bind = (run: Binding['run']): Binding => ({ tool: 'photoshop_any', run });
  const edit = (name: string) =>
    bind(async (a, ctx) => {
      photos[ctx.doc!.id]!.push(`${name} ${a.exposure ?? ''}`.trim());
      redo[ctx.doc!.id] = [];
      return answer?.(a.exposure as number) ?? ok();
    });
  const step = (op: string, run: (id: string) => ToolResult | Promise<ToolResult>) =>
    bind(async (_a, ctx) => {
      did.push(op);
      return run(ctx.doc!.id);
    });
  const adapter: EditorAdapter = {
    editor: 'photoshop',
    presenceTool: 'photoshop_ping',
    listDocuments: async () => [
      { id: '1', name: 'a.jpg', active: true },
      { id: '2', name: 'b.jpg', active: false },
    ],
    ...(focus ? { focus: async (_doc: DocRef) => focus() } : {}),
    undoable: (doc) => photos[doc.id]!.length,
    bindings: {
      add_adjustment: { exposure: edit('exposure') },
      crop: { default: edit('crop') },
      history: {
        undo: step('undo', (id) => {
          redo[id]!.push(photos[id]!.pop()!);
          return ok();
        }),
        redo: step('redo', (id) => {
          if (!redo[id]!.length) return failed('nothing to redo');
          photos[id]!.push(redo[id]!.pop()!);
          return ok();
        }),
        checkpoint: step('checkpoint', async (id) => {
          kept.set('cp', [...photos[id]!]);
          await onCheckpoint?.(engine);
          return ok({ checkpoint_id: 'cp' });
        }),
        restore: step('restore', (id) => {
          photos[id] = [...kept.get('cp')!];
          return ok();
        }),
        delete: step('delete', () => {
          kept.delete('cp');
          return ok();
        }),
      },
    },
  };
  const engine: VerbEngine = new VerbEngine({
    adapters: [adapter],
    invoke: async () => ok(),
    has: () => true,
    ...(sessionKey ? { sessionKey } : {}),
  });
  engine.remember({ editor: 'photoshop', id: '1' });
  const call = (verb: string, args: Args) => engine.call(verbNamed(verb), args);
  return { call, photos, kept, did };
}

describe('restoreScript', () => {
  /** Runs the script over a document that has the snapshot `editmamei-one` and no other. */
  function run(name: string) {
    const did: string[] = [];
    const guides: unknown[] = [];
    let ref = '';
    const app = {
      activeDocument: {
        guides: {
          add: () => {
            const guide = { remove: () => guides.splice(guides.indexOf(guide), 1) };
            guides.push(guide);
            return guide;
          },
        },
        suspendHistory: (state: string, code: string) => {
          did.push(`state ${state}`);
          new Function('app', 'Direction', 'UnitValue', code)(app, {}, class {});
        },
      },
    };
    const result: unknown = new Function(
      'app',
      'ActionReference',
      'ActionDescriptor',
      'executeAction',
      'DialogModes',
      'charIDToTypeID',
      'stringIDToTypeID',
      restoreScript(name)
    )(
      app,
      class {
        putName(_class: string, n: string) {
          ref = n;
        }
      },
      class {
        putReference() {}
      },
      (event: string) => {
        if (ref !== 'editmamei-one') throw new Error('no such snapshot');
        did.push(`${event} ${ref}`);
      },
      {},
      (s: string) => s,
      (s: string) => s
    );
    return { result, did, guides };
  }

  it('selects the snapshot, then adds one history state that leaves no guide', () => {
    const r = run('editmamei-one');
    expect(r.did).toEqual(['slct editmamei-one', 'state Restore Checkpoint']);
    expect(r.guides).toEqual([]);
    expect(r.result).toEqual({ restored: 'editmamei-one' });
  });

  it('says a snapshot is missing, and adds nothing', () => {
    const r = run('editmamei-two');
    expect(r.result).toEqual({ missing: true });
    expect(r.did).toEqual([]);
  });
});

describe('replace_last keeps to its photo', () => {
  it.each([
    ['the one resolved when the call started', {}],
    ['the one the call named', { document: 'ps:1' }],
  ])('%s, when another call makes another photo current', async (_n, names) => {
    const e = editor({ onCheckpoint: (engine) => engine.call(verbNamed('crop'), other) });
    const other = { ...crop, document: 'ps:2' };
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(2, { ...again, ...names }));
    expect(said(r), textOf(r)).toMatchObject({ replaced: true });
    expect(e.photos['1']).toEqual(['exposure 2']);
    expect(e.photos['2']).toEqual(['crop']);
  });
});

describe('a call without a conversation key', () => {
  it('never replaces an edit made without one', async () => {
    const e = editor({ sessionKey: () => undefined });
    await e.call('add_adjustment', exposure(1, { document: 'ps:1' }));
    const r = await e.call('add_adjustment', exposure(2, { ...again, document: 'ps:1' }));
    expect(r.isError).toBe(true);
    expect(said(r).replaced).toBe(false);
    expect(e.photos['1']).toEqual(['exposure 1']);
    expect(e.did).toEqual([]);
  });
});

describe('the notes of a replaced edit', () => {
  const noted = (v: number) =>
    v === 9
      ? { ...failed('that went wrong'), structuredContent: { note: 'The layer was full.' } }
      : ok({ note: `Held to ${v}.` });

  it.each([
    ['made', 2, 'Held to 2.', 'in place of the last edit'],
    ['put back', 9, 'The layer was full.', 'The photo is as it was'],
  ])('are both kept when the new edit is %s', async (_n, v, first, second) => {
    const e = editor({ answer: noted });
    await e.call('add_adjustment', exposure(1));
    const r = await e.call('add_adjustment', exposure(v, again));
    expect(said(r).note).toContain(first);
    expect(said(r).note).toContain(second);
    expect(textOf(r)).toContain(second);
  });
});

describe('the count of edits made and taken back', () => {
  it('is as before when the replacement fails and the old edit is put back', async () => {
    const e = editor({ answer: (v) => (v === 9 ? failed('that went wrong') : undefined) });
    await e.call('add_adjustment', exposure(1));
    await e.call('history', { op: 'undo' });
    await e.call('add_adjustment', exposure(2));
    const r = await e.call('add_adjustment', exposure(9, again));
    expect(said(r)).toMatchObject({ last_edit: 'kept' });
    const undone = await e.call('history', { op: 'undo' });
    expect(textOf(undone)).toContain('2 times in a row');
  });
});

describe('replace_last when the editor cannot bring the photo forward', () => {
  it.each([
    ['for the checkpoint', 1],
    ['for the undo', 2],
  ])('%s: refuses, takes nothing back and leaves no checkpoint', async (_n, failing) => {
    let focused: number | undefined;
    const e = editor({
      focus: () => {
        if (focused !== undefined && ++focused === failing) throw new Error('the photo is busy');
      },
    });
    await e.call('add_adjustment', exposure(1));
    focused = 0;
    const r = await e.call('add_adjustment', exposure(2, again));
    expect(r.isError).toBe(true);
    expect(said(r).replaced).toBe(false);
    expect(textOf(r)).toContain('the photo is busy');
    expect(e.photos['1']).toEqual(['exposure 1']);
    expect(e.did).not.toContain('undo');
    expect(e.kept.size).toBe(0);
  });
});

function photocraft(opts: Parameters<typeof fakePhotoCraft>[0] & object = {}) {
  const fake = fakePhotoCraft(opts);
  setPhotoCraft(fake.backend);
  const engine = new VerbEngine({
    adapters: [photocraftAdapter],
    has: () => true,
    previewsAllowed: () => false,
    invoke: async () => ok(),
  });
  engine.remember({ editor: 'photocraft', id: '0' });
  const call = (verb: string, args: Args) => engine.call(verbNamed(verb), args);
  return { call, fake };
}

describe('closing a photo in PhotoCraft', () => {
  it('forgets the last edits of the photos it renumbers', async () => {
    const e = photocraft();
    const { documents } = e.fake.state;
    documents.push({ ...documents[1]!, index: 2, name: 'third.jpg' });
    const first = await e.call('add_adjustment', exposure(1, { document: 'pc:1' }));
    expect(first.isError, textOf(first)).toBeFalsy();
    const closed = await e.call('close_photo', { document: 'pc:0', save: false });
    expect(closed.isError, textOf(closed)).toBeFalsy();
    e.fake.state.documents = e.fake.state.documents.map((d) => ({ ...d, index: d.index - 1 }));
    // Work done outside the engine, so that photo 1 has as much to undo as the edit recorded.
    await e.fake.backend.editing(1);
    await e.fake.backend.run('by hand', [{ id: 'layer.new.layer', params: {} }]);
    expect(e.fake.backend.undoable(1)).toBe(1);
    const at = e.fake.sent.length;
    const layers = structuredClone(e.fake.state.layers);

    const r = await e.call('add_adjustment', exposure(2, { ...again, document: 'pc:1' }));
    expect(r.isError).toBe(true);
    expect(said(r).replaced).toBe(false);
    expect(e.fake.state.layers).toEqual(layers);
    expect(e.fake.commands().slice(at)).not.toContain('history.selectState');
  });
});

describe('a failed replacement in PhotoCraft', () => {
  it('leaves the photo as the checkpoint has it', async () => {
    const opts: Parameters<typeof fakePhotoCraft>[0] & object = {};
    const e = photocraft(opts);
    // The fake keeps no picture for a History row or a snapshot: kept here, per command sent.
    const rows: FakeLayer[][] = [];
    const snapshots = new Map<number, FakeLayer[]>();
    const push = e.fake.sent.push.bind(e.fake.sent);
    e.fake.sent.push = (command) => {
      const { state } = e.fake;
      rows[state.current] = structuredClone(state.layers);
      if (command.id === 'history.newSnapshot') {
        snapshots.set(state.nextSnapshot, structuredClone(state.layers));
      }
      if (command.id === 'history.selectState') {
        state.layers = structuredClone(rows[Number(command.params.state)]!);
      }
      if (command.id === 'history.selectSnapshot') {
        state.layers = structuredClone(snapshots.get(Number(command.params.snapshot))!);
      }
      return push(command);
    };

    await e.call('add_adjustment', exposure(1, { on: 'subject' }));
    const edited = structuredClone(e.fake.state.layers);
    expect(edited.map((l) => l.kind)).toContain('Adjustment');
    opts.classical = { selected: false, coverage: 0 };
    const r = await e.call('add_adjustment', exposure(2, { ...again, on: 'subject' }));
    expect(said(r)).toMatchObject({ replaced: false, last_edit: 'kept' });
    expect(e.fake.state.layers).toEqual(edited);
  });
});

describe('relight in PhotoCraft over live effects kept to a selection', () => {
  it('refuses a new relight filter, and changes nothing', async () => {
    const fake = fakePhotoCraft({ layers: [{ name: 'Photo', smart: true }] });
    const layer = fake.state.layers[0]!;
    layer.smartFilters!.push({
      command: 'filter.blur.gaussianBlur',
      params: {},
      visible: true,
      opacity: 1,
      blend: 'Normal',
    });
    layer.filterMask = true;
    const before = structuredClone(fake.state.layers);
    await expect(relightLayer(fake.backend, 0, undefined, {})).rejects.toThrow(
      /kept to an earlier selection/
    );
    expect(fake.commands()).not.toContain(RELIGHT);
    expect(fake.state.layers).toEqual(before);
  });
});

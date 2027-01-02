/**
 * A host registers its own editor list per engine instance (Connect: one editor, derived from
 * GIMP's bindings, with ops of its own). Its editor never shows in the built-in surface, and the
 * built-in editors never show in its.
 */
import { describe, expect, it } from 'vitest';
import type { ToolDefinition, ToolResult } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
import { OpRegistry } from '@editmamei/verbs/providers.ts';
import { EditorSet } from '@editmamei/verbs/editors.ts';
import type { EditorAdapter } from '@editmamei/verbs/types.ts';
import { MAX_REMEMBERED_SESSIONS, VerbEngine } from '@editmamei/verbs/engine.ts';
import { EDITOR_NOTES } from '@editmamei/verbs/module.ts';
import { VERBS_INSTRUCTIONS, verbsInstructions } from '@editmamei/verbs/instructions.ts';
import { forPlaces } from '@editmamei/verbs/places.ts';
import type { StepsTeam } from '@editmamei/verbs/steps.ts';

const CLOUD: EditorAdapter = {
  editor: 'cloud',
  presenceTool: 'cloud_ping',
  description: { label: 'Editmamei Cloud', prefix: 'cloud', place: 'hosted' },
  derive: { from: 'gimp' },
  bindings: {},
  listDocuments: async () => [{ id: '7', name: 'boat.jpg', active: true }],
};

function host(
  adapters: EditorAdapter[] | undefined,
  ops?: OpRegistry,
  extra: {
    stepsServedOnly?: boolean;
    stepsRefused?: string[];
    sessionKey?: () => string | undefined;
    missing?: (editor: string) => boolean;
    teamSettingsFollowed?: () => string[];
    stepsTeam?: () => StepsTeam;
    /** Runs as each tool underneath is called, before it answers. */
    onInvoke?: (name: string) => void;
    /** The tools underneath that are registered. */
    has?: (name: string) => boolean;
  } = {}
) {
  const { onInvoke, has, ...options } = extra;
  const registered = new Map<string, ToolDefinition>();
  const calls: string[] = [];
  const h = {
    abi: 3,
    registerTools: (defs: ToolDefinition[]) => {
      for (const d of defs) registered.set(d.tool.name, d);
    },
    invokeTool: async (name: string): Promise<ToolResult> => {
      calls.push(name);
      onInvoke?.(name);
      if (name === 'gimp_open_document') {
        return { content: [{ type: 'text', text: 'Opened.' }], structuredContent: { image: 7 } };
      }
      return { content: [{ type: 'text', text: `${name} ran.` }], structuredContent: {} };
    },
    executeScript: async () => undefined,
    // GIMP's tools are registered underneath, as on Connect; the host's presence tool too.
    hasTool: (n: string) =>
      registered.has(n) || (has ? has(n) : n.startsWith('gimp_') || n === 'cloud_ping'),
  } as unknown as HostApi;
  const m = createVerbsModule({ spec: () => undefined, adapters, ops, ...options });
  m.register(h);
  return { registered, calls, m };
}

const text = (r: ToolResult) =>
  r.content.map((c) => ('text' in c && typeof c.text === 'string' ? c.text : '')).join('\n');
const props = (d: ToolDefinition | undefined) =>
  (d?.tool.inputSchema.properties ?? {}) as Record<
    string,
    { enum?: string[]; description?: string }
  >;

describe('a host editor list', () => {
  it('offers its own document ids, and no editor to pick where it is the only one', async () => {
    const { registered } = host([CLOUD]);
    expect(props(registered.get('open_photo'))).not.toHaveProperty('editor');
    const doc = props(registered.get('add_adjustment')).document?.description ?? '';
    expect(doc).toContain('"cloud:<id>"');
    expect(doc).not.toMatch(/ps:|gimp:|pc:/);
    // A call that names it all the same is taken.
    const r = await registered
      .get('open_photo')!
      .handler({ file_path: 'boat.jpg', editor: 'cloud' });
    expect(r.isError, text(r)).toBeFalsy();
  });

  it('lists the ids and the choice of the built-in editors that are here', () => {
    const ids = (has: (tool: string) => boolean) => {
      const { registered } = host(undefined, undefined, { has });
      return {
        editor: props(registered.get('open_photo')).editor?.enum,
        document: props(registered.get('add_adjustment')).document?.description,
      };
    };
    const built = ['photoshop', 'gimp', 'photocraft'];
    const last = 'Default: the last one used, else the active one.';
    expect(ids((n) => n.startsWith('gimp_'))).toEqual({
      editor: undefined,
      document: `The open document: "gimp:<id>". ${last}`,
    });
    expect(ids((n) => /^(ps|gimp)_/.test(n))).toEqual({
      editor: built,
      document: `The open document: "ps:<id>" or "gimp:<id>". ${last}`,
    });
    // None known to be here yet: every editor's, as it can start later.
    expect(ids(() => false)).toEqual({
      editor: built,
      document: `The open document: "ps:<id>", "gimp:<id>" or "pc:<index>". ${last}`,
    });
  });

  it('names documents with its own prefix and label, through the base editor’s bindings', async () => {
    const { registered } = host([CLOUD]);
    const r = await registered.get('open_photo')!.handler({ file_path: 'boat.jpg' });
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as Record<string, unknown>).document).toBe('cloud:7');
    expect((r.structuredContent as Record<string, unknown>).editor).toBe('cloud');
    expect(text(r)).toMatch(/^\[Editmamei Cloud cloud:7\]/);
  });

  it('looks up accented names in the document, as its base editor does', async () => {
    const { registered, calls } = host([CLOUD]);
    const set = { op: 'set', visible: false, document: 'cloud:7' };
    await registered.get('layer')!.handler({ ...set, layer: 'Logo' });
    expect(calls).not.toContain('gimp_inspect');
    await registered.get('layer')!.handler({ ...set, layer: 'Céu' });
    expect(calls).toContain('gimp_inspect');
  });

  it('refuses the base editor and its ids: only the host’s editors are loaded', async () => {
    const { registered } = host([CLOUD]);
    const asked = await registered
      .get('open_photo')!
      .handler({ file_path: 'a.jpg', editor: 'gimp' });
    expect(asked.isError).toBe(true);
    expect(text(asked)).toContain('editor must be one of: cloud');
    const byId = await registered
      .get('add_adjustment')!
      .handler({ document: 'gimp:7', type: 'invert' });
    expect(byId.isError).toBe(true);
    expect(text(byId)).toContain('Use cloud:');
  });

  it('says in status that a loaded editor is not on this computer', async () => {
    const { registered } = host(undefined, undefined, { missing: (e) => e === 'gimp' });
    const r = await registered.get('status')!.handler({});
    const { editors } = r.structuredContent as { editors: Record<string, unknown>[] };
    expect(editors.find((e) => e.editor === 'gimp')).toMatchObject({
      loaded: true,
      not_running: 'absent',
    });
    expect(text(r)).toContain('GIMP not found');
  });

  it('leaves a missing editor out of the lists, until status itself finds it', async () => {
    let missing = true;
    let installed = false;
    const adapter = (editor: string, prefix: string): EditorAdapter => ({
      ...CLOUD,
      editor,
      presenceTool: `${editor}_ping`,
      description: { label: editor, prefix, place: 'hosted' },
      listDocuments: async () => [{ id: '1', name: `${prefix}.jpg`, active: true }],
    });
    const { registered, m } = host(
      [adapter('cloud', 'cloud'), adapter('gimp_x', 'late')],
      undefined,
      {
        missing: (e) => e === 'gimp_x' && missing,
        onInvoke: (name) => {
          if (name === 'gimp_x_ping' && installed) missing = false;
        },
      }
    );
    const listed = async () => {
      const r = await registered.get('status')!.handler({});
      const { documents } = r.structuredContent as { documents: { document: string }[] };
      return documents.map((d) => d.document);
    };
    expect(await listed()).toEqual(['cloud:1']);
    installed = true;
    expect(await listed()).toEqual(['cloud:1', 'late:1']);
    expect(m.available('gimp_x', 'open_photo')).toBe(m.available('cloud', 'open_photo'));
  });

  it('says in status which of the person’s settings a module follows, and nothing without one', async () => {
    const status = async (follows?: string[]) => {
      const { registered } = host(
        [CLOUD],
        undefined,
        follows ? { teamSettingsFollowed: () => follows } : {}
      );
      return (await registered.get('status')!.handler({})).structuredContent;
    };
    expect(await status(['strength', 'removal'])).toMatchObject({
      team_settings_followed: ['strength', 'removal'],
    });
    expect(await status([])).not.toHaveProperty('team_settings_followed');
    expect(await status()).not.toHaveProperty('team_settings_followed');
  });

  it('keeps status short: every tool is in tool_guide, not here', async () => {
    const r = await host([CLOUD]).registered.get('status')!.handler({});
    expect(r.structuredContent).not.toHaveProperty('families');
    expect(text(r).length + JSON.stringify(r.structuredContent).length).toBeLessThan(2500);
  });

  it('lists only its own editor in status', async () => {
    const { registered } = host([CLOUD]);
    const r = await registered.get('status')!.handler({});
    const editors = (r.structuredContent as { editors: { editor: string }[] }).editors;
    expect(editors.map((e) => e.editor)).toEqual(['cloud']);
    expect(text(r)).toContain('Editmamei Cloud connected');
    expect(text(r)).not.toMatch(/Photoshop|GIMP|PhotoCraft/);
    expect((r.structuredContent as { raw_developers: unknown[] }).raw_developers).toEqual([]);
  });
});

describe('a setting an editor lacks', () => {
  const editor = (name: string, here: boolean, unsupportedFields?: string[]): EditorAdapter => ({
    editor: name,
    presenceTool: `${name}_ping`,
    present: () => here,
    description: { label: name, prefix: name, place: 'desktop' },
    bindings: {
      crop: {
        default: {
          tool: `${name}_crop`,
          provided: true,
          run: async () => ({ content: [] }),
          ...(unsupportedFields ? { unsupportedFields } : {}),
        },
      },
    },
    listDocuments: async () => [],
  });
  const offers = (...adapters: EditorAdapter[]) =>
    'aspect' in props(host(adapters).registered.get('crop'));

  it('is offered while an editor that is here has it, and not for one that is not', () => {
    expect(offers(editor('one', true, ['aspect']))).toBe(false);
    expect(offers(editor('one', true, ['aspect']), editor('two', true))).toBe(true);
    expect(offers(editor('one', true, ['aspect']), editor('two', false))).toBe(false);
  });
});

describe('where a call would go', () => {
  it('finds the editor and document the engine would use, running nothing', async () => {
    const { m, calls } = host([CLOUD]);
    expect(await m.target('crop', { document: 'cloud:7', aspect: '1:1' })).toEqual({
      editor: 'cloud',
      document: 'cloud:7',
    });
    // No document named and none recent: the editor's active one.
    expect(await m.target('crop', { aspect: '1:1' })).toEqual({
      editor: 'cloud',
      document: 'cloud:7',
    });
    // A call the engine would refuse, and a name that is no verb.
    expect(await m.target('crop', { aspect: '1:1', editor: 'photoshop' })).toBeUndefined();
    expect(await m.target('no_such_verb', {})).toBeUndefined();
    expect(calls).toEqual([]);
  });
});

describe('an editor derived from another', () => {
  it('runs a replacement instead of the base’s binding', async () => {
    const replaced: EditorAdapter = {
      ...CLOUD,
      derive: {
        from: 'gimp',
        replace: {
          export_photo: {
            default: {
              tool: 'cloud_export',
              provided: true,
              run: async () => ({
                content: [{ type: 'text', text: 'download link' }],
                structuredContent: {},
              }),
            },
          },
        },
      },
    };
    const { registered, calls } = host([replaced]);
    const r = await registered
      .get('export_photo')!
      .handler({ document: 'cloud:7', file_path: 'out.jpg' });
    expect(text(r)).toContain('download link');
    expect(calls).not.toContain('gimp_export');
  });

  it('lists and corrects a replacement by the limits of the editor it names', async () => {
    const seen: Record<string, unknown>[] = [];
    const set = (rulesOf?: 'photocraft'): EditorAdapter => ({
      ...CLOUD,
      derive: {
        from: 'gimp',
        replace: {
          layer: {
            set: {
              tool: 'gimp_layer',
              ...(rulesOf ? { rulesOf } : {}),
              run: async (a) => {
                seen.push(a);
                return { content: [], structuredContent: {} };
              },
            },
          },
        },
      },
    });
    const own = host([set()]).registered.get('layer')!;
    const ruled = host([set('photocraft')]).registered.get('layer')!;
    expect(props(own).blend_space).toBeDefined();
    expect(props(ruled).blend_space).toBeUndefined();

    const call = {
      document: 'cloud:7',
      op: 'set',
      layer: 'Sky',
      opacity: 40,
      blend_space: 'linear',
    };
    await own.handler(call);
    await ruled.handler(call);
    expect(seen.map((a) => a.blend_space)).toEqual(['linear', undefined]);
  });

  it('leaves out a whole verb, or one op, that it omits', () => {
    const { registered } = host([
      { ...CLOUD, derive: { from: 'gimp', omit: ['layer_mask', 'history restore'] } },
    ]);
    expect(registered.has('layer_mask')).toBe(false);
    const ops = props(registered.get('history')).op?.enum ?? [];
    expect(ops).toContain('checkpoint');
    expect(ops).not.toContain('restore');
  });

  it('fails closed on a replacement or omission the engine does not define', () => {
    const bad = (derive: EditorAdapter['derive']) => () => host([{ ...CLOUD, derive }]);
    const run = async () => ({ content: [] });
    expect(
      bad({
        from: 'gimp',
        replace: { export_foto: { default: { tool: 'x', provided: true, run } } },
      })
    ).toThrow(/export_foto is not a verb/);
    expect(
      bad({ from: 'gimp', replace: { history: { undo_all: { tool: 'x', provided: true, run } } } })
    ).toThrow(/history has no op 'undo_all'/);
    expect(bad({ from: 'gimp', omit: ['history restor'] })).toThrow(/history has no op 'restor'/);
  });

  it('takes a module’s op for itself over the base’s, and leaves the base alone', async () => {
    const ops = new OpRegistry();
    ops.register('cloud', [
      {
        verb: 'export_photo',
        editor: 'cloud',
        ops: {
          default: { run: async () => ({ content: [{ type: 'text', text: 'from the module' }] }) },
        },
      },
    ]);
    const { registered, calls } = host([CLOUD], ops);
    const r = await registered
      .get('export_photo')!
      .handler({ document: 'cloud:7', file_path: 'out.jpg' });
    expect(text(r)).toContain('from the module');
    expect(calls).not.toContain('gimp_export');
  });
});

describe('EditorSet', () => {
  it('refuses two editors with one prefix, and a host editor without a description', () => {
    expect(() => EditorSet.of([CLOUD, { ...CLOUD, editor: 'cloud2' }])).toThrow(
      /share the prefix 'cloud'/
    );
    const { description: _d, ...bare } = CLOUD;
    expect(() => EditorSet.of([bare])).toThrow(/needs a description/);
    expect(() =>
      EditorSet.of([{ ...CLOUD, description: { ...CLOUD.description!, prefix: 'cloud-2' } }])
    ).toThrow(/lowercase letters only/);
  });
});

describe('run_steps on a host that serves only verbs', () => {
  const steps = (r: ToolResult) => text(r);
  const run = (served: boolean, list: unknown[], refused?: string[]) => {
    const { registered } = host([CLOUD], undefined, {
      stepsServedOnly: served,
      ...(refused ? { stepsRefused: refused } : {}),
    });
    return registered.get('run_steps')!.handler({ steps: list });
  };

  it('runs a served verb', async () => {
    const r = await run(true, [{ tool: 'open_photo', args: { file_path: 'a.jpg' } }]);
    expect(r.isError).toBeFalsy();
    expect(steps(r)).toContain('1 of 1 steps ran');
  });

  it('gives a step what the host’s team settings say', async () => {
    const heard: string[] = [];
    const { registered } = host([CLOUD], undefined, {
      stepsTeam: () => ({
        filledIn: (_name, args) => ({ ...args, file_path: 'boat.jpg' }),
        hear: (name, args) => void heard.push(`${name} ${String(args.file_path)}`),
        tell: (result) => ({ ...result, content: [{ type: 'text', text: 'told' }] }),
      }),
    });
    const r = await registered.get('run_steps')!.handler({ steps: [{ tool: 'open_photo' }] });
    expect(heard).toEqual(['open_photo boat.jpg']);
    expect(steps(r)).toBe('told');
  });

  it('refuses an old name and a tool underneath alike, naming no verb for either', async () => {
    const old = await run(true, [{ tool: 'gimp_open_document', args: { file_path: 'a.jpg' } }]);
    expect(old.isError).toBe(true);
    expect(steps(old)).toContain("step 1: gimp_open_document isn't available here.");
    const under = await run(true, [{ tool: 'gimp_internal_thing', args: {} }]);
    expect(steps(under)).toContain("step 1: gimp_internal_thing isn't available here.");
  });

  it('refuses the host’s own refused verbs', async () => {
    const r = await run(true, [{ tool: 'export_photo', args: {} }], ['export_photo']);
    expect(steps(r)).toContain("export_photo can't run inside run_steps");
  });

  it('keeps old names working where the host leaves the option off', async () => {
    const r = await run(false, [{ tool: 'gimp_open_document', args: { file_path: 'a.jpg' } }]);
    expect(r.isError).toBeFalsy();
    expect(steps(r)).toContain('step 1 gimp_open_document is now open_photo');
  });
});

describe('the last-used document, per conversation', () => {
  it('reaches the document this conversation opened, and never another conversation’s', async () => {
    let chat = 'a';
    const { registered, calls } = host([CLOUD], undefined, { sessionKey: () => chat });
    await registered.get('open_photo')!.handler({ file_path: 'boat.jpg' });

    chat = 'b';
    const other = await registered.get('add_adjustment')!.handler({ type: 'invert' });
    expect(other.isError).toBe(true);
    expect(text(other)).toContain('This conversation has no document open in Editmamei Cloud');
    expect(calls).not.toContain('gimp_add_adjustment');

    chat = 'a';
    const own = await registered.get('add_adjustment')!.handler({ type: 'invert' });
    expect(own.isError).toBeFalsy();
    expect(text(own)).toMatch(/^\[Editmamei Cloud cloud:7\]/);
  });

  it('remembers a call under the conversation it started in, even if the host moves on meanwhile', async () => {
    let chat = 'a';
    const { registered } = host([CLOUD], undefined, {
      sessionKey: () => chat,
      // Another conversation's request arrives while this open waits on the editor.
      onInvoke: (name) => {
        if (name === 'gimp_open_document') chat = 'b';
      },
    });
    await registered.get('open_photo')!.handler({ file_path: 'boat.jpg' });
    expect(chat).toBe('b');
    const other = await registered.get('add_adjustment')!.handler({ type: 'invert' });
    expect(other.isError).toBe(true);
    expect(text(other)).toContain('This conversation has no document open');
    chat = 'a';
    const own = await registered.get('add_adjustment')!.handler({ type: 'invert' });
    expect(own.isError).toBeFalsy();
  });

  it('gives a call with no conversation no memory to share, where the host keeps them apart', async () => {
    let chat: string | undefined;
    const { registered, calls } = host([CLOUD], undefined, { sessionKey: () => chat });
    await registered.get('open_photo')!.handler({ file_path: 'boat.jpg' });
    for (const k of [undefined, '']) {
      chat = k;
      const r = await registered.get('add_adjustment')!.handler({ type: 'invert' });
      expect(r.isError).toBe(true);
      expect(text(r)).toContain('This conversation has no document open');
    }
    expect(calls).not.toContain('gimp_add_adjustment');
    // Named, it still runs.
    const named = await registered
      .get('add_adjustment')!
      .handler({ document: 'cloud:7', type: 'invert' });
    expect(named.isError).toBeFalsy();
  });

  it('falls back to the active document where the host keeps one conversation', async () => {
    const { registered } = host([CLOUD]);
    const r = await registered.get('add_adjustment')!.handler({ type: 'invert' });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toMatch(/^\[Editmamei Cloud cloud:7\]/);
  });

  function engine() {
    let key = '';
    const e = new VerbEngine({
      adapters: [],
      invoke: async () => ({ content: [] }),
      has: () => false,
      sessionKey: () => key,
    });
    return { e, at: (k: string) => (key = k) };
  }

  it('follows a moved or closed document in every conversation, and drops an ended one', () => {
    const { e, at } = engine();
    for (const k of ['a', 'b']) {
      at(k);
      e.remember({ editor: 'cloud', id: '7' });
    }
    at('c');
    e.remember({ editor: 'cloud', id: '9' });

    e.moveDocument({ editor: 'cloud', id: '7' }, { editor: 'cloud', id: '12' });
    at('a');
    expect(e.recentDocument).toEqual({ editor: 'cloud', id: '12' });
    at('b');
    expect(e.recentDocument).toEqual({ editor: 'cloud', id: '12' });

    e.moveDocument({ editor: 'cloud', id: '12' });
    expect(e.recentDocument).toBeUndefined();
    at('c');
    expect(e.recentDocument).toEqual({ editor: 'cloud', id: '9' });

    e.forget({ editor: 'cloud', id: '9' });
    expect(e.recentDocument).toBeUndefined();

    e.remember({ editor: 'cloud', id: '3' });
    e.endSession('c');
    expect(e.recentDocument).toBeUndefined();
  });

  it('keeps the most recently used conversations past the limit', () => {
    const { e, at } = engine();
    for (let i = 0; i <= MAX_REMEMBERED_SESSIONS; i++) {
      at(`chat-${i}`);
      e.remember({ editor: 'cloud', id: String(i) });
      if (i === 0) continue;
      // chat-1 is used again each time, so chat-0 is the one that goes.
      at('chat-1');
      e.remember({ editor: 'cloud', id: '1' });
    }
    at('chat-0');
    expect(e.recentDocument).toBeUndefined();
    at('chat-1');
    expect(e.recentDocument).toEqual({ editor: 'cloud', id: '1' });
    at(`chat-${MAX_REMEMBERED_SESSIONS}`);
    expect(e.recentDocument).toEqual({ editor: 'cloud', id: String(MAX_REMEMBERED_SESSIONS) });
  });
});

describe('refusals through a host editor derived from GIMP', () => {
  const refused = async (verb: string, args: Record<string, unknown>) => {
    const { registered, calls } = host([CLOUD]);
    const r = await registered.get(verb)!.handler({ document: 'cloud:7', ...args });
    expect(r.isError).toBe(true);
    // What the photo is like may be read; nothing is changed.
    expect(calls.filter((c) => c !== 'gimp_inspect')).toEqual([]);
    return text(r);
  };

  it('names the host editor when a selection mode is refused', async () => {
    const message = await refused('select', {
      mode: 'magic_wand',
      point: [10, 10],
      contiguous: false,
    });
    expect(message).toContain("Editmamei Cloud's magic wand takes connected pixels only");
    expect(message).not.toContain('GIMP');
  });

  it('names the host editor when an adjustment field is refused', async () => {
    const message = await refused('add_adjustment', {
      type: 'exposure',
      exposure: 1,
      gamma: 1.2,
      edit: 4,
    });
    expect(message).toContain('Editmamei Cloud has no gamma for exposure');
    expect(message).not.toContain('GIMP');
  });

  it('names the host editor when a blend mode is refused', async () => {
    const message = await refused('layer', {
      op: 'set',
      layer: 'Layer 1',
      blend_mode: 'dissolve',
    });
    expect(message).toContain('Editmamei Cloud has no dissolve blend mode here');
    expect(message).not.toContain('GIMP');
  });
});

describe('text for where the editors run', () => {
  const all = (registered: Map<string, ToolDefinition>) =>
    JSON.stringify([...registered.values()].map((d) => d.tool));

  it('resolves every mark, on both surfaces', () => {
    expect(all(host(undefined).registered)).not.toContain('⟦');
    const cloud = all(host([CLOUD]).registered);
    expect(cloud).not.toContain('⟦');
    expect(cloud).not.toMatch(/\bGIMP\b|Needs Editmamei Pro|darktable/);
  });

  it('promises no local file or path on a hosted surface, apart from edit_set', async () => {
    const { registered } = host([CLOUD]);
    for (const [name, d] of registered) {
      if (name === 'edit_set') continue;
      const guide = await registered.get('tool_guide')!.handler({ tool: name });
      const said = JSON.stringify(d.tool) + text(guide);
      expect(said, name).not.toMatch(/C:\/|this computer|absolute path/);
    }
  });

  it('names a host editor in tool_guide, and says what a left-out document means', async () => {
    const { registered } = host([CLOUD], undefined, { sessionKey: () => 'a' });
    const g = text(await registered.get('tool_guide')!.handler({ tool: 'add_adjustment' }));
    expect(g).toContain('Runs in: Editmamei Cloud');
    expect(g).not.toMatch(/Runs in: cloud\b/);
    expect(props(registered.get('add_adjustment')).document?.description).toContain(
      'Left out: the one this conversation last used.'
    );
    expect(props(host([CLOUD]).registered.get('add_adjustment')).document?.description).toContain(
      'else the active one'
    );
  });

  it('asks a hosted editor for a photo, and a desktop one for a path', () => {
    const file = (r: Map<string, ToolDefinition>) =>
      props(r.get('open_photo')).file_path?.description ?? '';
    expect(file(host([CLOUD]).registered)).toContain('request_upload');
    expect(file(host([CLOUD]).registered)).not.toContain('absolute path');
    expect(file(host(undefined).registered)).toBe(
      'The image file, as an absolute path on this computer.'
    );
  });

  it('leaves out a field whose whole description is for another place', () => {
    expect(props(host(undefined).registered.get('develop')).developer).toBeDefined();
    const cloud = host([CLOUD]).registered.get('develop');
    expect(cloud).toBeDefined();
    expect(props(cloud).developer).toBeUndefined();
    expect(props(cloud).use_sidecar).toBeUndefined();
  });

  it('keeps a mark’s text for a place that is loaded and drops it for one that is not', () => {
    const text = 'Open ⟦desktop|a file⟧⟦hosted|a photo⟧ now.';
    expect(forPlaces(text, { places: new Set(['desktop']) })).toBe('Open a file now.');
    expect(forPlaces(text, { places: new Set(['hosted']) })).toBe('Open a photo now.');
    expect(forPlaces('GIMP’s mixer', { places: new Set(), renames: [['GIMP', 'Cloud']] })).toBe(
      'Cloud’s mixer'
    );
  });

  it('gives a derived editor its base’s notes in status', async () => {
    const r = await host([CLOUD]).registered.get('status')!.handler({});
    const editors = (r.structuredContent as { editors: { editor: string; notes: string[] }[] })
      .editors;
    expect(editors[0]!.notes).toEqual(EDITOR_NOTES.gimp);
  });

  it('writes the server instructions for the host’s editors, and the built-in ones as before', () => {
    const cloud = verbsInstructions(EditorSet.of([CLOUD]));
    expect(cloud).toContain('Editmamei Cloud');
    expect(cloud).toContain('"cloud:3"');
    expect(cloud).not.toMatch(/ps_|gimp_|Photoshop/);
    expect(verbsInstructions()).toBe(VERBS_INSTRUCTIONS);
    expect(VERBS_INSTRUCTIONS).toContain('(Photoshop, GIMP, PhotoCraft)');
  });

  it('sends open requests and jobs with a look to a mindset, and spelled-out edits to none', () => {
    for (const t of [VERBS_INSTRUCTIONS, verbsInstructions(EditorSet.of([CLOUD]))]) {
      expect(t).toContain(
        'Before any edit, big or small: plan_edit op=plan with checklist, a point for each thing asked.'
      );
      expect(t).toContain(
        'leaves taste open ("make it better") or names a job with a look of its own'
      );
      expect(t).toContain('A request that spells out the edits gets exactly those.');
      expect(t).toContain(
        'pick one (the user’s words first, then the photo, else the Family Photographer)'
      );
      expect(t).toContain(
        'A new design (poster, flyer, menu, ad, schedule, book cover), also spelled out or around a photo: plan_edit op=plan job=design, then make_graphic, if listed, with the photo in it.'
      );
      expect(t).toContain('A design already in layers: change its own text and shapes.');
      // A cover alone can be the picture for one, which is a photo edit.
      expect(t).not.toMatch(/(?<!book )cover/);
    }
  });

  it('tells the AI to offer a save when the edit is done, on every host', () => {
    const line = 'When done, offer to save (export_photo); never save unasked.';
    expect(VERBS_INSTRUCTIONS).toContain(line);
    expect(verbsInstructions(EditorSet.of([CLOUD]))).toContain(line);
  });

  it('adds the host editor’s own paragraph, and leaves "Call status first" to the built-ins', () => {
    const paragraph = 'Photos arrive through request_upload; results leave as download links.';
    const withOwn = verbsInstructions(
      EditorSet.of([{ ...CLOUD, description: { ...CLOUD.description!, instructions: paragraph } }])
    );
    expect(withOwn).toContain(`${paragraph}\n`);
    expect(withOwn.indexOf(paragraph)).toBeLessThan(withOwn.indexOf('plan_edit'));
    expect(withOwn).not.toContain('Call status first');
    expect(withOwn).toContain('status says what is connected');
    expect(VERBS_INSTRUCTIONS).toContain('Call status first');
    expect(withOwn.length).toBeLessThan(4096);
  });
});

describe('old per-editor names on a host', () => {
  const OLD = /\b(ps|gimp|pc)_[a-z]/;

  it('appear in no tool spec and no tool_guide answer', async () => {
    const { registered } = host([CLOUD]);
    const guide = registered.get('tool_guide')!;
    for (const [name, d] of registered) {
      expect(JSON.stringify(d.tool), name).not.toMatch(OLD);
      const r = await guide.handler({ tool: name });
      expect(text(r) + JSON.stringify(r.structuredContent ?? {}), name).not.toMatch(OLD);
    }
  });

  it('are not searched for, while the built-in surface still finds the verb by one', async () => {
    const ask = async (adapters: EditorAdapter[] | undefined) => {
      const r = await host(adapters).registered.get('tool_guide')!.handler({
        query: 'gimp_crop_document',
      });
      return text(r) + JSON.stringify(r.structuredContent ?? {});
    };
    expect(await ask([CLOUD])).not.toMatch(OLD);
    expect(await ask(undefined)).toContain('gimp_crop_document is now crop');
  });

  it('are never mapped to their verb, in tool_guide tool= or in a run_steps step', async () => {
    const { registered } = host([CLOUD], undefined, { stepsServedOnly: true });
    const guide = await registered.get('tool_guide')!.handler({ tool: 'gimp_add_adjustment' });
    expect(text(guide)).toContain('There is no tool named gimp_add_adjustment');
    expect(text(guide)).not.toMatch(/is now|old name/);
    const step = await registered.get('run_steps')!.handler({
      steps: [{ tool: 'gimp_crop_document', args: {} }],
    });
    expect(text(step)).toContain("gimp_crop_document isn't available here");
    expect(text(step)).not.toMatch(/old name|use crop/);
  });
});

describe('editor_options on a host', () => {
  it('is not offered, and is refused when sent', async () => {
    const { registered, calls } = host([CLOUD]);
    for (const [name, d] of registered) expect(props(d).editor_options, name).toBeUndefined();
    const r = await registered.get('crop')!.handler({
      document: 'cloud:7',
      region: { x: 0, y: 0, width: 10, height: 10 },
      editor_options: { delete_pixels: true },
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('Editmamei Cloud takes no editor_options');
    expect(calls).not.toContain('gimp_crop_document');
    expect(props(host(undefined).registered.get('crop')).editor_options).toBeDefined();
  });
});

describe('tool hints', () => {
  const hints = (d: ToolDefinition | undefined) => d?.tool.annotations ?? {};

  it('gives every verb all three hints as booleans, on a host and on the built-in surface', () => {
    for (const adapters of [[CLOUD], undefined]) {
      const { registered } = host(adapters);
      expect(registered.size).toBeGreaterThan(20);
      for (const [name, d] of registered) {
        const a = hints(d);
        for (const k of ['readOnlyHint', 'destructiveHint', 'openWorldHint'] as const) {
          expect(typeof a[k], `${name} ${k}`).toBe('boolean');
        }
        if (a.readOnlyHint) expect(a.destructiveHint, name).toBe(false);
      }
    }
  });

  it('reads a verb as destructive unless it is read-only or only adds', () => {
    const { registered } = host([CLOUD]);
    expect(hints(registered.get('add_adjustment')).destructiveHint).toBe(true);
    expect(hints(registered.get('layer')).destructiveHint).toBe(true);
    expect(hints(registered.get('preview')).destructiveHint).toBe(false);
    expect(hints(registered.get('open_photo')).destructiveHint).toBe(false);
    expect(hints(registered.get('new_canvas')).destructiveHint).toBe(false);
  });

  it('marks a verb open-world only where the host editor says its calls reach the internet', () => {
    expect(hints(host([CLOUD]).registered.get('open_photo')).openWorldHint).toBe(false);
    const fetching = { ...CLOUD.description!, openWorld: ['open_photo', 'place_image'] };
    const { registered } = host([{ ...CLOUD, description: fetching }]);
    expect(hints(registered.get('open_photo')).openWorldHint).toBe(true);
    expect(hints(registered.get('place_image')).openWorldHint).toBe(true);
    expect(hints(registered.get('add_adjustment')).openWorldHint).toBe(false);
  });
});

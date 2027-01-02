// A chat can reach several editors: which one it works in, and what the chat does with it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));

import { chat } from '../src/lib/chat/chat.svelte';
import { editorInChat, editorOfCall, editorOfDocument } from '../src/lib/chat/editor-of';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import type { ApprovalNeed } from '../src/lib/chat/tools';
import type { ChatMsg, ToolCall } from '../src/lib/chat/types';
import { accountModels } from '../src/lib/account-models.svelte';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { MENU } from './account-list';
import { formatDoc } from '../../src/verbs/documents';

type Args = Record<string, unknown>;
type Tool = Extract<ChatMsg, { role: 'tool' }>;
const step = (text: string, args: Args = {}, more: Partial<Tool> = {}): Tool => ({
  role: 'tool',
  callId: 'c',
  name: 'inspect',
  args,
  text,
  images: [],
  isError: false,
  ...more
});
const went = (where: string) => step(`[${where}] (the document is open there)\nDone.`);

describe('the editor of a document', () => {
  it('is told by its id, as the engine writes it', () => {
    for (const [editor, label] of [['photoshop', 'Photoshop'], ['gimp', 'GIMP'], ['photocraft', 'PhotoCraft']] as const)
      expect(editorOfDocument(formatDoc({ editor, id: '3' }))).toBe(label);
    for (const id of ['1234', 'zz:1', 'pc:', 'constructor:1', 'PC:1', '', 7, null, undefined]) expect(editorOfDocument(id)).toBeNull();
  });

  it('in a chat is the one of the last document it worked on', () => {
    expect(editorInChat([])).toBeNull();
    expect(editorInChat([went('GIMP gimp:3'), went('Photoshop ps:1'), { role: 'user', text: '[GIMP gimp:3] (x)' }])).toBe('Photoshop');
    expect(editorInChat([went('GIMP gimp:3'), step('Marked.', { document: 'pc:0' })])).toBe('PhotoCraft');
    // A call that failed or still runs, an answer without a document, and a line further down say nothing.
    const silent = [step('[Photoshop ps:1] (x)', {}, { isError: true }), step('', { document: 'ps:1' }, { pending: true }), went('Photoshop'), step('A layer named\n[Photoshop ps:1] (x)')];
    expect(editorInChat([went('GIMP gimp:3'), ...silent])).toBe('GIMP');
  });

  it('of a call is the one it names, else the only one, else the one of the chat', () => {
    const both = ['gimp', 'photocraft'];
    const inGimp = [went('GIMP gimp:3')];
    expect(editorOfCall({ document: 'pc:0', editor: 'gimp' }, inGimp, both)).toBe('PhotoCraft');
    expect(editorOfCall({ document: 12 }, inGimp, ['photocraft'])).toBeNull();
    expect(editorOfCall({ editor: 'photocraft' }, inGimp, both)).toBe('PhotoCraft');
    expect(editorOfCall({ editor: 'toString' }, inGimp, ['photocraft'])).toBeNull();
    expect(editorOfCall({}, inGimp, ['photocraft'])).toBe('PhotoCraft');
    expect(editorOfCall({ document: '' }, inGimp, both)).toBe('GIMP');
    expect(editorOfCall({}, [], both)).toBeNull();
  });
});

describe('in the chat', () => {
  const inside = chat as unknown as { needsApproval(call: ToolCall): Promise<ApprovalNeed | null> };
  /** What each request of the model offered, and its answers, in order. */
  let offered: string[][];
  let replies: { name: string; args: Args }[];
  const VERBS = ['open_photo', 'inspect', 'history', 'manage_filters', 'add_adjustment', 'export_photo'];

  beforeEach(() => {
    offered = [];
    replies = [];
    invoke.mockReset().mockImplementation(async (cmd: string, args: Args) => {
      if (cmd === 'path_entry') return false;
      if (cmd !== 'account_chat') return null;
      const text = JSON.stringify(args);
      offered.push(['undo', 'remove_adjustment'].filter((n) => text.includes(`"name":"${n}"`)));
      const next = replies.shift();
      const message = next
        ? { role: 'assistant', content: null, tool_calls: [{ id: `t${replies.length}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] }
        : { role: 'assistant', content: 'Done.' };
      return { status: 200, body: { choices: [{ message, finish_reason: next ? 'tool_calls' : 'stop' }] }, credits_left: 3 };
    });
    link.status = { linked: true, message: null } as never;
    accountModels.menu = MENU;
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'inkling';
    aiSettings.approvals = 'all';
    edition.license = { activated: false, entitled: false, reason: 'none' } as never;
    engine.status = 'ready';
    engine.toolNames = [...VERBS];
    engine.tools = VERBS.map((name) => ({ name, family: 'editing', description: name, inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: name === 'inspect' } }));
    engine.loadedEditors = ['photoshop', 'gimp'];
    engine.absentEditors = [];
    engine.photoshopFound = true;
    engine.gimpFound = true;
    engine.defaultEditor = 'auto';
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'lookForEditor').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'proxyCall').mockImplementation(async (params) => {
      const where = (params as { arguments: Args }).arguments.editor === 'gimp' ? 'GIMP gimp:3' : 'Photoshop ps:1';
      return { content: [{ type: 'text', text: `[${where}] (you asked for it)\nOpened.` }], isError: false } as never;
    });
    chat.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    chat.clear();
    engine.loadedEditors = [];
    engine.defaultEditor = 'auto';
  });

  it('a small-tool model can take back an edit in the editor its photo is open in, whatever the default is', async () => {
    expect(engine.editor).toBe('Photoshop');
    chat.messages = [{ role: 'user', text: 'Open it' }, { role: 'assistant', text: 'Open.', toolCalls: [] }];
    await chat.send('Warm it up');
    expect(offered.pop()).toEqual(['undo']);
    chat.messages = [went('GIMP gimp:3')];
    await chat.send('Warm it up');
    expect(offered.pop()).toEqual(['remove_adjustment']);
    engine.defaultEditor = 'gimp';
    expect(engine.editor).toBe('GIMP');
    chat.messages = [went('Photoshop ps:1')];
    await chat.send('Warm it up');
    expect(offered.pop()).toEqual(['undo']);
  });

  it('also from the step after the one that opens it', async () => {
    replies = [{ name: 'open_photo', args: { file_path: 'boat.jpg', editor: 'gimp' } }];
    vi.spyOn(chat, 'needsApproval').mockResolvedValue(null);
    await chat.send('Open boat.jpg in GIMP and warm it up');
    expect(offered).toEqual([['undo'], ['remove_adjustment']]);
  });

  it('a save by name asks nothing for a photo in PhotoCraft, and asks for one elsewhere', async () => {
    const save = (args: Args = {}) => inside.needsApproval({ id: 's', name: 'export_photo', args: { file_path: 'portrait.jpg', ...args } });
    engine.loadedEditors = ['gimp', 'photocraft'];
    expect(await save()).toMatchObject({ writeOutside: true });
    expect(await save({ document: 'pc:0' })).toBeNull();
    chat.messages = [went('PhotoCraft pc:0')];
    expect(await save()).toBeNull();
    expect(await save({ document: 'gimp:3' })).toMatchObject({ writeOutside: true });
    // GIMP is not on this computer, so PhotoCraft is the only one there is.
    chat.messages = [];
    engine.absentEditors = ['gimp'];
    expect(await save()).toBeNull();
  });
});

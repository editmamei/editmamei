// The chat tells its approval policy of each call that ran: a settings file (.xmp) the chat made itself is not asked about again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));

import { chat } from '../src/lib/chat/chat.svelte';
import type { ApprovalNeed } from '../src/lib/chat/tools';
import type { ToolCall, ToolInfo } from '../src/lib/chat/types';
import { engine } from '../src/lib/engine.svelte';

const inside = chat as unknown as {
  needsApproval(call: ToolCall): Promise<ApprovalNeed | null>;
  runTool(call: ToolCall, signal: AbortSignal, mode: 'edit', era: Promise<number>): Promise<unknown>;
};
const args = { op: 'adjust', file_path: 'D:/Example/pear.nef', exposure: 0.5 };
const develop = (id: string): ToolCall => ({ id, name: 'develop', args });
/** Whether the next change to the photo asks about its settings file. */
const asksAboutSettings = async () => (await inside.needsApproval(develop('next')))?.sidecar === true;

/** The two ways a call reaches the engine, each with the question before it. */
const WAYS = {
  'a call of the model': async () => {
    expect((await inside.needsApproval(develop('first')))?.sidecar).toBeUndefined();
    await inside.runTool(develop('first'), new AbortController().signal, 'edit', Promise.resolve(1));
  },
  'a call of a panel': async () => void (await chat.panelToolCall({ name: 'develop', arguments: args }))
};

describe.each(Object.entries(WAYS))('%s', (_, run) => {
  /** The settings file is there; the engine makes it when it develops the photo. */
  let settings: boolean;
  let fails: boolean;

  beforeEach(() => {
    settings = fails = false;
    invoke.mockReset().mockImplementation(async (cmd: string) => (cmd === 'path_entry' ? settings : null));
    engine.tools = [{ name: 'develop', family: 'editing', description: 'd', inputSchema: {}, annotations: { readOnlyHint: false } }] as ToolInfo[];
    vi.spyOn(engine, 'proxyCall').mockImplementation(async () => {
      settings = true;
      return { content: [{ type: 'text', text: 'x' }], isError: fails } as never;
    });
    vi.spyOn(chat, 'approve').mockResolvedValue(true);
    chat.clear();
    chat.workMode = 'edit';
  });
  afterEach(() => {
    vi.restoreAllMocks();
    chat.clear();
    engine.tools = [];
  });

  it('that made the settings file is not asked about it again', async () => {
    await run();
    expect(engine.proxyCall).toHaveBeenCalledOnce();
    expect(await asksAboutSettings()).toBe(false);
    // Only in this chat.
    chat.clear();
    expect(await asksAboutSettings()).toBe(true);
  });

  it('that failed made nothing of its own, so the file is asked about', async () => {
    fails = true;
    await run();
    expect(engine.proxyCall).toHaveBeenCalledOnce();
    expect(await asksAboutSettings()).toBe(true);
  });
});

/**
 * How long the engine waits for one PhotoCraft call, and what it does when the wait ends:
 * PhotoCraft goes on with the call, so the engine reports it unanswered and rolls nothing back.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PhotoCraftBackend,
  type CallLimits,
  type PhotoCraftConfig,
  type PhotoCraftLink,
} from '@editmamei/backends/photocraft/backend.ts';
import { runWithToolBudget } from '@editmamei/utils/tool-budget-context.ts';

const MINUTE = 60_000;
const timeout = () =>
  Object.assign(new Error('Request timed out'), { code: 'REQUEST_TIMEOUT' as const });

function setup(
  mode: PhotoCraftConfig['mode'],
  answer: (name: string, args: Record<string, unknown>) => unknown = () => ({})
) {
  const calls: Array<{ name: string; args: Record<string, unknown>; ms?: number }> = [];
  const link: PhotoCraftLink = {
    async callTool(name, args, ms) {
      if (name === 'command_list') {
        const ids = ['history.newSnapshot', 'history.selectSnapshot', 'history.deleteSnapshot'];
        return { data: [...ids, 'a.one', 'a.two'].map((id) => ({ id })), images: [] };
      }
      calls.push({ name, args, ms });
      return { data: answer(name, args), images: [] };
    },
    async close() {},
    serverVersion: () => 'photocraft 0.24.6',
  };
  const config: PhotoCraftConfig = { cli: 'pc', mode, readRoots: [], writeRoot: '' };
  const backend = new PhotoCraftBackend(config, { openLink: async () => link });
  const waitOf = async (fn: () => Promise<unknown> = () => backend.call('doc_save', {})) => {
    calls.length = 0;
    await fn();
    return calls.find((c) => c.name === 'doc_save')!.ms!;
  };
  return { backend, calls, waitOf };
}

describe('how long a call may take', () => {
  it('is a minute in the window, and ten headless', async () => {
    expect(await setup('bridge').waitOf()).toBe(MINUTE);
    expect(await setup('auto').waitOf()).toBe(MINUTE);
    expect(await setup('headless').waitOf()).toBe(10 * MINUTE);
  });

  it("headless, follows the host's own wait, never under a minute or past what a timer takes", async () => {
    const { backend, waitOf } = setup('headless');
    const within = (waitDeadline?: number) =>
      waitOf(() =>
        runWithToolBudget(
          {
            toolName: 'export_photo',
            budgetMs: 30_000,
            deadline: Date.now() + 30_000,
            waitDeadline,
          },
          () => backend.call('doc_save', {})
        )
      );
    // A tool's own 30 s budget does not cut a save short.
    expect(await within()).toBe(10 * MINUTE);
    const fifteen = await within(Date.now() + 15 * MINUTE);
    expect(fifteen).toBeGreaterThan(14 * MINUTE);
    expect(fifteen).toBeLessThanOrEqual(15 * MINUTE);
    expect(await within(Date.now() - 5)).toBe(MINUTE);
    expect(await within(Number.POSITIVE_INFINITY)).toBe(10 * MINUTE);
    expect(await within(Date.now() + 1e12)).toBe(2 ** 31 - 1);
  });
});

describe('a call that goes unanswered', () => {
  const steps = [
    { id: 'a.one', params: {} },
    { id: 'a.two', params: {} },
  ];
  const commands = (calls: ReturnType<typeof setup>['calls']) =>
    calls.filter((c) => c.name === 'command_run').map((c) => c.args.id);

  it('is not rolled back, and does not claim to be', async () => {
    const { backend, calls } = setup('headless', (name) => {
      if (name === 'command_batch') throw timeout();
      return name === 'command_run' ? { snapshot: 1 } : {};
    });
    const e = (await backend.run('test', steps).catch((x: unknown) => x)) as Error;
    expect(e.message).toMatch(
      /did not answer command_batch within 10 minutes.*may still be working/
    );
    expect(e.message).not.toMatch(/rolled back/i);
    expect(commands(calls)).toEqual(['history.newSnapshot']);
  });

  it('leaves a step that fails outright rolled back as ever', async () => {
    const { backend, calls } = setup('headless', (name) => {
      if (name === 'command_batch') throw new Error('bad step');
      return name === 'command_run' ? { snapshot: 1 } : {};
    });
    await expect(backend.run('test', steps)).rejects.toThrow(/bad step\. Rolled back/);
    expect(commands(calls)).toContain('history.selectSnapshot');
  });

  it("shortens only its own verb call's later waits", async () => {
    const { backend, calls } = setup('headless', (name) => {
      if (name === 'doc_export') throw timeout();
      return {};
    });
    await backend.verbCall(async () => {
      await backend.call('doc_export', {}).catch(() => undefined);
      await backend.call('session_list', {});
    });
    await backend.verbCall(() => backend.call('session_list', {}));
    expect(calls.filter((c) => c.name === 'session_list').map((c) => c.ms)).toEqual([
      MINUTE,
      10 * MINUTE,
    ]);
  });

  it('outside a verb call, does not stop that verb call from being rolled back', async () => {
    const { backend, calls } = setup('headless', (name) => {
      if (name === 'agent_ping') throw timeout();
      if (name === 'command_batch') throw new Error('bad step');
      return name === 'command_run' ? { snapshot: 1 } : {};
    });
    await backend.connect();
    const ping = { done: Promise.resolve() as Promise<unknown> };
    let start!: () => void;
    const opened = new Promise<void>((r) => (start = r));
    const verb = backend.verbCall(async () => {
      start();
      await ping.done;
      return backend.run('test', steps);
    });
    ping.done = opened.then(() => backend.call('agent_ping', {}).catch(() => undefined));
    await expect(verb).rejects.toThrow(/Rolled back/);
    expect(commands(calls)).toContain('history.selectSnapshot');
  });
});

describe('with the real MCP client', () => {
  let dir: string | undefined;
  let backend: PhotoCraftBackend | undefined;
  afterEach(async () => {
    await backend?.close();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });

  it('reads its timeout as a call that went unanswered, and keeps the connection', async () => {
    dir = mkdtempSync(join(tmpdir(), 'em-pc-limit-'));
    const stub = join(dir, 'stub.mjs');
    // A minimal MCP server over stdio that never answers doc_save.
    writeFileSync(
      stub,
      `import { createInterface } from 'node:readline';
const say = (id, body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...body }) + '\\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.id === undefined) return;
  if (m.method === 'initialize')
    say(m.id, { result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '1' } } });
  else if (m.method === 'tools/list') say(m.id, { result: { tools: [] } });
  else if (m.method === 'tools/call') {
    if (m.params.name !== 'doc_save') say(m.id, { result: { content: [{ type: 'text', text: '[]' }] } });
  } else say(m.id, { error: { code: -32601, message: 'no such method' } });
});
`
    );
    const limits: CallLimits = { windowMs: 200, headlessMs: 200 };
    backend = new PhotoCraftBackend(
      {
        cli: process.execPath,
        cliPrefixArgs: [stub],
        mode: 'headless',
        readRoots: [],
        writeRoot: '',
      },
      { limits }
    );
    await backend.connect();
    await expect(backend.call('doc_save', {})).rejects.toMatchObject({
      name: 'PhotoCraftError',
      code: 'command_failed',
      message: expect.stringMatching(/did not answer doc_save within .* It may still be working/),
    });
    await expect(backend.call('session_list', {})).resolves.toBeDefined();
  });
});

/**
 * How long the engine waits for one PhotoCraft call, and what it does when the wait ends:
 * PhotoCraft goes on with the call, so the engine reports it unanswered and rolls nothing back.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PhotoCraftBackend,
  type CallLimits,
  type PhotoCraftConfig,
  type PhotoCraftLink,
} from '@editmamei/backends/photocraft/backend.ts';
import { closePhoto } from '@editmamei/editors/photocraft/close-photo.ts';
import { fillWithColor } from '@editmamei/editors/photocraft/fill.ts';
import { undo } from '@editmamei/editors/photocraft/history.ts';
import { runWithToolBudget } from '@editmamei/utils/tool-budget-context.ts';
import { fakePhotoCraft } from '../../fixtures/photocraft-fake.ts';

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

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const edge of [MINUTE, 2 ** 31 - 1]) {
        const got = [];
        for (const by of [-1, 0, 1]) got.push(await within(Date.now() + edge + by));
        expect(got).toEqual(edge === MINUTE ? [edge, edge, edge + 1] : [edge - 1, edge, edge]);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('how long a call may take in auto mode, where PhotoCraft picks the window or headless', () => {
  const folder = resolve('/home/you/Pictures/Editmamei');
  async function waitWith(tools: string[] | undefined, granted: unknown): Promise<number> {
    let ms: number | undefined;
    const backend = new PhotoCraftBackend(
      { cli: 'pc', mode: 'auto', readRoots: [], writeRoot: folder },
      {
        openLink: async () => ({
          async callTool(name, _args, timeoutMs) {
            if (name === 'agent_folders') return { data: { write_folder: granted }, images: [] };
            if (name === 'doc_save') ms = timeoutMs;
            return { data: [], images: [] };
          },
          ...(tools ? { hasTool: (n: string) => tools.includes(n) } : {}),
          async close() {},
          serverVersion: () => null,
        }),
      }
    );
    await backend.call('doc_save', {});
    return ms!;
  }

  it('is ten minutes when nothing says window and PhotoCraft kept the folder it was given', async () => {
    expect(await waitWith(['agent_folders', 'doc_save'], folder)).toBe(10 * MINUTE);
  });

  it('stays a minute with any sign of the window, or when it cannot be told', async () => {
    expect(await waitWith(['agent_folders', 'control_call'], folder)).toBe(MINUTE);
    expect(await waitWith(['agent_folders'], resolve('/art/out'))).toBe(MINUTE);
    expect(await waitWith(['agent_folders'], null)).toBe(MINUTE);
    expect(await waitWith([], folder)).toBe(MINUTE);
    expect(await waitWith(undefined, folder)).toBe(MINUTE);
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

describe('a document after a call on it goes unanswered', () => {
  /** A fake PhotoCraft where `late(name, args)` picks the calls that land but are never answered. */
  async function withLate(late: (name: string, args: Record<string, unknown>) => boolean) {
    const fake = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Logo' }] });
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      const r = await answer(name, args, ms);
      if (late(name, args)) throw timeout();
      return r;
    };
    const pc = fake.backend;
    const edit = (...ids: string[]) =>
      pc.verbCall(async () => {
        await pc.editing(0);
        for (const id of ids) await pc.run(id, [{ id, params: {} }]);
      });
    const backs = () => fake.sent.filter((c) => /^history\.select/.test(c.id));
    return { fake, pc, edit, backs };
  }

  it('is not stepped back, and undo says an edit went unanswered, not that there was none', async () => {
    const { pc, edit, backs } = await withLate((_n, a) => a.id === 'select.inverse');
    await edit('select.all');
    await expect(edit('select.all', 'select.inverse')).rejects.toThrow(/may still be working/);
    expect(backs()).toEqual([]);
    expect((await pc.readHistory()).names).toHaveLength(4);
    await expect(undo(pc, 0)).rejects.toThrow(/didn't answer in time/);

    // Undo takes back an edit made since, and stops at the unanswered one.
    await edit('select.all');
    await undo(pc, 0);
    expect((await pc.readHistory()).names).toHaveLength(4);
    await expect(undo(pc, 0)).rejects.toThrow(/didn't answer in time/);
  });

  it('has the same answer when the edit landed and only its count went unanswered', async () => {
    let edited = false;
    const { pc, edit } = await withLate((name, a) => {
      if (a.id === 'select.all') edited = true;
      return edited && name === 'doc_inspect';
    });
    await edit('select.all');
    edited = false;
    await expect(undo(pc, 0)).rejects.toThrow(/didn't answer in time/);
  });

  it('claims only its own steps rolled back when an earlier part went unanswered', async () => {
    const { pc, backs } = await withLate((_n, a) => a.id === 'select.inverse');
    const link = await pc.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      if (name === 'command_batch') throw new Error('refused');
      return answer(name, args, ms);
    };
    const e = (await pc
      .verbCall(async () => {
        await pc.editing(0);
        await pc.run('Clean up', [{ id: 'select.inverse', params: {} }]).catch(() => undefined);
        await pc.run('Edit', [
          { id: 'select.all', params: {} },
          { id: 'select.deselect', params: {} },
        ]);
      })
      .catch((x: unknown) => x)) as Error;
    expect(e.message).toMatch(/refused\. These steps were rolled back, but .* unanswered/);
    expect(e.message).not.toMatch(/as it was before this call/);
    expect(backs().map((c) => c.id)).toEqual(['history.selectSnapshot']);
  });

  it('keeps the reason: a late fill is not called a gradient layer', async () => {
    const fake = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Sky', kind: 'Fill' }] });
    const link = await fake.backend.connect();
    const answer = link.callTool.bind(link);
    link.callTool = async (name, args, ms) => {
      if (name === 'command_run') throw timeout();
      return answer(name, args, ms);
    };
    const pc = fake.backend;
    const e = await pc.verbCall(() => fillWithColor(pc, 0, '#ff0000', 'Sky')).catch((x) => x);
    expect(e).toMatchObject({ code: 'command_failed' });
    expect(e.message).toMatch(/^PhotoCraft did not answer/);
  });

  it('drops every undo record when a close goes unanswered, since it may renumber documents', async () => {
    const { pc, edit } = await withLate((_n, a) => /close/i.test(String(a.id)));
    await edit('select.all');
    expect((await pc.callHistory(0)).calls?.done).toHaveLength(1);
    await expect(pc.verbCall(() => closePhoto(pc, 1))).rejects.toThrow(/did not answer/);
    // No record at all, not one found out of step with the History (`changed`).
    expect(await pc.callHistory(0)).toEqual({ changed: false });
  });
});

it('a PhotoCraft that starts but never answers is a refusal, not a raw timeout', async () => {
  const backend = new PhotoCraftBackend(
    { cli: 'pc', mode: 'auto', readRoots: [], writeRoot: '' },
    {
      openLink: async () => ({
        callTool: () => Promise.reject(timeout()),
        async close() {},
        serverVersion: () => null,
      }),
    }
  );
  await expect(backend.connect()).rejects.toMatchObject({ code: 'not_connected' });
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
    const limits: CallLimits = { windowMs: 1000, headlessMs: 1000 };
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

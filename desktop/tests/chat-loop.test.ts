import { describe, expect, it } from 'vitest';
import {
  CUT_OFF_SENTENCE,
  HOSTED_LENGTH_SENTENCE,
  MAX_CALLS_PER_REPLY,
  MOVE_ON_LIMIT,
  newTurnState,
  REFUSAL_SENTENCE,
  runServerTurn,
  runTurn,
  type TurnDeps
} from '../src/lib/chat/loop';
import { approvalNeed, chatTools, pathArgLines, compactDescription, compactSchema, isChatDenied, lightSchema, prefersGimp, toToolSpecs } from '../src/lib/chat/tools';
import { buildCatalog } from '../src/lib/chat/families';
import { outcomeFromResult, summarize } from '../src/lib/chat/results';
import { CancelledError, type ChatMsg, type Provider, type ProviderReply, type ToolCall } from '../src/lib/chat/types';

const tools = [{ name: 'ps_ping', description: 'd', inputSchema: { type: 'object' } }];

function scripted(replies: (ProviderReply | Error)[], seen: ChatMsg[][] = []): Provider {
  let i = 0;
  return {
    id: 'ollama',
    sendsImages: false,
    async complete(req) {
      seen.push(req.messages);
      const r = replies[Math.min(i++, replies.length - 1)];
      if (r instanceof Error) throw r;
      if (r.text) req.onText(r.text);
      return r;
    }
  };
}
const call = (name: string, id = 'c') => ({ id, name, args: {} });
const deps = (provider: Provider, extra: Partial<TurnDeps> = {}): TurnDeps => ({
  provider,
  system: 's',
  tools,
  runTool: async () => ({ text: 'pong', images: [], isError: false }),
  ...extra
});

describe('runTurn', () => {
  it('runs a tool call and then takes the answer', async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'ping?' }];
    const end = await runTurn(history, deps(scripted([{ text: '', toolCalls: [call('ps_ping')] }, { text: 'Connected.', toolCalls: [] }])), new AbortController().signal);
    expect(end).toBe('done');
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(history[2]).toMatchObject({ name: 'ps_ping', text: 'pong', pending: false });
    expect((history[3] as { text: string }).text).toBe('Connected.');
  });

  it('says why when the model answers with nothing', async () => {
    const ran = async (reply: ProviderReply) => {
      const history: ChatMsg[] = [{ role: 'user', text: 'what is in the box?' }];
      expect(await runTurn(history, deps(scripted([reply])), new AbortController().signal)).toBe('done');
      return history[1] as { text: string; error?: string };
    };
    expect((await ran({ text: '', toolCalls: [], stopReason: 'length' })).error).toMatch(/ran out of room/);
    expect((await ran({ text: '  ', toolCalls: [] })).error).toMatch(/finished without an answer/);
    expect((await ran({ text: 'A green rectangle.', toolCalls: [] })).error).toBeUndefined();
  });

  it('says plainly when a hosted model declined, ran out of room, or was cut off, and shows a provider notice', async () => {
    const hosted = (r: ProviderReply): Provider => ({ ...scripted([r]), id: 'anthropic' });
    const run = async (r: ProviderReply) => {
      const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
      expect(await runTurn(history, deps(hosted(r)), new AbortController().signal)).toBe('done');
      return history;
    };
    const refused = await run({ text: 'partial', toolCalls: [call('ps_ping')], stopReason: 'refusal' });
    expect(refused[1]).toMatchObject({ text: '', toolCalls: [], error: REFUSAL_SENTENCE });
    expect(refused).toHaveLength(2);
    expect((await run({ text: '', toolCalls: [], stopReason: 'length' }))[1]).toMatchObject({ error: HOSTED_LENGTH_SENTENCE });
    const cut = await run({ text: 'Half an answ', toolCalls: [], stopReason: 'length' });
    expect(cut.at(-1)).toEqual({ role: 'notice', text: CUT_OFF_SENTENCE });
    const noted = await run({ text: 'ok', toolCalls: [], notice: 'Another model answered.' });
    expect(noted.map((m) => m.role)).toEqual(['user', 'assistant', 'notice']);
  });

  it('refuses a tool that was not offered, without running it', async () => {
    let ran = 0;
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    await runTurn(
      history,
      deps(scripted([{ text: '', toolCalls: [call('ps_delete_layer')] }, { text: 'sorry', toolCalls: [] }]), {
        runTool: async () => {
          ran++;
          return { text: '', images: [], isError: false };
        }
      }),
      new AbortController().signal
    );
    expect(ran).toBe(0);
    expect(history[2]).toMatchObject({ isError: true });
    expect((history[2] as { text: string }).text).toContain('Unknown tool');
  });

  it('never runs a code-running tool, even when it was offered', async () => {
    let ran = 0;
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const offeredAll = ['ps_execute_script', 'ps_batch', 'ps_play_action', 'ps_sequence', 'gimp_batch'].map((name) => ({ name, description: '', inputSchema: {} }));
    await runTurn(
      history,
      deps(
        scripted([
          { text: '', toolCalls: offeredAll.map((t, i) => call(t.name, `d${i}`)) },
          { text: 'ok', toolCalls: [] }
        ]),
        {
          tools: offeredAll,
          needsApproval: () => null,
          runTool: async () => {
            ran++;
            return { text: '', images: [], isError: false };
          }
        }
      ),
      new AbortController().signal
    );
    expect(ran).toBe(0);
    const results = history.filter((m) => m.role === 'tool') as { isError: boolean; text: string }[];
    expect(results).toHaveLength(5);
    expect(results.every((r) => r.isError && r.text.includes('not available'))).toBe(true);
  });

  it('a call that needs approval waits for it, and a Deny never reaches the engine', async () => {
    let ran = 0;
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const seen: ChatMsg[][] = [];
    await runTurn(
      history,
      deps(scripted([{ text: '', toolCalls: [call('ps_ping')] }, { text: 'ok', toolCalls: [] }], seen), {
        needsApproval: () => ({ destructive: false, everyTime: false }),
        approve: async () => false,
        runTool: async () => {
          ran++;
          return { text: 'pong', images: [], isError: false };
        }
      }),
      new AbortController().signal
    );
    expect(ran).toBe(0);
    expect(history[2]).toMatchObject({ isError: true, text: 'The user declined this action.', approval: { state: 'denied' } });
    expect((seen[1][seen[1].length - 1] as { text: string }).text).toBe('The user declined this action.');
  });

  it('an approved call runs; no approver at all means no run', async () => {
    let ran = 0;
    const base = {
      needsApproval: () => ({ destructive: true, everyTime: true }),
      runTool: async () => {
        ran++;
        return { text: 'pong', images: [], isError: false };
      }
    };
    const h1: ChatMsg[] = [{ role: 'user', text: 'x' }];
    await runTurn(h1, deps(scripted([{ text: '', toolCalls: [call('ps_ping')] }, { text: 'ok', toolCalls: [] }]), { ...base, approve: async () => true }), new AbortController().signal);
    expect(ran).toBe(1);
    expect(h1[2]).toMatchObject({ text: 'pong', approval: { state: 'allowed', destructive: true } });
    const h2: ChatMsg[] = [{ role: 'user', text: 'x' }];
    await runTurn(h2, deps(scripted([{ text: '', toolCalls: [call('ps_ping')] }, { text: 'ok', toolCalls: [] }]), base), new AbortController().signal);
    expect(ran).toBe(1);
  });

  it('stopping while a call waits for approval does not run it', async () => {
    let ran = 0;
    const ctl = new AbortController();
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const end = await runTurn(
      history,
      deps(scripted([{ text: '', toolCalls: [call('ps_ping')] }]), {
        needsApproval: () => ({ destructive: false, everyTime: false }),
        approve: async () => {
          ctl.abort();
          return true;
        },
        runTool: async () => {
          ran++;
          return { text: '', images: [], isError: false };
        }
      }),
      ctl.signal
    );
    expect(end).toBe('stopped');
    expect(ran).toBe(0);
  });

  it('stops at the step cap with a notice', async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const end = await runTurn(history, deps(scripted([{ text: '', toolCalls: [call('ps_ping')] }]), { maxSteps: 2 }), new AbortController().signal);
    expect(end).toBe('step_limit');
    expect(history.filter((m) => m.role === 'tool')).toHaveLength(2);
    expect(history[history.length - 1]).toMatchObject({ role: 'notice' });
  });

  it('pauses when the model asks for the same step three times in a row, without running the third', async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const end = await runTurn(history, deps(scripted([{ text: '', toolCalls: [call('ps_ping')] }])), new AbortController().signal);
    expect(end).toBe('stuck');
    expect(history.filter((m) => m.role === 'tool')).toHaveLength(2);
    const last = history[history.length - 1];
    expect(last).toMatchObject({ role: 'notice' });
    expect((last as { text: string }).text).toContain('same step');
  });

  it('runs at most 24 calls from one reply, then pauses and asks', async () => {
    const many = Array.from({ length: 200 }, (_, n) => ({ id: `c${n}`, name: 'ps_ping', args: { n } }));
    let ran = 0;
    const seen: ChatMsg[][] = [];
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const end = await runTurn(
      history,
      deps(scripted([{ text: '', toolCalls: many }], seen), {
        runTool: async () => {
          ran++;
          return { text: 'pong', images: [], isError: false };
        }
      }),
      new AbortController().signal
    );
    expect(end).toBe('stuck');
    expect(MAX_CALLS_PER_REPLY).toBe(24);
    expect(ran).toBe(24);
    expect(history.filter((m) => m.role === 'tool')).toHaveLength(24);
    // The assistant message keeps only the calls that were answered, so the next request stays valid.
    expect((history[1] as { toolCalls: unknown[] }).toolCalls).toHaveLength(24);
    expect(seen).toHaveLength(1);
    const last = history[history.length - 1] as { role: string; text: string };
    expect(last.role).toBe('notice');
    expect(last.text).toContain('200 steps at once');
  });

  it('pauses when one tool keeps failing with different arguments, once the step is answered', async () => {
    const failing = (n: number) => ({ id: `f${n}`, name: 'ps_ping', args: { try: n } });
    const steps: ProviderReply[] = [1, 2, 3, 4].map((n) => ({ text: '', toolCalls: [failing(n), call('ps_other', `o${n}`)] }));
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const end = await runTurn(
      history,
      deps(scripted(steps), {
        tools: [...tools, { name: 'ps_other', description: 'd', inputSchema: { type: 'object' } }],
        maxFailures: 3,
        runTool: async (c) => ({ text: c.name === 'ps_ping' ? 'bad args' : 'ok', images: [], isError: c.name === 'ps_ping' })
      }),
      new AbortController().signal
    );
    expect(end).toBe('stuck');
    // Three steps ran in full (both calls answered each time); the fourth was never asked for.
    expect(history.filter((m) => m.role === 'tool')).toHaveLength(6);
    expect((history[history.length - 1] as { text: string }).text).toContain('"ps_ping" failed 3 times in a row');
  });

  it('a success resets the failure count, a declined call does not count, and no limit means none', async () => {
    const results = [true, true, false, true, true, false];
    let i = 0;
    const mk = () => [1, 2, 3, 4, 5, 6].map((n): ProviderReply => ({ text: '', toolCalls: [{ id: `p${n}`, name: 'ps_ping', args: { n } }] })).concat([{ text: 'done', toolCalls: [] }]);
    const run = async (extra: Partial<TurnDeps>) => {
      i = 0;
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      const end = await runTurn(history, deps(scripted(mk()), { runTool: async () => ({ text: 'r', images: [], isError: results[i++] }), ...extra }), new AbortController().signal);
      return end;
    };
    expect(await run({ maxFailures: 3 })).toBe('done');
    expect(await run({})).toBe('done');
    let asked = 0;
    const declined = await run({
      maxFailures: 1,
      needsApproval: () => ({ destructive: false, everyTime: true }),
      approve: async () => {
        asked++;
        return false;
      }
    });
    expect(declined).toBe('done');
    expect(asked).toBe(6);
  });

  describe('with moveOn, where nobody watches', () => {
    const two = [...tools, { name: 'ps_other', description: 'd', inputSchema: { type: 'object' } }];
    /** Answers with `reply` until the script runs out; keeps the tool names each request offered. */
    const provider = (steps: ProviderReply[], offered: string[][]): Provider => ({
      id: 'openai-compatible',
      sendsImages: false,
      complete: async (r) => {
        offered.push(r.tools.map((t) => t.name));
        return steps[offered.length - 1] ?? { text: 'done', toolCalls: [] };
      }
    });
    const bad = (n: number, name = 'ps_ping'): ProviderReply => ({ text: '', toolCalls: [{ id: `${name}${n}`, name, args: { n } }] });

    it('switches off a tool that keeps failing, says so, and goes on to the end', async () => {
      const offered: string[][] = [];
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      const ran: string[] = [];
      const state = newTurnState();
      const end = await runServerTurn(
        history,
        {
          ...deps(provider([bad(1), bad(2), bad(3), bad(4), { text: '', toolCalls: [call('ps_other', 'o')] }], offered)),
          tools: two,
          maxFailures: 3,
          moveOn: true,
          state,
          runTool: async (c) => {
            ran.push(c.name);
            return { text: c.name === 'ps_ping' ? 'bad args' : 'ok', images: [], isError: c.name === 'ps_ping' };
          }
        },
        new AbortController().signal
      );
      expect(end).toBe('done');
      // Offered until its third failure, never after; a fourth call to it is answered without running.
      expect(offered.map((o) => o.includes('ps_ping'))).toEqual([true, true, true, false, false, false]);
      expect(ran).toEqual(['ps_ping', 'ps_ping', 'ps_ping', 'ps_other']);
      const cards = history.filter((m) => m.role === 'tool') as Array<{ text: string }>;
      expect(cards[1]!.text).toBe('bad args');
      expect(cards[2]!.text).toMatch(/^bad args\n\nps_ping keeps failing, so it is switched off/);
      expect(cards[3]!.text).toMatch(/^ps_ping keeps failing/);
      expect(history.some((m) => m.role === 'notice')).toBe(false);
      expect(state.off).toEqual(['ps_ping']);
      // The next message starts with everything again.
      expect(newTurnState().off).toBeUndefined();
    });

    it('does not run a step for the third time in a row, and pauses only once its patience is used up', async () => {
      const offered: string[][] = [];
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      let ran = 0;
      const same = Array.from({ length: 40 }, () => ({ text: '', toolCalls: [call('ps_ping', 'a')] }));
      const end = await runServerTurn(
        history,
        {
          ...deps(provider(same, offered)),
          moveOn: true,
          runTool: async () => {
            ran++;
            return { text: 'pong', images: [], isError: false };
          }
        },
        new AbortController().signal
      );
      expect(end).toBe('stuck');
      // Two runs and no more, however often it asks.
      expect(ran).toBe(2);
      expect(offered).toHaveLength(2 + MOVE_ON_LIMIT + 1);
      expect(history.filter((m) => m.role === 'tool' && /over and over/.test(m.text))).toHaveLength(MOVE_ON_LIMIT);
      expect((history.at(-1) as { text: string }).text).toContain('3 times in a row');
    });

    it('runs a held step again once another step came between', async () => {
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      const ran: string[] = [];
      const step = (name: string): ProviderReply => ({ text: '', toolCalls: [call(name, 'a')] });
      const end = await runServerTurn(
        history,
        {
          ...deps(provider([...Array(3).fill(step('ps_ping')), step('ps_other'), step('ps_ping')], [])),
          tools: two,
          moveOn: true,
          runTool: async (c) => {
            ran.push(c.name);
            return { text: 'ok', images: [], isError: false };
          }
        },
        new AbortController().signal
      );
      expect(end).toBe('done');
      expect(ran).toEqual(['ps_ping', 'ps_ping', 'ps_other', 'ps_ping']);
    });

    it('pauses when it keeps asking for a tool that is switched off, whatever the settings', async () => {
      const offered: string[][] = [];
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      let ran = 0;
      const end = await runServerTurn(
        history,
        {
          ...deps(provider(Array.from({ length: 40 }, (_, n) => bad(n)), offered)),
          maxFailures: 3,
          moveOn: true,
          runTool: async () => {
            ran++;
            return { text: 'bad args', images: [], isError: true };
          }
        },
        new AbortController().signal
      );
      expect(end).toBe('stuck');
      expect(ran).toBe(3);
      expect(offered).toHaveLength(3 + MOVE_ON_LIMIT + 1);
      expect(history.filter((m) => m.role === 'tool' && m.pending)).toHaveLength(0);
      expect((history.at(-1) as { text: string }).text).toContain('kept asking for "ps_ping"');
    });

    it('pauses once that many tools are switched off', async () => {
      const names = Array.from({ length: MOVE_ON_LIMIT + 1 }, (_, i) => `t${i}`);
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      const end = await runServerTurn(
        history,
        {
          ...deps(provider(names.map((n, i) => bad(i, n)), [])),
          tools: names.map((name) => ({ name, description: 'd', inputSchema: { type: 'object' } })),
          maxFailures: 1,
          moveOn: true,
          runTool: async () => ({ text: 'no', images: [], isError: true })
        },
        new AbortController().signal
      );
      expect(end).toBe('stuck');
      expect((history.at(-1) as { text: string }).text).toContain(`"t${MOVE_ON_LIMIT}" failed`);
    });

    /** Runs the script with moveOn on tools by these names; every call of a name in `broken` (as it runs) fails. */
    async function moveOn(names: string[], steps: ProviderReply[], broken: string[], extra: Partial<Parameters<typeof runServerTurn>[1]> = {}) {
      const offered: string[][] = [];
      const ran: string[] = [];
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      const state = extra.state ?? newTurnState();
      const end = await runServerTurn(
        history,
        {
          ...deps(provider(steps, offered)),
          tools: names.map((name) => ({ name, description: 'd', inputSchema: { type: 'object' } })),
          maxFailures: 3,
          moveOn: true,
          runTool: async (c) => {
            ran.push(c.name);
            return { text: 'ran', images: [], isError: broken.includes(c.name) };
          },
          ...extra,
          state
        },
        new AbortController().signal
      );
      return { end, offered, ran, history, state, cards: history.filter((m) => m.role === 'tool') };
    }
    const asHistory = (c: ToolCall): ToolCall => (c.name === 'look' ? c : { ...c, name: 'history', args: { op: c.name, ...c.args } });

    it('counts and switches off the verb, whichever small tool or name asked for it', async () => {
      const steps = [bad(1, 'undo'), bad(2, 'redo'), bad(3, 'undo'), bad(4, 'redo'), bad(5, 'history'), bad(6, 'undo')];
      const { end, offered, ran, state, cards } = await moveOn(['undo', 'redo', 'look', 'history'], steps, ['history'], { smallTools: asHistory });
      expect(end).toBe('done');
      // Three failures of the one verb, and not another run by any of its names.
      expect(ran).toEqual(['history', 'history', 'history']);
      expect(state.off).toEqual(['history']);
      expect(cards[2]!.text).toMatch(/\n\nundo keeps failing, so it is switched off/);
      expect(cards.slice(3).map((c) => c.text.split(' keeps failing')[0])).toEqual(['redo', 'history', 'undo']);
      // What is switched off is not offered, and a small tool of it goes once it is known to be one.
      expect(offered[3]).toEqual(['redo', 'look']);
      expect(offered[4]).toEqual(['look']);
    });

    it('keeps what is switched off through a pause and a save', async () => {
      const first = await moveOn(['undo', 'look'], [bad(1, 'undo'), bad(2, 'undo'), bad(3, 'undo')], ['history'], { smallTools: asHistory });
      const state = JSON.parse(JSON.stringify(first.state)) as typeof first.state;
      const second = await moveOn(['undo', 'look'], [bad(4, 'undo'), bad(5, 'look')], [], { smallTools: asHistory, state });
      expect(second.offered[0]).toEqual(['look']);
      expect(second.ran).toEqual(['look']);
      expect(second.state.held).toBe(1);
    });

    it('switches off every tool that reaches the limit in one step', async () => {
      const both = (n: number): ProviderReply => ({ text: '', toolCalls: [...bad(n, 'a').toolCalls, ...bad(n, 'b').toolCalls] });
      const { end, offered, state, cards } = await moveOn(['a', 'b', 'c'], [both(1), both(2), both(3)], ['a', 'b']);
      expect(end).toBe('done');
      expect(state.off).toEqual(['a', 'b']);
      expect(offered[3]).toEqual(['c']);
      expect(cards.slice(-2).map((c) => c.text)).toEqual([expect.stringContaining('a keeps failing'), expect.stringContaining('b keeps failing')]);
    });

    it('never switches off load_tools, and does not name a tool as ready that is switched off', async () => {
      const spec = (name: string) => ({ name, description: 'd', inputSchema: { type: 'object' } });
      const catalog = buildCatalog(['preview', 'retouch', 'recolor', 'develop'].map(spec), {
        verbFamilies: new Map([['preview', 'photos'], ...['retouch', 'recolor', 'develop'].map((n): [string, string] => [n, 'editing'])])
      });
      const load = (n: number, families: unknown): ProviderReply => ({ text: '', toolCalls: [{ id: `l${n}`, name: 'load_tools', args: { families } }] });
      const steps = [
        load(1, ['nope']),
        load(2, ['none']),
        load(3, []),
        load(4, ['retouch']),
        bad(1, 'retouch'),
        bad(2, 'retouch'),
        bad(3, 'retouch'),
        bad(1, 'develop'),
        bad(2, 'develop'),
        bad(3, 'develop'),
        bad(4, 'develop'),
        load(5, ['retouch', 'raw']),
        load(6, ['raw'])
      ];
      const { end, offered, state, cards } = await moveOn([], steps, ['retouch', 'develop'], { catalog });
      expect(end).toBe('done');
      expect(state.off).toEqual(['retouch', 'develop']);
      expect(offered.at(-1)).toEqual(['preview', 'load_tools', 'recolor']);
      expect(cards.at(-2)!.text).toMatch(/^Loaded Raw development \(every tool is switched off for now\); Retouch and objects \(recolor\)\. You can call these tools now\./);
      expect(cards.at(-1)!.text).toMatch(/^Loaded Raw development \(every tool is switched off for now\)\. Loaded families: /);
    });

    it('counts a step and a refusal before it saves them', async () => {
      const saved: string[] = [];
      const state = { ...newTurnState(), off: ['a'] };
      await moveOn(['a', 'b'], [bad(1, 'a')], [], { state, onChange: () => void saved.push(JSON.stringify(state)) });
      expect(saved.map((s) => JSON.parse(s))).toEqual([expect.objectContaining({ steps: 1, held: 1 })]);
    });
  });

  it('keeps what a small tool runs as on its card while it asks, and no longer', async () => {
    for (const yes of [true, false]) {
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      const asking: unknown[] = [];
      const script = scripted([{ text: '', toolCalls: [call('ps_ping', 'a')] }, { text: 'done', toolCalls: [] }]);
      const extra: Partial<TurnDeps> = {
        smallTools: (c) => ({ ...c, name: 'verb', args: { op: 'x' } }),
        needsApproval: () => ({ destructive: false, everyTime: true }),
        approve: async () => {
          asking.push(structuredClone((history[2] as { runs?: unknown }).runs));
          return yes;
        }
      };
      await runTurn(history, deps(script, extra), new AbortController().signal);
      expect(asking).toEqual([{ name: 'verb', args: { op: 'x' } }]);
      expect(history[2]).not.toHaveProperty('runs');
    }
  });

  it("answers the call when a host's function throws, and goes on", async () => {
    for (const extra of [
      { smallTools: () => { throw new Error('no such tool here'); } },
      { needsApproval: async () => { throw new Error('no such tool here'); } }
    ] satisfies Partial<TurnDeps>[]) {
      const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
      let ran = 0;
      const runTool = async () => (ran++, { text: 'ok', images: [], isError: false });
      const script = scripted([{ text: '', toolCalls: [call('ps_ping', 'a')] }, { text: 'done', toolCalls: [] }]);
      expect(await runTurn(history, deps(script, { ...extra, runTool }), new AbortController().signal)).toBe('done');
      expect(ran).toBe(0);
      expect(history[2]).toMatchObject({ role: 'tool', isError: true, pending: false, text: 'no such tool here' });
    }
  });

  it("runs a host's own small tools through its function", async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const ran: ToolCall[] = [];
    await runTurn(
      history,
      deps(scripted([{ text: '', toolCalls: [call('ps_ping', 'a')] }, { text: 'done', toolCalls: [] }]), {
        smallTools: (c) => ({ ...c, name: 'verb', args: { op: 'x' } }),
        runTool: async (c) => {
          ran.push(c);
          return { text: 'ok', images: [], isError: false };
        }
      }),
      new AbortController().signal
    );
    expect(ran).toMatchObject([{ name: 'verb', args: { op: 'x' } }]);
    // The card keeps the call as the model made it.
    expect(history[2]).toMatchObject({ role: 'tool', name: 'ps_ping' });
  });

  it("refuses a denied tool a host's own function leads to", async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    let ran = 0;
    await runTurn(
      history,
      deps(scripted([{ text: '', toolCalls: [call('ps_ping', 'a')] }, { text: 'done', toolCalls: [] }]), {
        smallTools: (c) => ({ ...c, name: 'execute_script' }),
        runTool: async () => {
          ran++;
          return { text: 'ok', images: [], isError: false };
        }
      }),
      new AbortController().signal
    );
    expect(ran).toBe(0);
    expect(history[2]).toMatchObject({ role: 'tool', isError: true, text: '"execute_script" is not available in the chat.' });
  });

  it('runs a denied tool only for a host that allows it by name, and never one that runs code', async () => {
    const asked = ['batch', 'run_steps', 'execute_script', 'actions'];
    const offered = asked.map((name) => ({ name, description: '', inputSchema: { type: 'object' } }));
    const ran = async (extra: Partial<TurnDeps>) => {
      const names: string[] = [];
      const calls = asked.map((name, i) => call(name, `c${i}`));
      const runTool = async (c: ToolCall) => (names.push(c.name), { text: 'done', images: [], isError: false });
      const replies = [{ text: '', toolCalls: calls }, { text: 'ok', toolCalls: [] }];
      await runTurn([{ role: 'user', text: 'x' }], deps(scripted(replies), { tools: offered, runTool, ...extra }), new AbortController().signal);
      return names;
    };
    expect(await ran({})).toEqual([]);
    expect(await ran({ allowed: new Set(['batch']) })).toEqual(['batch']);
    expect(await ran({ allowed: new Set(asked) })).toEqual(['batch', 'run_steps']);
  });

  it('does not count a call the host left out as a failure of its tool', async () => {
    const end = (notRun: boolean) =>
      runTurn(
        [{ role: 'user', text: 'x' }],
        deps(scripted([{ text: '', toolCalls: [call('ps_ping', 'a'), call('ps_ping', 'b')] }, { text: 'ok', toolCalls: [] }]), {
          maxFailures: 2,
          runTool: async () => ({ text: 'no', images: [], isError: true, ...(notRun ? { notRun } : {}) })
        }),
        new AbortController().signal
      );
    expect(await end(true)).toBe('done');
    expect(await end(false)).toBe('stuck');
  });

  it('stop leaves every tool call answered', async () => {
    const ctl = new AbortController();
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    const end = await runTurn(
      history,
      deps(scripted([{ text: '', toolCalls: [call('ps_ping', 'a'), call('ps_ping', 'b')] }]), {
        runTool: async () => {
          ctl.abort();
          throw new Error('aborted');
        }
      }),
      ctl.signal
    );
    expect(end).toBe('stopped');
    const results = history.filter((m) => m.role === 'tool') as { pending?: boolean }[];
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.pending === false)).toBe(true);
  });

  it('a cancelled model call is a stop, other failures are shown on the reply', async () => {
    const h1: ChatMsg[] = [{ role: 'user', text: 'x' }];
    expect(await runTurn(h1, deps(scripted([new CancelledError()])), new AbortController().signal)).toBe('stopped');
    expect(h1.map((m) => m.role)).toEqual(['user', 'notice']);
    const h2: ChatMsg[] = [{ role: 'user', text: 'x' }];
    expect(await runTurn(h2, deps(scripted([new Error('Ollama did not answer.')])), new AbortController().signal)).toBe('error');
    expect(h2[1]).toMatchObject({ role: 'assistant', error: 'Ollama did not answer.' });
  });

  it('keeps notices away from the model', async () => {
    const seen: ChatMsg[][] = [];
    const history: ChatMsg[] = [{ role: 'user', text: 'a' }, { role: 'notice', text: 'Paused' }, { role: 'user', text: 'continue' }];
    await runTurn(history, deps(scripted([{ text: 'ok', toolCalls: [] }], seen)), new AbortController().signal);
    expect(seen[0].map((m) => m.role)).toEqual(['user', 'user']);
  });
});

describe('tool selection', () => {
  const named = (names: string[]) => names.map((name) => ({ name, description: '', inputSchema: {} }));
  const all = named(['ps_ping', 'ps_document', 'ps_add_adjustment_layer', 'ps_replace_sky', 'ps_execute_script', 'ps_batch', 'gimp_ping']);
  it('offers every tool for the editor, in the engine order, and none the chat denies', () => {
    expect(chatTools(all).map((t) => t.name)).toEqual(['ps_ping', 'ps_document', 'ps_add_adjustment_layer', 'ps_replace_sky']);
  });
  it('the selection light view keeps the whole schema and names the four edges', () => {
    const schema = { type: 'object', properties: { shape: { type: 'string' }, bottom: { type: 'number' } } };
    const [spec] = toToolSpecs([{ name: 'ps_select', description: 'Make a selection.', inputSchema: schema }], 360, 80);
    expect(spec.description).toContain('left, top, right and bottom');
    expect(Object.keys((spec.inputSchema as { properties: object }).properties)).toEqual(['shape', 'bottom']);
  });
  it('the compose light view says how to get separate, editable layers', () => {
    const [spec] = toToolSpecs([{ name: 'make_graphic', description: 'Lay out a page.', inputSchema: { type: 'object', properties: {} } }], 360, 80);
    expect(spec.description).toContain('data-layer');
  });
  it('the video light view says to read the guide first', () => {
    const [spec] = toToolSpecs([{ name: 'make_video', description: 'Make a video.', inputSchema: { type: 'object', properties: {} } }], 360, 80);
    expect(spec.description).toContain('op=guide');
  });
  it('an approval card lists the files a video reads', () => {
    expect(pathArgLines({ op: 'render', files: { logo: 'C:/brand/logo.svg' } })).toEqual(['files: {"logo":"C:/brand/logo.svg"}']);
  });
  it('the filter light view says what a sharpen call needs', () => {
    const [spec] = toToolSpecs([{ name: 'ps_filter', description: 'Apply a filter.', inputSchema: { type: 'object', properties: {} } }], 360, 80);
    expect(spec.description).toContain('ps_select_layer');
    expect(spec.description).toContain('radius');
  });
  it('a GIMP engine gets the GIMP list even though a few ps_ utilities register for every editor', () => {
    const g = named(['gimp_ping', 'gimp_overview', 'ps_list_capabilities', 'ps_report_problem']);
    expect(chatTools(g).map((t) => t.name)).toEqual(['gimp_ping', 'gimp_overview']);
  });
  it('in Auto with both tool sets, GIMP is offered when Photoshop is known not to be installed', () => {
    const both = named(['ps_ping', 'ps_document', 'ps_make_video', 'gimp_ping', 'gimp_overview']);
    // Like a Mac with only GIMP: the engine registers Photoshop's tools anyway.
    expect(chatTools(both, { photoshopFound: false }).map((t) => t.name)).toEqual(['ps_make_video', 'gimp_ping', 'gimp_overview']);
    // Installed, or not known yet (the check failed or has not answered): Photoshop first, as before.
    expect(chatTools(both, { photoshopFound: true }).map((t) => t.name)).toEqual(['ps_ping', 'ps_document', 'ps_make_video']);
    expect(chatTools(both, { photoshopFound: null }).map((t) => t.name)).toEqual(['ps_ping', 'ps_document', 'ps_make_video']);
    expect(chatTools(both).map((t) => t.name)).toEqual(['ps_ping', 'ps_document', 'ps_make_video']);
    // Without GIMP's tools, a missing Photoshop changes nothing: there is no other editor to offer.
    const psOnly = both.filter((t) => !t.name.startsWith('gimp_'));
    expect(chatTools(psOnly, { photoshopFound: false }).map((t) => t.name)).toEqual(['ps_ping', 'ps_document', 'ps_make_video']);
  });
  it('offers make_graphic, make_video and make_sound for either editor, and leaves out the other editor\'s tools', () => {
    const tools = named(['ps_shape', 'gimp_filter', 'ps_ping', 'gimp_ping', 'make_graphic', 'make_video', 'make_sound', 'list_folder']);
    expect(chatTools(tools, { photoshopFound: true }).map((t) => t.name)).toEqual(['ps_shape', 'ps_ping', 'make_graphic', 'make_video', 'make_sound', 'list_folder']);
    expect(chatTools(tools, { photoshopFound: false }).map((t) => t.name)).toEqual(['gimp_filter', 'gimp_ping', 'make_graphic', 'make_video', 'make_sound', 'list_folder']);
  });
  it('names GIMP as the editor by the same rule', () => {
    expect(prefersGimp(['ps_ping', 'gimp_ping'], false)).toBe(true);
    expect(prefersGimp(['ps_ping', 'gimp_ping'], null)).toBe(false);
    expect(prefersGimp(['ps_ping', 'gimp_ping'], true)).toBe(false);
    expect(prefersGimp(['gimp_ping'], null)).toBe(true);
    expect(prefersGimp(['ps_ping'], false)).toBe(false);
  });
  it('falls back to GIMP names when there are no Photoshop tools', () => {
    expect(chatTools(named(['gimp_ping', 'gimp_overview', 'gimp_batch'])).map((t) => t.name)).toEqual(['gimp_ping', 'gimp_overview']);
  });
  it('never offers a code-running tool in any mode, and reads annotations for approval', () => {
    for (const n of ['execute_script', 'ps_execute_script', 'ps_play_action', 'ps_batch', 'ps_sequence', 'gimp_batch', 'report_problem']) expect(isChatDenied(n)).toBe(true);
    expect(isChatDenied('ps_get_preview')).toBe(false);
    expect(chatTools(all).map((t) => t.name)).not.toContain('ps_execute_script');
    expect(chatTools(all).map((t) => t.name)).not.toContain('ps_batch');
    expect(approvalNeed({ annotations: { readOnlyHint: true } })).toBeNull();
    expect(approvalNeed({ annotations: { readOnlyHint: false } })).toEqual({ destructive: false, everyTime: false });
    expect(approvalNeed({ annotations: { destructiveHint: true } })).toEqual({ destructive: true, everyTime: true });
    expect(approvalNeed({ annotations: { readOnlyHint: true, destructiveHint: true } })).toEqual({ destructive: true, everyTime: true });
    expect(approvalNeed(undefined)).toEqual({ destructive: false, everyTime: false });
  });
  it('compacts a description to its first paragraph', () => {
    expect(compactDescription('One. Two.\n\nThree long.', 100)).toBe('One. Two.');
    expect(compactDescription('word '.repeat(100), 50).length).toBeLessThanOrEqual(53);
  });
  it('shortens field descriptions in a schema without changing its shape', () => {
    const long = 'word '.repeat(60);
    const schema = {
      type: 'object',
      required: ['type'],
      properties: {
        type: { type: 'string', enum: ['curves', 'levels'], description: long },
        stops: { type: 'array', items: { type: 'object', properties: { at: { type: 'number', minimum: 0, description: long } } } }
      }
    };
    const out = compactSchema(schema, 40);
    expect(out.properties.type.description.length).toBeLessThanOrEqual(43);
    expect(out.properties.stops.items.properties.at.description.length).toBeLessThanOrEqual(43);
    expect(out.properties.type.enum).toEqual(['curves', 'levels']);
    expect(out.required).toEqual(['type']);
    expect(out.properties.stops.items.properties.at.minimum).toBe(0);
    expect(schema.properties.type.description).toBe(long); // the engine's copy is left alone
    const [local] = toToolSpecs([{ name: 't', description: 'd', inputSchema: schema }], 100, 40);
    const [hosted] = toToolSpecs([{ name: 't', description: 'd', inputSchema: schema }], 100);
    expect(JSON.stringify(local.inputSchema).length).toBeLessThan(JSON.stringify(hosted.inputSchema).length);
    expect(hosted.inputSchema).toBe(schema);
  });
  it('shows local models a light view of the big tools that only takes valid calls', () => {
    const full = {
      type: 'object',
      required: ['type'],
      properties: {
        type: { type: 'string', enum: ['curves', 'exposure', 'channel_mixer', 'gradient_map'] },
        exp_exposure: { type: 'number' },
        cm_r_from_r: { type: 'number' },
        gm_stops: { type: 'array' },
        into_active_group: { type: 'boolean' },
        name: { type: 'string' }
      }
    };
    const [local] = toToolSpecs([{ name: 'ps_add_adjustment_layer', description: 'd', inputSchema: full }], 100, 80);
    const props = local.inputSchema.properties as Record<string, { enum?: string[] }>;
    expect(Object.keys(props).sort()).toEqual(['exp_exposure', 'name', 'type']);
    expect(props.type.enum).toEqual(['curves', 'exposure']);
    expect(local.inputSchema.required).toEqual(['type']);
    // every field and value left is one the full tool takes
    for (const [k, v] of Object.entries(props)) {
      expect(full.properties).toHaveProperty(k);
      for (const e of v.enum ?? []) expect((full.properties as Record<string, { enum?: string[] }>)[k].enum).toContain(e);
    }
    // hosted models and other tools are untouched
    const [hosted] = toToolSpecs([{ name: 'ps_add_adjustment_layer', description: 'd', inputSchema: full }], 100);
    expect(hosted.inputSchema).toBe(full);
    expect(lightSchema(full, {})).toEqual(full);
  });
});

describe('results', () => {
  it('takes text and PNG/JPEG images, falls back to structured content, and truncates', () => {
    const o = outcomeFromResult({
      content: [
        { type: 'text', text: 'hi' },
        { type: 'image', mimeType: 'image/png', data: 'aGk=' },
        { type: 'image', mimeType: 'image/svg+xml', data: 'aGk=' },
        { type: 'image', mimeType: 'image/png', data: 'not base64!' }
      ]
    });
    expect(o).toEqual({ text: 'hi', images: [{ data: 'aGk=', mimeType: 'image/png' }], isError: false });
    expect(outcomeFromResult({ content: [], structuredContent: { a: 1 } }).text).toBe('{"a":1}');
    expect(outcomeFromResult({ content: [{ type: 'text', text: 'x'.repeat(9000) }] }).text.length).toBeLessThan(8100);
    expect(summarize(o)).toBe('hi · 1 image');
  });
});

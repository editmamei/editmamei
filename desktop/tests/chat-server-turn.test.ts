// The turn as a server runs it: in pieces (pause and go on), saved as it goes, ended on purpose (TurnHalt), and made
// whole again after a run was cut short.
import { describe, expect, it } from 'vitest';
import {
  INTERRUPTED_TEXT,
  NOT_STARTED_TEXT,
  STUCK_REPEATS,
  TurnHalt,
  newTurnState,
  runServerTurn,
  runTurn,
  settleInterrupted,
  type ServerTurnDeps
} from '../src/lib/chat/loop';
import type { ChatMsg, Provider, ProviderReply } from '../src/lib/chat/types';

const tools = [{ name: 'preview', description: 'd', inputSchema: { type: 'object' } }];
const call = (id: string, args: Record<string, unknown> = {}) => ({ id, name: 'preview', args });

function scripted(replies: (ProviderReply | Error)[]): Provider & { calls: number } {
  const p = {
    id: 'openai-compatible' as const,
    sendsImages: true,
    calls: 0,
    async complete() {
      const r = replies[Math.min(p.calls++, replies.length - 1)];
      if (r instanceof Error) throw r;
      return r;
    }
  };
  return p;
}
const deps = (provider: Provider, extra: Partial<ServerTurnDeps> = {}): ServerTurnDeps => ({
  provider,
  system: 's',
  tools,
  runTool: async () => ({ text: 'ok', images: [], isError: false }),
  ...extra
});
const signal = () => new AbortController().signal;

describe('runServerTurn', () => {
  it('pauses before a model call when asked, and goes on from there with the same state', async () => {
    const provider = scripted([
      { text: '', toolCalls: [call('a', { n: 1 })] },
      { text: '', toolCalls: [call('b', { n: 2 })] },
      { text: 'Done.', toolCalls: [] }
    ]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    const state = newTurnState();
    let budget = 1;
    const pause = () => budget-- <= 0;
    expect(await runServerTurn(history, deps(provider, { state, shouldPause: pause }), signal())).toBe('pause');
    expect(provider.calls).toBe(1);
    expect(state.steps).toBe(1);
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool']);

    budget = 5;
    expect(await runServerTurn(history, deps(provider, { state, shouldPause: pause }), signal())).toBe('done');
    expect(provider.calls).toBe(3);
    expect(history.at(-1)).toMatchObject({ role: 'assistant', text: 'Done.' });
  });

  it('counts a repeated step across a pause', async () => {
    const same = { text: '', toolCalls: [call('x', { n: 1 })] };
    const provider = scripted([same]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    const state = newTurnState();
    let left = STUCK_REPEATS - 1;
    expect(await runServerTurn(history, deps(provider, { state, shouldPause: () => left-- <= 0 }), signal())).toBe('pause');
    expect(state.repeats).toBe(STUCK_REPEATS - 1);
    expect(await runServerTurn(history, deps(provider, { state }), signal())).toBe('stuck');
    expect(provider.calls).toBe(STUCK_REPEATS);
  });

  it('carries the step limit across a pause', async () => {
    const provider = scripted([{ text: '', toolCalls: [call('x')] }, { text: '', toolCalls: [call('y', { n: 2 })] }, { text: '', toolCalls: [call('z', { n: 3 })] }]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    const state = newTurnState();
    let left = 2;
    expect(await runServerTurn(history, deps(provider, { state, maxSteps: 3, shouldPause: () => left-- <= 0 }), signal())).toBe('pause');
    expect(await runServerTurn(history, deps(provider, { state, maxSteps: 3 }), signal())).toBe('step_limit');
    expect(provider.calls).toBe(3);
  });

  it('saves each call as pending before it runs, and once its reply is all answered', async () => {
    const provider = scripted([{ text: '', toolCalls: [call('a'), call('b', { n: 2 })] }, { text: 'Done.', toolCalls: [] }]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    const seen: string[][] = [];
    const onChange = () => {
      seen.push(history.map((m) => (m.role === 'tool' ? `tool:${m.pending ? 'running' : 'done'}` : m.role)));
    };
    expect(await runServerTurn(history, deps(provider, { onChange }), signal())).toBe('done');
    expect(seen).toEqual([
      ['user', 'assistant', 'tool:running'],
      ['user', 'assistant', 'tool:done', 'tool:running'],
      ['user', 'assistant', 'tool:done', 'tool:done']
    ]);
  });

  it('leaves a save taken while a call runs that settles as "may have run", not "not run"', async () => {
    const provider = scripted([{ text: '', toolCalls: [call('a'), call('b', { n: 2 })] }, { text: 'Done.', toolCalls: [] }]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    let saved: ChatMsg[] = [];
    let snapshot: ChatMsg[] = [];
    const runTool = async (c: { id: string }) => {
      if (c.id === 'b') snapshot = structuredClone(saved);
      return { text: 'ok', images: [], isError: false };
    };
    await runServerTurn(history, deps(provider, { onChange: () => void (saved = structuredClone(history)), runTool }), signal());
    // The server stopped while b ran: what it had saved is the snapshot.
    expect(settleInterrupted(snapshot)).toBe(true);
    expect(snapshot.filter((m) => m.role === 'tool').map((m) => [m.callId, m.text])).toEqual([
      ['a', 'ok'],
      ['b', INTERRUPTED_TEXT]
    ]);
  });

  it('does not save a refused or stuck reply as it came: the caller saves the end', async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    let saves = 0;
    const end = await runServerTurn(history, deps(scripted([{ text: 'partial', toolCalls: [call('a')], stopReason: 'refusal' }]), { onChange: () => void saves++ }), signal());
    expect(end).toBe('done');
    expect(saves).toBe(0);
    expect(history[1]).toMatchObject({ text: '', toolCalls: [] });

    // Stuck: the third same reply is dropped before anything is saved for it.
    const same = { text: '', toolCalls: [call('x', { n: 1 })] };
    const stuck: ChatMsg[] = [{ role: 'user', text: 'go' }];
    const states: number[] = [];
    expect(await runServerTurn(stuck, deps(scripted([same]), { onChange: () => void states.push(stuck.filter((m) => m.role === 'assistant').length) }), signal())).toBe('stuck');
    expect(Math.max(...states)).toBe(STUCK_REPEATS - 1);
  });

  it('saves a call that never runs (unknown, declined) only once it is answered', async () => {
    const provider = scripted([{ text: '', toolCalls: [{ id: 'u', name: 'nope', args: {} }] }, { text: 'Done.', toolCalls: [] }]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    const seen: boolean[] = [];
    await runServerTurn(history, deps(provider, { onChange: () => void seen.push(history.some((m) => m.role === 'tool' && m.pending === true)) }), signal());
    expect(seen).toEqual([false]);
  });

  it('saves a call that asks first as asking, then as allowed and pending right before it runs', async () => {
    const provider = scripted([{ text: '', toolCalls: [call('a')] }, { text: 'Done.', toolCalls: [] }]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    let saved: ChatMsg[] = [];
    let duringAsk: ChatMsg[] = [];
    let duringRun: ChatMsg[] = [];
    await runServerTurn(
      history,
      deps(provider, {
        onChange: () => void (saved = structuredClone(history)),
        needsApproval: () => ({ destructive: true, everyTime: true }),
        approve: async () => {
          duringAsk = structuredClone(saved);
          return true;
        },
        runTool: async () => {
          duringRun = structuredClone(saved);
          return { text: 'ok', images: [], isError: false };
        }
      }),
      signal()
    );
    // Cut short while asking: the call never ran.
    settleInterrupted(duringAsk);
    expect(duringAsk[2]).toMatchObject({ text: NOT_STARTED_TEXT, approval: { state: 'denied' } });
    // Cut short while it ran: it may have.
    expect(duringRun[2]).toMatchObject({ pending: true, approval: { state: 'allowed' } });
    settleInterrupted(duringRun);
    expect(duringRun[2]).toMatchObject({ text: INTERRUPTED_TEXT, approval: { state: 'allowed' } });
  });

  it('pauses on the first step too', async () => {
    const provider = scripted([{ text: 'never', toolCalls: [] }]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    expect(await runServerTurn(history, deps(provider, { shouldPause: () => true }), signal())).toBe('pause');
    expect(provider.calls).toBe(0);
    expect(history).toEqual([{ role: 'user', text: 'go' }]);
  });

  it('counts failures of a tool named __proto__ as of any other', async () => {
    const provider = scripted([1, 2, 3, 4, 5].map((n) => ({ text: '', toolCalls: [{ id: `p${n}`, name: '__proto__', args: { n } }] })));
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    expect(await runServerTurn(history, deps(provider, { maxFailures: 3 }), signal())).toBe('stuck');
    expect(provider.calls).toBe(3);
  });

  it('counts failures of a tool named like an Object member', async () => {
    // "constructor" is not offered, so each call fails; with different arguments it is never "stuck".
    const provider = scripted([1, 2, 3, 4, 5].map((n) => ({ text: '', toolCalls: [{ id: `c${n}`, name: 'constructor', args: { n } }] })));
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    const state = newTurnState();
    expect(await runServerTurn(history, deps(provider, { maxFailures: 3, state }), signal())).toBe('stuck');
    expect(provider.calls).toBe(3);
    // The same after the counters went through JSON, as a server keeps them.
    const again = { ...newTurnState(), failures: JSON.parse(JSON.stringify({ constructor: 2 })) as Record<string, number> };
    const more: ChatMsg[] = [{ role: 'user', text: 'go' }];
    expect(await runServerTurn(more, deps(scripted([{ text: '', toolCalls: [{ id: 'x', name: 'constructor', args: { n: 9 } }] }]), { maxFailures: 3, state: again }), signal())).toBe('stuck');
  });

  it('takes a TurnHalt made by another copy of the module', async () => {
    const foreign = Object.assign(new Error('Out of time.'), { name: 'TurnHalt', notice: 'Out of time.' });
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    expect(await runServerTurn(history, deps(scripted([foreign])), signal())).toBe('halted');
    expect(history.at(-1)).toEqual({ role: 'notice', text: 'Out of time.' });
  });

  it('ends on a TurnHalt from the provider, with its notice and no empty reply', async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    const end = await runServerTurn(history, deps(scripted([new TurnHalt('This chat reached its limit.', 'limit')])), signal());
    expect(end).toBe('halted');
    expect(history).toEqual([
      { role: 'user', text: 'go' },
      { role: 'notice', text: 'This chat reached its limit.' }
    ]);
  });

  it('ends on a TurnHalt from a tool, answering the calls not yet run', async () => {
    const provider = scripted([{ text: '', toolCalls: [call('a'), call('b', { n: 2 }), call('c', { n: 3 })] }, { text: 'never', toolCalls: [] }]);
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    let ran = 0;
    const runTool = async () => {
      if (++ran === 2) throw new TurnHalt('Signed out of the account.');
      return { text: 'ok', images: [], isError: false };
    };
    expect(await runServerTurn(history, deps(provider, { runTool }), signal())).toBe('halted');
    expect(ran).toBe(2);
    expect(provider.calls).toBe(1);
    const cards = history.filter((m) => m.role === 'tool');
    expect(cards.map((c) => [c.text, c.isError, c.pending])).toEqual([
      ['ok', false, false],
      ['Signed out of the account.', true, false],
      ['Not run: Signed out of the account.', true, false]
    ]);
    expect(history.at(-1)).toEqual({ role: 'notice', text: 'Signed out of the account.' });
  });

  it('leaves the app turn as it was: a halt there is an error', async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    expect(await runTurn(history, deps(scripted([new TurnHalt('stop')])), signal())).toBe('error');
  });
});

describe('settleInterrupted', () => {
  it('answers a running call, a call that never started, and drops an empty reply', () => {
    const history: ChatMsg[] = [
      { role: 'user', text: 'go' },
      { role: 'assistant', text: '', toolCalls: [call('a'), call('b', { n: 2 })] },
      { role: 'tool', callId: 'a', name: 'preview', args: {}, text: '', images: [], isError: false, pending: true }
    ];
    expect(settleInterrupted(history)).toBe(true);
    expect(history.slice(2)).toEqual([
      { role: 'tool', callId: 'a', name: 'preview', args: {}, text: INTERRUPTED_TEXT, images: [], isError: true, pending: false },
      { role: 'tool', callId: 'b', name: 'preview', args: { n: 2 }, text: NOT_STARTED_TEXT, images: [], isError: true }
    ]);

    const placeholder: ChatMsg[] = [{ role: 'user', text: 'go' }, { role: 'assistant', text: '', toolCalls: [] }];
    expect(settleInterrupted(placeholder)).toBe(true);
    expect(placeholder).toEqual([{ role: 'user', text: 'go' }]);
  });

  it('answers a call still waiting for the person as declined and not run', () => {
    const history: ChatMsg[] = [
      { role: 'user', text: 'go' },
      { role: 'assistant', text: '', toolCalls: [call('a')] },
      { role: 'tool', callId: 'a', name: 'preview', args: {}, text: '', images: [], isError: false, pending: true, approval: { state: 'asking', destructive: true } }
    ];
    settleInterrupted(history);
    expect(history[2]).toMatchObject({ text: NOT_STARTED_TEXT, isError: true, pending: false, approval: { state: 'denied', destructive: true } });
  });

  it('puts an answer with the answers of its reply, before what the person said after it', () => {
    const answer = (id: string): ChatMsg => ({ role: 'tool', callId: id, name: 'preview', args: {}, text: 'ok', images: [], isError: false });
    const order = (done: string[]) => {
      const history: ChatMsg[] = [
        { role: 'user', text: 'go' },
        { role: 'assistant', text: '', toolCalls: [call('a'), call('b'), call('c')] },
        ...done.map(answer),
        { role: 'notice', text: 'Stopped.' },
        { role: 'user', text: 'and now?' }
      ];
      expect(settleInterrupted(history)).toBe(true);
      return history.slice(2).map((m) => (m.role === 'tool' ? `${m.callId}${m.text === NOT_STARTED_TEXT ? ' not run' : ''}` : m.role));
    };
    expect(order(['a'])).toEqual(['a', 'b not run', 'c not run', 'notice', 'user']);
    expect(order([])).toEqual(['a not run', 'b not run', 'c not run', 'notice', 'user']);
    expect(order(['b'])).toEqual(['a not run', 'b', 'c not run', 'notice', 'user']);
  });

  it('forgets what a waiting small tool would have run', () => {
    const history: ChatMsg[] = [
      { role: 'assistant', text: '', toolCalls: [call('a')] },
      { role: 'tool', callId: 'a', name: 'preview', args: {}, text: '', images: [], isError: false, pending: true, approval: { state: 'asking', destructive: false }, runs: { name: 'inspect', args: {} } }
    ];
    settleInterrupted(history);
    expect(history[1]).not.toHaveProperty('runs');
  });

  it('changes nothing in a whole history', () => {
    const history: ChatMsg[] = [
      { role: 'user', text: 'go' },
      { role: 'assistant', text: 'Done.', toolCalls: [] }
    ];
    const before = structuredClone(history);
    expect(settleInterrupted(history)).toBe(false);
    expect(history).toEqual(before);
  });
});

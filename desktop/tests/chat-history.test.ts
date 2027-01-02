import { describe, expect, it } from 'vitest';
import {
  HistoryKeeper,
  NEW_CHAT_TITLE,
  chatTitle,
  parseKeepHistory,
  relativeDate,
  restoreChat,
  serializeChat,
  type KeeperDeps
} from '../src/lib/chat/history';
import type { ChatMsg } from '../src/lib/chat/types';

const tool = (extra: Record<string, unknown> = {}): ChatMsg =>
  ({
    role: 'tool',
    callId: 'c1',
    name: 'ps_mark_up',
    args: { a: 1 },
    text: 'ok',
    images: [{ data: 'AAAA', mimeType: 'image/png' }],
    isError: false,
    ...extra
  }) as ChatMsg;

const panel = { uri: 'ui://x', toolName: 'ps_mark_up', input: { a: 1 }, result: { content: [], structuredContent: { k: 1 } } };

describe('serializeChat', () => {
  it('strips pending, keeps panels and provider fields as data, and round trips', () => {
    const msgs: ChatMsg[] = [
      { role: 'user', text: 'hi', images: [{ data: 'BBBB', mimeType: 'image/jpeg' }] },
      { role: 'assistant', text: 'ok', toolCalls: [{ id: 'c1', name: 'ps_mark_up', args: {}, extra: { sig: 's' }, extraFrom: 'p1' }], extra: { reasoning: [1] }, extraFrom: 'p1' },
      tool({ pending: true, panel, runs: { name: 'layer', args: {} } }),
      { role: 'notice', text: 'Stopped.' }
    ];
    const out = serializeChat(msgs);
    const t = out[2] as Extract<ChatMsg, { role: 'tool' }>;
    expect('pending' in t).toBe(false);
    expect('runs' in t).toBe(false);
    expect(t.panel).toEqual(panel);
    expect(out[1]).toEqual(msgs[1]);
    expect(out[0]).toEqual(msgs[0]);
    // the original is untouched
    expect((msgs[2] as { pending?: boolean }).pending).toBe(true);
    expect(JSON.parse(JSON.stringify(out))).toEqual(out);
  });
});

describe('chatTitle', () => {
  it('is the first typed message, on one line, at most 60 characters', () => {
    expect(chatTitle([{ role: 'user', text: '  brighten\n the   photo ' }])).toBe('brighten the photo');
    expect(Array.from(chatTitle([{ role: 'user', text: 'é'.repeat(100) }])).length).toBe(60);
  });
  it('skips panel messages and falls back to New chat', () => {
    expect(chatTitle([{ role: 'user', text: 'from panel', fromPanel: true }, { role: 'user', text: 'mine' }])).toBe('mine');
    expect(chatTitle([])).toBe(NEW_CHAT_TITLE);
    expect(chatTitle([{ role: 'user', text: '   ' }])).toBe(NEW_CHAT_TITLE);
    expect(chatTitle([{ role: 'notice', text: 'x' }])).toBe(NEW_CHAT_TITLE);
  });
});

describe('restoreChat', () => {
  it('closes panels, denies a waiting question, clears pending and drops junk', () => {
    const raw = [
      { role: 'user', text: 'hi' },
      null,
      { role: 'weird' },
      tool({ panel, pending: true, runs: { name: 'layer', args: {} }, approval: { state: 'asking', destructive: false } }),
      tool({ callId: 'c2' })
    ];
    const out = restoreChat(raw);
    expect(out).toHaveLength(3);
    const t = out[1] as Extract<ChatMsg, { role: 'tool' }>;
    expect(t.panelClosed).toBe(true);
    expect(t.panel?.toolName).toBe('ps_mark_up');
    expect(t.pending).toBeUndefined();
    expect(t.runs).toBeUndefined();
    expect(t.approval?.state).toBe('denied');
    expect((out[2] as Extract<ChatMsg, { role: 'tool' }>).panelClosed).toBeUndefined();
    expect(restoreChat('nope')).toEqual([]);
  });
});

describe('relativeDate and the switch', () => {
  it('reads as a relative line', () => {
    const now = 1_000_000;
    expect(relativeDate(now - 5, now)).toBe('just now');
    expect(relativeDate(now - 300, now)).toBe('5 min ago');
    expect(relativeDate(now - 7200, now)).toBe('2 h ago');
    expect(relativeDate(now - 90000, now)).toBe('yesterday');
    expect(relativeDate(now - 3 * 86400, now)).toBe('3 days ago');
  });
  it('is on unless stored off', () => {
    expect(parseKeepHistory(null)).toBe(true);
    expect(parseKeepHistory('garbage')).toBe(true);
    expect(parseKeepHistory('{"keep":false}')).toBe(false);
    expect(parseKeepHistory('{"keep":true}')).toBe(true);
  });
});

function harness(init: ChatMsg[] = [{ role: 'user', text: 'hello' }]) {
  const s = {
    messages: init,
    busy: false,
    enabled: true,
    saves: [] as { id: string | null; title: string; messages: ChatMsg[] }[],
    errors: [] as string[],
    next: 1,
    fail: false,
    timers: [] as (() => void)[]
  };
  const deps: KeeperDeps = {
    save: async (id, title, messages) => {
      if (s.fail) throw new Error('disk');
      s.saves.push({ id, title, messages });
      return id ?? `id${s.next++}`;
    },
    messages: () => s.messages,
    busy: () => s.busy,
    enabled: () => s.enabled,
    onSaved: () => {},
    onError: (m) => s.errors.push(m),
    setTimer: (fn) => s.timers.push(fn) - 1,
    clearTimer: (t) => {
      s.timers[t as number] = () => {};
    }
  };
  const fire = async () => {
    const t = s.timers.splice(0);
    for (const f of t) f();
    await new Promise((r) => setTimeout(r, 0));
  };
  const keeper = new HistoryKeeper(deps);
  return { s, keeper, fire };
}

describe('HistoryKeeper', () => {
  it('saves after a finished turn and keeps the same id for the next save', async () => {
    const { s, keeper, fire } = harness();
    keeper.turnEnded();
    await fire();
    expect(s.saves).toHaveLength(1);
    expect(s.saves[0].id).toBeNull();
    expect(s.saves[0].title).toBe('hello');
    expect(keeper.id).toBe('id1');
    keeper.turnEnded();
    await fire();
    expect(s.saves[1].id).toBe('id1');
  });

  it('never saves while a turn is running', async () => {
    const { s, keeper, fire } = harness();
    s.busy = true;
    keeper.turnEnded();
    await fire();
    await keeper.flush();
    expect(s.saves).toHaveLength(0);
    s.busy = false;
    await keeper.flush();
    expect(s.saves).toHaveLength(1);
  });

  it('saves nothing when there is no user message or saving is off', async () => {
    const empty = harness([{ role: 'notice', text: 'x' }]);
    await empty.keeper.flush();
    expect(empty.s.saves).toHaveLength(0);
    const off = harness();
    off.s.enabled = false;
    off.keeper.turnEnded();
    expect(off.s.timers).toHaveLength(0);
    await off.keeper.flush();
    expect(off.s.saves).toHaveLength(0);
  });

  it('writes nothing while saving is off, and resumes once it is back on (F39)', async () => {
    const { s, keeper, fire } = harness();
    s.enabled = false;
    keeper.turnEnded();
    await fire();
    await keeper.flush();
    expect(s.saves).toHaveLength(0);
    s.enabled = true;
    s.messages = [...s.messages, { role: 'assistant', text: 'hi', toolCalls: [] }];
    keeper.turnEnded();
    await fire();
    expect(s.saves).toHaveLength(1);
    expect(s.saves[0].title).toBe('hello');
  });

  it('starts a new id after a new chat, and writes the last turn first', async () => {
    const { s, keeper } = harness();
    await keeper.flush();
    expect(keeper.id).toBe('id1');
    s.messages = [{ role: 'user', text: 'hello' }, { role: 'assistant', text: 'late', toolCalls: [] }];
    keeper.turnEnded();
    keeper.reset(); // the person clicks New chat before the delay is up
    s.messages = [{ role: 'user', text: 'second' }];
    await keeper.flush();
    expect(keeper.id).toBe('id2');
    expect(s.saves.map((x) => [x.id, x.title])).toEqual([
      [null, 'hello'],
      ['id1', 'hello'],
      [null, 'second']
    ]);
    expect((s.saves[1].messages[1] as { text: string }).text).toBe('late');
  });

  it('continues an opened chat under its id, and stops after it is deleted', async () => {
    const { s, keeper, fire } = harness();
    keeper.adopt('abc');
    await keeper.flush();
    expect(s.saves[0].id).toBe('abc');
    keeper.detach();
    keeper.turnEnded();
    await fire();
    expect(s.saves).toHaveLength(1);
    keeper.reset();
    await keeper.flush();
    expect(s.saves).toHaveLength(2);
  });

  it('shows one quiet line when a save fails and keeps going', async () => {
    const { s, keeper } = harness();
    s.fail = true;
    await keeper.flush();
    expect(s.errors).toEqual(['This chat could not be saved on this computer.']);
    s.fail = false;
    await keeper.flush();
    expect(s.saves).toHaveLength(1);
  });

  it('saves what the chat holds without pending state', async () => {
    const { s, keeper } = harness([{ role: 'user', text: 'go' }, tool({ pending: true })]);
    await keeper.flush();
    expect('pending' in s.saves[0].messages[1]).toBe(false);
  });
});

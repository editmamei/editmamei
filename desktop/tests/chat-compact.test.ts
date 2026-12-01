import { describe, expect, it } from 'vitest';
import { COMPACT_AT, ContextBudget, KEEP_ASSISTANT_CHARS, compactMessages, estimateTokens } from '../src/lib/chat/compact';
import { OllamaStreamParser, ollamaProvider, type OllamaIO } from '../src/lib/chat/ollama';
import type { ChatMsg } from '../src/lib/chat/types';

const user = (text: string): ChatMsg => ({ role: 'user', text });
const tool = (text: string, images = 0): ChatMsg => ({
  role: 'tool',
  callId: 'x',
  name: 'ps_inspect',
  args: {},
  text,
  images: Array.from({ length: images }, () => ({ data: 'AAAA', mimeType: 'image/png' })),
  isError: false
});
const assistant = (text: string): ChatMsg => ({ role: 'assistant', text, toolCalls: [] });
const long = 'First paragraph.\n\n' + 'x'.repeat(2000);

function history(): ChatMsg[] {
  return [user('one'), assistant(long), tool('line a\nline b\n' + 'y'.repeat(3000), 1), user('two'), assistant(long), tool('z'.repeat(500)), user('three'), assistant(long), tool('recent '.repeat(100))];
}

describe('compactMessages', () => {
  it('shortens tool results and long assistant text older than the last two user turns', () => {
    const src = history();
    const { messages, changed } = compactMessages(src);
    expect(changed).toBe(true);
    expect(messages).toHaveLength(src.length);
    const older = messages[2];
    expect(older.role === 'tool' && older.text.length).toBeLessThan(200);
    expect(older.role === 'tool' && older.images).toEqual([]);
    expect(messages[1]).toMatchObject({ role: 'assistant', text: 'First paragraph.' });
  });

  it('leaves the last two user turns and everything after word for word', () => {
    const src = history();
    const { messages } = compactMessages(src);
    expect(messages.slice(3)).toEqual(src.slice(3));
  });

  it('does not change the conversation it was given', () => {
    const src = history();
    const copy = JSON.parse(JSON.stringify(src));
    compactMessages(src);
    expect(src).toEqual(copy);
  });

  it('cuts a first paragraph that is itself long', () => {
    const src = [user('a'), assistant('w'.repeat(2000)), user('b'), user('c')];
    const { messages } = compactMessages(src);
    expect(messages[1].role === 'assistant' && messages[1].text.length).toBeLessThanOrEqual(KEEP_ASSISTANT_CHARS);
  });

  it('does nothing with fewer than two user turns', () => {
    const src = [user('a'), assistant(long), tool('t'.repeat(3000))];
    expect(compactMessages(src).changed).toBe(false);
  });
});

describe('ContextBudget', () => {
  const system = 'sys';
  it('leaves a short conversation alone', () => {
    const b = new ContextBudget(16384);
    expect(b.prepare(system, history()).started).toBe(false);
  });

  it('uses the model-reported size over the estimate', () => {
    const b = new ContextBudget(10000);
    b.record(Math.ceil(10000 * COMPACT_AT) + 1);
    const r = b.prepare(system, history());
    expect(r.started).toBe(true);
    expect(r.messages).not.toEqual(history());
  });

  it('does not shorten below the threshold, even for a big estimate', () => {
    const b = new ContextBudget(10000);
    b.record(100);
    expect(b.prepare(system, history(), 500000).started).toBe(false);
  });

  it('falls back to the estimate when nothing was measured', () => {
    const b = new ContextBudget(2000);
    expect(estimateTokens(system, history())).toBeGreaterThan(1200);
    expect(b.prepare(system, history()).started).toBe(true);
  });

  it('reports the start once and keeps shortening afterwards', () => {
    const b = new ContextBudget(10000);
    b.record(9000);
    expect(b.prepare(system, history()).started).toBe(true);
    b.record(100);
    const again = b.prepare(system, history());
    expect(again.started).toBe(false);
    expect(again.messages).not.toEqual(history());
  });
});

describe('Ollama wiring', () => {
  it('reads prompt_eval_count from the final line', () => {
    const p = new OllamaStreamParser(() => {});
    p.push(JSON.stringify({ message: { content: 'hi' }, done: false }));
    p.push(JSON.stringify({ done: true, done_reason: 'stop', prompt_eval_count: 1234 }));
    expect(p.promptTokens).toBe(1234);
  });

  it('sends the shortened conversation and tells the caller once', async () => {
    const bodies: { messages: { content: string }[] }[] = [];
    const io: OllamaIO = {
      async chat(_id, body, onLine) {
        bodies.push(body as never);
        onLine(JSON.stringify({ message: { content: 'ok' }, done: true, prompt_eval_count: 9000 }));
      }
    };
    const budget = new ContextBudget(10000);
    budget.record(9000);
    let notices = 0;
    const provider = ollamaProvider(io, { model: 'm', numCtx: 10000, vision: false, thinking: false, budget, onCompacted: () => notices++ });
    const req = { system: 's', messages: history(), tools: [], signal: new AbortController().signal, onText: () => {} };
    await provider.complete(req);
    await provider.complete(req);
    expect(notices).toBe(1);
    const full = JSON.stringify(history());
    expect(JSON.stringify(bodies[0]).length).toBeLessThan(full.length);
    expect(req.messages).toEqual(history());
  });
});

describe('a long turn', () => {
  const steps = (n: number): ChatMsg[] => [user('go'), ...Array.from({ length: n }, (_, i) => tool(`result ${i}\n` + 'z'.repeat(800)))];

  it('shortens the older results and keeps the newest two in full', () => {
    const src = steps(9);
    const { messages, changed } = compactMessages(src);
    expect(changed).toBe(true);
    for (let i = 1; i <= 7; i++) expect(messages[i].role === 'tool' && messages[i].text.length).toBeLessThan(200);
    expect(messages.slice(8)).toEqual(src.slice(8));
  });

  it('leaves a turn with six steps or fewer alone', () => {
    expect(compactMessages(steps(6)).changed).toBe(false);
  });
});

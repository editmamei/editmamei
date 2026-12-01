import { describe, expect, it } from 'vitest';
import type { JSONRPCMessage } from '@modelcontextprotocol/client';
import { LineTransport, type LineIO } from '../src/lib/transport';

function fakeIO() {
  const sent: string[] = [];
  let lineCb: (l: string) => void = () => {};
  let exitCb: () => void = () => {};
  let started = 0;
  let stopped = 0;
  const io: LineIO = {
    async start() {
      started++;
    },
    async stop() {
      stopped++;
    },
    async send(line) {
      sent.push(line);
    },
    async onLine(cb) {
      lineCb = cb;
      return () => {
        lineCb = () => {};
      };
    },
    async onExit(cb) {
      exitCb = cb;
      return () => {
        exitCb = () => {};
      };
    }
  };
  return {
    io,
    sent,
    push: (l: string) => lineCb(l),
    exit: () => exitCb(),
    counts: () => ({ started, stopped })
  };
}

const ping: JSONRPCMessage = { jsonrpc: '2.0', id: 1, method: 'ping' };

describe('LineTransport', () => {
  it('sends one JSON line per message with no trailing newline', async () => {
    const f = fakeIO();
    const t = new LineTransport(f.io);
    await t.start();
    await t.send(ping);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).not.toMatch(/\n/);
    expect(JSON.parse(f.sent[0])).toEqual(ping);
    expect(f.counts().started).toBe(1);
  });

  it('parses incoming lines, ignoring blanks, and reports garbage without closing', async () => {
    const f = fakeIO();
    const t = new LineTransport(f.io);
    const got: JSONRPCMessage[] = [];
    const errors: Error[] = [];
    t.onmessage = (m) => got.push(m);
    t.onerror = (e) => errors.push(e);
    await t.start();
    f.push('');
    f.push('not json');
    f.push(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) + '\r');
    expect(got).toHaveLength(1);
    expect(errors).toHaveLength(1);
  });

  it('fires onclose once when the pipe exits, and refuses further sends', async () => {
    const f = fakeIO();
    const t = new LineTransport(f.io);
    let closes = 0;
    t.onclose = () => closes++;
    await t.start();
    f.exit();
    f.exit();
    expect(closes).toBe(1);
    await expect(t.send(ping)).rejects.toThrow(/closed/);
  });

  it('close() stops the pipe and fires onclose', async () => {
    const f = fakeIO();
    const t = new LineTransport(f.io);
    let closes = 0;
    t.onclose = () => closes++;
    await t.start();
    await t.close();
    expect(f.counts().stopped).toBe(1);
    expect(closes).toBe(1);
  });
});

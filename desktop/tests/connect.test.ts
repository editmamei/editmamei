import { describe, expect, it } from 'vitest';
import {
  expiryLabel,
  isConnectFileLink,
  listConnectPhotos,
  makeConnectFetch,
  parsePhotoLists,
  sizeLabel
} from '../src/lib/connect';

const TOKEN = '0123456789abcdef0123456789abcdef';
const LINK = `https://connect.editmamei.com/files/${TOKEN}/edited.jpg`;

describe('isConnectFileLink', () => {
  it('accepts Connect\'s own /files/ route and nothing else', () => {
    expect(isConnectFileLink(LINK)).toBe(true);
    for (const bad of [
      `${LINK}?x=1`,
      `${LINK}#f`,
      `https://evil.example/files/${TOKEN}/edited.jpg`,
      `http://connect.editmamei.com/files/${TOKEN}/edited.jpg`,
      `https://u:p@connect.editmamei.com/files/${TOKEN}/edited.jpg`,
      `https://connect.editmamei.com/v/${TOKEN}/edited.jpg`,
      `https://connect.editmamei.com/files/${TOKEN}/.x`,
      'https://connect.editmamei.com/files/short/x.jpg',
      'nonsense',
      '',
      7,
      null
    ]) {
      expect(isConnectFileLink(bad)).toBe(false);
    }
  });
});

describe('parsePhotoLists', () => {
  it('keeps well-formed rows and drops the rest', () => {
    const out = parsePhotoLists({
      downloads: [
        { name: 'a.jpg', url: LINK, expires_at: '2026-12-01T00:00:00Z' },
        { name: 'b.jpg', url: 'https://evil.example/x' },
        { name: 'c.jpg' },
        null,
        { url: LINK }
      ],
      uploads: [
        { source: 'upload:x1', name: 'IMG_1.heic', format: 'heic', bytes: 2097152, uploaded_at: '2026-11-30T10:00:00Z' },
        { source: 'upload:x2' },
        'nope'
      ]
    });
    expect(out.downloads.map((d) => d.name)).toEqual(['a.jpg', 'photo']);
    expect(out.uploads).toEqual([
      { name: 'IMG_1.heic', format: 'heic', bytes: 2097152, uploadedAt: '2026-11-30T10:00:00Z' }
    ]);
  });
  it('cleans control characters from names and survives nonsense', () => {
    const out = parsePhotoLists({ downloads: [{ name: 'a\u0000\nb.jpg', url: LINK }] });
    expect(out.downloads[0].name).toBe('a  b.jpg');
    expect(parsePhotoLists(null)).toEqual({ downloads: [], uploads: [] });
    expect(parsePhotoLists('x')).toEqual({ downloads: [], uploads: [] });
    expect(parsePhotoLists({ downloads: 5, uploads: {} })).toEqual({ downloads: [], uploads: [] });
  });
});

describe('labels', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  it('says when a link ends', () => {
    expect(expiryLabel('2026-11-30T12:20:00Z', now)).toBe('expires in 20 min');
    expect(expiryLabel('2026-11-30T15:00:00Z', now)).toBe('expires in 3 h');
    expect(expiryLabel('2026-12-05T12:00:00Z', now)).toBe('expires in 5 days');
    expect(expiryLabel('2026-11-30T11:00:00Z', now)).toBe('expired');
    expect(expiryLabel('', now)).toBe('');
    expect(expiryLabel('nonsense', now)).toBe('');
  });
  it('sizes', () => {
    expect(sizeLabel(100)).toBe('1 KB');
    expect(sizeLabel(3 * 1048576)).toBe('3.0 MB');
  });
});

type Call = { method: string; url: string; headers: [string, string][]; body: string | null };

describe('makeConnectFetch', () => {
  it('sends a POST through the one command and builds a Response from the answer', async () => {
    const calls: Call[] = [];
    const f = makeConnectFetch(async (cmd, args) => {
      expect(cmd).toBe('connect_http');
      calls.push(args as unknown as Call);
      return { status: 200, headers: [['content-type', 'application/json']], body: '{"ok":1}' };
    });
    const res = await f('https://connect.editmamei.com/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: '{"a":1}'
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: 1 });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].body).toBe('{"a":1}');
    expect(calls[0].headers).toContainEqual(['content-type', 'application/json']);
  });
  it('answers a GET locally with 405 and never calls Rust', async () => {
    let called = false;
    const f = makeConnectFetch(async () => {
      called = true;
      return {};
    });
    const res = await f('https://connect.editmamei.com/mcp', { method: 'GET' });
    expect(res.status).toBe(405);
    expect(called).toBe(false);
  });
  it('gives a body-less status no body, and turns a Rust refusal into an Error', async () => {
    const f = makeConnectFetch(async () => ({ status: 202, headers: [], body: '' }));
    expect((await f('https://connect.editmamei.com/mcp', { method: 'POST', body: '{}' })).status).toBe(202);
    const g = makeConnectFetch(async () => {
      throw 'This app may not call "export_photo" on Editmamei Connect.';
    });
    await expect(g('https://connect.editmamei.com/mcp', { method: 'POST', body: '{}' })).rejects.toThrow(/may not call/);
  });
});

/** A stand-in for the Rust command: an MCP server that lists one download. */
function fakeRust(log: string[]) {
  return async (_cmd: string, args: Record<string, unknown>) => {
    const method = args.method as string;
    log.push(`http:${method}`);
    if (method !== 'POST') return { status: 200, headers: [], body: '' };
    const msg = JSON.parse(args.body as string) as { id?: number; method: string; params?: { name?: string } };
    log.push(`rpc:${msg.method}`);
    const reply = (result: unknown, extra: [string, string][] = []) => ({
      status: 200,
      headers: [['content-type', 'application/json'], ...extra] as [string, string][],
      body: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })
    });
    switch (msg.method) {
      case 'initialize':
        return reply(
          { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } },
          [['mcp-session-id', 'sess-1']]
        );
      case 'tools/list':
        return reply({ tools: [{ name: 'my_photos', inputSchema: { type: 'object' } }] });
      case 'tools/call':
        log.push(`call:${msg.params?.name}`);
        return reply({
          content: [{ type: 'text', text: '1 photo' }],
          structuredContent: { uploads: [], downloads: [{ name: 'edited.jpg', url: LINK, expires_at: '2026-12-01T00:00:00Z' }] }
        });
      default:
        return { status: 202, headers: [], body: '' };
    }
  };
}

describe('listConnectPhotos', () => {
  it('runs a short MCP session and asks only for my_photos', async () => {
    const log: string[] = [];
    const lists = await listConnectPhotos(fakeRust(log));
    expect(lists.downloads).toEqual([{ name: 'edited.jpg', url: LINK, expiresAt: '2026-12-01T00:00:00Z' }]);
    expect(log.filter((l) => l.startsWith('call:'))).toEqual(['call:my_photos']);
  });
  it('ends its session, and sends only what the Rust rule allows', async () => {
    const log: string[] = [];
    await listConnectPhotos(fakeRust(log));
    // the verbs: POST for messages, DELETE to end the session; the optional GET stream never leaves the window
    expect(new Set(log.filter((l) => l.startsWith('http:')))).toEqual(new Set(['http:POST', 'http:DELETE']));
    expect(log.at(-1)).toBe('http:DELETE');
    // Every JSON-RPC method the real SDK sent must pass the same rule as `check_request` in connect.rs
    // (initialize, ping, tools/list, tools/call, notifications/*). An SDK upgrade that adds a method fails here.
    const allowed = (m: string) =>
      ['initialize', 'ping', 'tools/list', 'tools/call'].includes(m) || m.startsWith('notifications/');
    const sent = log.filter((l) => l.startsWith('rpc:')).map((l) => l.slice(4));
    expect(sent.length).toBeGreaterThan(2);
    for (const m of sent) expect(allowed(m), m).toBe(true);
  });
  it('names the sign-in it is for in every request of the session, and none when it was given none', async () => {
    for (const era of [7, undefined]) {
      const eras: unknown[] = [];
      const rust = fakeRust([]);
      await listConnectPhotos((cmd, args) => {
        eras.push(args.era);
        return rust(cmd, args);
      }, era);
      expect(eras.length).toBeGreaterThan(2);
      expect(new Set(eras)).toEqual(new Set([era]));
    }
  });
  it('says what Connect said when the tool fails', async () => {
    const rust = async (_c: string, args: Record<string, unknown>) => {
      const msg = JSON.parse((args.body as string) ?? '{}') as { id?: number; method?: string };
      if (args.method !== 'POST') return { status: 200, headers: [], body: '' };
      const reply = (result: unknown) => ({
        status: 200,
        headers: [['content-type', 'application/json']] as [string, string][],
        body: JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })
      });
      if (msg.method === 'initialize')
        return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'f', version: '1' } });
      if (msg.method === 'tools/call') return reply({ isError: true, content: [{ type: 'text', text: 'Try again later.' }] });
      if (msg.method === 'tools/list') return reply({ tools: [] });
      return { status: 202, headers: [], body: '' };
    };
    await expect(listConnectPhotos(rust)).rejects.toThrow('Try again later.');
  });
});

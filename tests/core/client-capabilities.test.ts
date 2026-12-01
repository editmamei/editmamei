import { describe, it, expect, vi } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { ClientCapabilities, Transport } from '@modelcontextprotocol/server';
import { EditmameiServer } from '@editmamei/core/server.ts';
import {
  clientTakesPanels,
  currentClientCapabilities,
  runWithClientCapabilities,
} from '@editmamei/core/client-capabilities.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

useSessionLogSandbox();

const UI = 'io.modelcontextprotocol/ui';

describe('clientTakesPanels', () => {
  it('is undefined when no capabilities were seen', () => {
    expect(clientTakesPanels(undefined)).toBeUndefined();
  });

  it('is true when the extension is declared', () => {
    expect(clientTakesPanels({ extensions: { [UI]: {} } } as ClientCapabilities)).toBe(true);
    expect(
      clientTakesPanels({
        extensions: { [UI]: { mimeTypes: ['text/html;profile=mcp-app'] } },
      } as ClientCapabilities)
    ).toBe(true);
  });

  it('is false when capabilities were announced without the extension', () => {
    expect(clientTakesPanels({})).toBe(false);
    expect(clientTakesPanels({ sampling: {} })).toBe(false);
    expect(clientTakesPanels({ extensions: {} } as ClientCapabilities)).toBe(false);
    expect(clientTakesPanels({ extensions: { other: {} } } as ClientCapabilities)).toBe(false);
    expect(clientTakesPanels({ extensions: { [UI]: null } } as unknown as ClientCapabilities)).toBe(
      false
    );
  });
});

describe('currentClientCapabilities', () => {
  it('is undefined outside a call and scoped to the running call', async () => {
    expect(currentClientCapabilities()).toBeUndefined();
    const caps = { sampling: {} };
    await runWithClientCapabilities(caps, async () => {
      await Promise.resolve();
      expect(currentClientCapabilities()).toBe(caps);
    });
    expect(currentClientCapabilities()).toBeUndefined();
  });
});

describe('the calling client reaches tool handlers', () => {
  type Internals = {
    serve(wire: Transport): void;
    toolRegistry: { register(name: string, def: unknown): void };
    telemetry: { shutdown(): Promise<void> };
  };
  type Era = 'legacy' | { pin: '2026-07-28' };
  const ERAS: Array<[string, Era]> = [
    ['2025 initialize', 'legacy'],
    ['2026-07-28', { pin: '2026-07-28' }],
  ];

  function make() {
    const server = new EditmameiServer() as unknown as Internals;
    server.telemetry.shutdown = vi.fn(async () => undefined);
    server.toolRegistry.register('gimp_test_caps', {
      tool: {
        name: 'gimp_test_caps',
        description: 'test tool',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        // Yield first: the answer must survive an await inside the handler.
        await new Promise((r) => setTimeout(r, 5));
        const caps = currentClientCapabilities();
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { takes: clientTakesPanels(caps) ?? 'unknown' },
        };
      },
    });
    return server;
  }

  async function connect(server: Internals, mode: Era, capabilities: Record<string, unknown>) {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    server.serve(serverTransport);
    const client = new Client(
      { name: 'test-host', version: '1.0.0' },
      { capabilities: capabilities as ClientCapabilities, versionNegotiation: { mode } }
    );
    await client.connect(clientTransport);
    return client;
  }

  async function takes(client: Client): Promise<unknown> {
    const res = await client.callTool({ name: 'gimp_test_caps', arguments: {} });
    return (res.structuredContent as { takes: unknown }).takes;
  }

  it.each(ERAS)('reports a declared extension (%s)', async (_name, mode) => {
    const client = await connect(make(), mode, { extensions: { [UI]: {} } });
    expect(await takes(client)).toBe(true);
    await client.close();
  });

  it.each(ERAS)('reports an announced client without the extension (%s)', async (_name, mode) => {
    const client = await connect(make(), mode, {});
    expect(await takes(client)).toBe(false);
    await client.close();
  });

  it.each(ERAS)('keeps two clients on one server apart (%s)', async (_name, mode) => {
    const server = make();
    const withPanels = await connect(server, mode, { extensions: { [UI]: {} } });
    const without = await connect(server, mode, {});
    const [a, b] = await Promise.all([takes(withPanels), takes(without)]);
    expect(a).toBe(true);
    expect(b).toBe(false);
    await withPanels.close();
    await without.close();
  });
});

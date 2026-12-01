/**
 * A module's interceptor through a real tools/call: the advertised output schema carries the
 * fields it adds, and the augmented result reaches a client that validates against it. Also
 * pins the server's use of Kernel.callTool as the client dispatch.
 */

import { describe, it, expect, vi } from 'vitest';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/server';
import { EditmameiServer } from '@editmamei/core/server.ts';
import { KERNEL_ABI, type EditmameiModule } from '@editmamei/kernel/host-api.ts';
import type { Kernel } from '@editmamei/kernel/kernel.ts';
import type { ToolDefinition } from '@editmamei/core/tool-registry.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

useSessionLogSandbox();

type Internals = {
  serve(wire: Transport): void;
  kernel: Kernel;
  telemetry: { recordClientConnected(info: unknown): void; shutdown(): Promise<void> };
};

const probe: ToolDefinition = {
  tool: {
    name: 'ps_probe_intercept',
    description: 'Test probe.',
    inputSchema: { type: 'object' },
    outputSchema: {
      type: 'object',
      properties: { ok: { type: 'boolean' } },
      required: ['ok'],
      additionalProperties: false,
    },
  },
  handler: async () => ({
    content: [{ type: 'text', text: 'done' }],
    structuredContent: { ok: true },
  }),
};

async function connected(withInterceptor: boolean) {
  const server = new EditmameiServer() as unknown as Internals;
  server.telemetry.recordClientConnected = vi.fn();
  server.telemetry.shutdown = vi.fn(async () => undefined);
  const module: EditmameiModule = {
    manifest: { id: 'probe', name: 'Probe', abi: KERNEL_ABI },
    register(host) {
      host.registerTools([probe]);
      if (!withInterceptor) return;
      host.interceptTools?.({
        id: 'probe',
        applies: (n) => n === 'ps_probe_intercept',
        outputFields: { note: { type: 'string' } },
        async around(call, next) {
          if (call.args.refuse) call.refuse('refused for test');
          const r = await next();
          return {
            ...r,
            content: [...r.content, { type: 'text' as const, text: 'note: added' }],
            structuredContent: { ...r.structuredContent, note: 'added' },
          };
        },
      });
    },
  };
  server.kernel.loadBuiltins([module]);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  server.serve(serverTransport);
  const client = new Client({ name: 'intercept-test', version: '1.0.0' });
  await client.connect(clientTransport);
  return client;
}

describe('interceptors through a real tools/call', () => {
  it('advertises the added field and returns the augmented result', async () => {
    const client = await connected(true);
    const listed = (await client.listTools()).tools.find((t) => t.name === 'ps_probe_intercept');
    expect(listed?.outputSchema?.properties).toHaveProperty('note');
    expect(listed?.outputSchema?.required).toEqual(['ok']);
    const result = await client.callTool({ name: 'ps_probe_intercept', arguments: {} });
    expect(result.structuredContent).toEqual({ ok: true, note: 'added' });
    expect(result.content).toHaveLength(2);
    await client.close();
  });

  it('a refusal reaches the client as an error result, without running the tool', async () => {
    const client = await connected(true);
    const result = await client.callTool({
      name: 'ps_probe_intercept',
      arguments: { refuse: true },
    });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: 'refused for test' }]);
    expect(result.structuredContent).toEqual({ code: 'refused', message: 'refused for test' });
    await client.close();
  });

  it('control: without an interceptor the schema and result are untouched', async () => {
    const client = await connected(false);
    const listed = (await client.listTools()).tools.find((t) => t.name === 'ps_probe_intercept');
    expect(listed?.outputSchema?.properties).not.toHaveProperty('note');
    const result = await client.callTool({ name: 'ps_probe_intercept', arguments: {} });
    expect(result.structuredContent).toEqual({ ok: true });
    await client.close();
  });
});

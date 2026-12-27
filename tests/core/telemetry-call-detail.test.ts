import { describe, expect, it, vi } from 'vitest';
import { EditmameiServer } from '@editmamei/core/server.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';

type Recorded = {
  tool: string;
  via?: string;
  fields?: string;
  editor?: string;
  error_class: string | null;
};

type Harness = {
  sessionLog: { append: (...a: unknown[]) => Promise<void> };
  telemetry: {
    recordCall: (c: Recorded) => void;
    recordDiagnostic: () => void;
    recordFeatures: () => void;
  };
  toolRegistry: {
    register(
      name: string,
      def: {
        tool: { name: string; description: string; inputSchema: Record<string, unknown> };
        handler: (a: Record<string, unknown>) => Promise<ToolResult>;
      }
    ): void;
  };
  kernel: { invokeTool(name: string, args: Record<string, unknown>): Promise<ToolResult> };
  handleToolCall(name: string, args: Record<string, unknown>): Promise<ToolResult>;
};

function harness(): { s: Harness; calls: Recorded[]; logged: unknown[][] } {
  const calls: Recorded[] = [];
  const logged: unknown[][] = [];
  const s = new EditmameiServer() as unknown as Harness;
  s.sessionLog = {
    append: async (...a) => {
      logged.push(a);
    },
  };
  s.telemetry = {
    recordCall: (c) => calls.push(c),
    recordDiagnostic: () => undefined,
    recordFeatures: () => undefined,
  };
  return { s, calls, logged };
}

const schema = (properties: Record<string, unknown> = {}) => ({ type: 'object', properties });

describe('usage events: via and refused fields', () => {
  it('tags a nested call with its outer tool and leaves the outer call untagged', async () => {
    const { s, calls } = harness();
    s.toolRegistry.register('ps_test_inner', {
      tool: { name: 'ps_test_inner', description: 'x', inputSchema: schema() },
      handler: async () => ({ content: [] }),
    });
    s.toolRegistry.register('ps_test_outer', {
      tool: { name: 'ps_test_outer', description: 'x', inputSchema: schema() },
      handler: async () => s.kernel.invokeTool('ps_test_inner', {}),
    });
    await s.handleToolCall('ps_test_outer', {});
    const inner = calls.find((c) => c.tool === 'ps_test_inner');
    const outer = calls.find((c) => c.tool === 'ps_test_outer');
    // Not a verb, so the inner call says `other` rather than naming the outer tool.
    expect(inner?.via).toBe('other');
    expect(outer && 'via' in outer).toBe(false);
  });

  it("names the verb on a verb's inner calls", async () => {
    const { s, calls } = harness();
    s.toolRegistry.register('ps_test_inner', {
      tool: { name: 'ps_test_inner', description: 'x', inputSchema: schema() },
      handler: async () => ({ content: [] }),
    });
    // Stands in for the crop verb under its own name; only the name matters here.
    s.toolRegistry.register('crop', {
      tool: { name: 'crop', description: 'x', inputSchema: schema() },
      handler: async () => s.kernel.invokeTool('ps_test_inner', {}),
    });
    await s.handleToolCall('crop', {});
    expect(calls.find((c) => c.tool === 'ps_test_inner')?.via).toBe('crop');
    expect(calls.find((c) => c.tool === 'crop')?.via).toBeUndefined();
  });

  it('records the editor a verb says it ran in', async () => {
    const { s, calls } = harness();
    // Stands in for the fill verb under its own name, with the result PhotoCraft gives.
    s.toolRegistry.register('fill', {
      tool: { name: 'fill', description: 'x', inputSchema: schema() },
      handler: async () => ({
        content: [],
        structuredContent: { ok: true, verb: 'fill', editor: 'photocraft' },
      }),
    });
    await s.handleToolCall('fill', {});
    expect(calls.find((c) => c.tool === 'fill')?.editor).toBe('photocraft');
  });

  it("sends a verb's refused field names only when some schema declares them", async () => {
    vi.stubEnv('EDITMAMEI_SURFACE', 'verbs');
    try {
      const { s, calls } = harness();
      s.toolRegistry.register('ps_test_declares', {
        tool: {
          name: 'ps_test_declares',
          description: 'x',
          inputSchema: schema({ zz_declared: {} }),
        },
        handler: async () => ({ content: [] }),
      });
      const r = await s.handleToolCall('layer', {
        op: 'create',
        // A field that says where an edit goes keeps the others from being left out.
        region: { x: 0, y: 0, width: 9, height: 9 },
        zz_declared: 1,
        my_secret_field_name: 2,
      });
      expect(r.isError).toBe(true);
      const call = calls.find((c) => c.tool === 'layer');
      expect(call?.error_class).toBe('unsupported_field');
      expect(call?.fields).toBe('region,zz_declared,other');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("gives the local log the class telemetry counts a verb's refusal under", async () => {
    vi.stubEnv('EDITMAMEI_SURFACE', 'verbs');
    try {
      const { s, calls, logged } = harness();
      await s.handleToolCall('layer', {
        op: 'create',
        region: { x: 0, y: 0, width: 9, height: 9 },
        my_secret_field_name: 2,
      });
      const sent = calls.find((c) => c.tool === 'layer')?.error_class;
      const local = logged.find((a) => (a[0] as { tool: string }).tool === 'layer');
      expect(sent).toBe('unsupported_field');
      expect(local?.[3]).toBe(sent);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

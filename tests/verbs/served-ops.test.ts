/**
 * An op this edition can't run, and that isn't Pro's to unlock (a dev-tier op), is served nowhere:
 * not in the op enum, the description, the guide, nor as a field only it takes.
 */
import { describe, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';

// A shipped edition once the verbs ship: every tool allowed but the dev-tier one under test.
vi.mock('@editmamei/core/tool-tiers.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@editmamei/core/tool-tiers.ts')>()),
  isToolAllowedInEdition: (name: string) => name !== 'ps_generative_remove',
}));

function surface() {
  const registered = new Map<string, ToolDefinition>();
  const h = {
    abi: 2,
    registerTools: (defs: ToolDefinition[]) => {
      for (const d of defs) registered.set(d.tool.name, d);
    },
    invokeTool: async () => ({ content: [] }),
    executeScript: async () => undefined,
    hasTool: (n: string) => registered.has(n),
  } as unknown as HostApi;
  createVerbsModule({ spec: () => undefined }).register(h);
  return registered;
}

describe('a dev-tier op in a shipped edition', () => {
  it('leaves retouch generative_remove out of the schema and description', () => {
    const tool = surface().get('retouch')!.tool;
    const props = tool.inputSchema.properties as Record<
      string,
      { enum?: string[]; description?: string }
    >;
    expect(props.op.enum).toContain('fill');
    expect(props.op.enum).not.toContain('generative_remove');
    expect(tool.description).not.toContain('generative_remove');
    expect(props.confirm_adobe_credits).toBeUndefined();
    // A field it shared with fill stays, without its name.
    expect(props.object.description).toMatch(/^fill: /);
    expect(props.object.description).not.toContain('generative_remove');
  });

  it('leaves it out of the guide too', async () => {
    const guide = surface().get('tool_guide')!;
    const r = await guide.handler({ tool: 'retouch' });
    const text = (r.content[0] as { text: string }).text;
    expect(text).toContain('op=fill');
    expect(text).not.toContain('generative_remove');
    expect(text).not.toContain('Firefly');
  });
});

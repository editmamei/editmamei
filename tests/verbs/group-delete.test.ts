/** layer delete on a group: the group and its contents go, in Photoshop as in GIMP. */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopCore } from '@editmamei/verbs/families/core/photoshop.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

function harness(deleteReply: ToolResult) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor: 'photoshop', id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return tool === 'ps_delete_layer' ? deleteReply : { content: [], structuredContent: {} };
    },
    executeScript: async () => ({}),
  };
  return { calls, ctx };
}

const del = photoshopCore.layer!.delete!;
const groupRefusal: ToolResult = {
  isError: true,
  content: [{ type: 'text', text: 'Cannot delete "G": that name is a group, not an art layer.' }],
};

describe('layer delete on a group in Photoshop', () => {
  it('falls through to deleting the group and its contents', async () => {
    const { calls, ctx } = harness(groupRefusal);
    await del.run({ op: 'delete', layer: 'G' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['ps_delete_layer', 'ps_group']);
    expect(calls[1].args).toEqual({ op: 'delete', name: 'G', confirm: true });
  });

  it('leaves an ordinary layer delete alone', async () => {
    const { calls, ctx } = harness({ content: [{ type: 'text', text: 'Deleted' }] });
    await del.run({ op: 'delete', layer: 'A' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['ps_delete_layer']);
  });

  it('passes any other error through', async () => {
    const other: ToolResult = { isError: true, content: [{ type: 'text', text: 'No layer A' }] };
    const { calls, ctx } = harness(other);
    const r = await del.run({ op: 'delete', layer: 'A' }, ctx);
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(1);
  });
});

describe('old ps_group delete', () => {
  it('converts exactly to layer delete', () => {
    expect(convertCall('ps_group', { op: 'delete', name: 'G', confirm: true })).toMatchObject({
      exact: true,
      verb: 'layer',
      args: { op: 'delete', layer: 'G' },
    });
  });
  it('without confirm stays an old call', () => {
    expect(convertCall('ps_group', { op: 'delete', name: 'G' }).exact).toBe(false);
  });
});

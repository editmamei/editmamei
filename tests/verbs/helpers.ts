/** Test doubles for the verb layer: a recording tool broker and a minimal adapter. */
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import type { BindContext, DocRef, EditorAdapter, EditorId } from '@editmamei/verbs/types.ts';

export interface Call {
  tool: string;
  args: Record<string, unknown>;
}

/** A broker that records every call and answers from `replies` (default: a plain success). */
export function recorder(
  replies: Record<string, (args: Record<string, unknown>) => ToolResult> = {}
): { calls: Call[]; scripts: string[]; ctx: (doc?: DocRef) => BindContext } {
  const calls: Call[] = [];
  const scripts: string[] = [];
  const invoke = async (tool: string, args: Record<string, unknown>): Promise<ToolResult> => {
    calls.push({ tool, args });
    return replies[tool]?.(args) ?? { content: [{ type: 'text', text: `${tool} ok` }] };
  };
  return {
    calls,
    scripts,
    ctx: (doc) => ({
      doc,
      invoke,
      has: () => true,
      executeScript: async (body: string) => {
        scripts.push(body);
        return { layer: 'Curves 1' };
      },
    }),
  };
}

export function fail(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** An adapter whose bindings all succeed, with the given verbs and ops. */
export function fakeAdapter(
  editor: EditorId,
  ops: Record<string, string[]>,
  docs: { id: string; name: string; active: boolean }[] = [],
  tool = (verb: string) => `${editor}_${verb}`
): EditorAdapter & { focused: DocRef[] } {
  const focused: DocRef[] = [];
  const bindings: EditorAdapter['bindings'] = {};
  for (const [verb, names] of Object.entries(ops)) {
    bindings[verb] = Object.fromEntries(
      names.map((op) => [
        op,
        {
          tool: tool(verb),
          run: async (args: Record<string, unknown>, ctx: BindContext) => ({
            content: [{ type: 'text' as const, text: `${editor} ${verb} ${op}` }],
            structuredContent: { ran: { editor, verb, op, args, doc: ctx.doc } },
          }),
        },
      ])
    );
  }
  return {
    editor,
    presenceTool: `${editor}_ping`,
    bindings,
    focused,
    listDocuments: async () => docs,
    focus: async (doc) => {
      focused.push(doc);
    },
  };
}

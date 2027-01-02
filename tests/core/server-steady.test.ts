import { describe, expect, it } from 'vitest';
import { EditmameiServer } from '@editmamei/core/server.ts';
import { SWITCHED_BACK } from '@editmamei/core/steady-document.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { runScript } from '@editmamei/utils/run-script.ts';
import { makeConnection, type FakePhotoshopConnection } from '../fixtures/fake-connection.ts';
import { photoshop } from '../fixtures/scripted-photoshop.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

useSessionLogSandbox();

interface Inside {
  session: { connection: FakePhotoshopConnection };
  kernel: { callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> };
  handleToolCall(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

/** A call of two scripts, with what someone else does in Photoshop between them. */
async function calling(between: (ps: ReturnType<typeof photoshop>) => void) {
  const ps = photoshop([1, 2]);
  const connection = makeConnection({ resultFor: ps.run });
  const server = new EditmameiServer() as unknown as Inside;
  server.session.connection = connection;
  server.kernel.callTool = async () => {
    await runScript(connection.asConnection(), 'return 1;');
    between(ps);
    await runScript(connection.asConnection(), 'app.activeDocument.edits++; return 1;');
    return { content: [{ type: 'text', text: 'Done' }], structuredContent: { applied: true } };
  };
  const result = await server.handleToolCall('preview', {});
  return { result, edits: ps.app.documents.map((d) => d.edits) };
}

describe('a call on this computer while someone else uses Photoshop', () => {
  it('stays on its document, and says in the text and the data that it had to go back', async () => {
    const { result, edits } = await calling((ps) => ps.makeActive(2));
    expect(edits).toEqual([1, 0]);
    expect(result.content).toEqual([
      { type: 'text', text: 'Done' },
      { type: 'text', text: SWITCHED_BACK },
    ]);
    expect(result.structuredContent).toEqual({ applied: true, switched_back: SWITCHED_BACK });
  });

  it('says nothing of it when nobody did', async () => {
    const { result, edits } = await calling(() => undefined);
    expect(edits).toEqual([1, 0]);
    expect(result).toEqual({
      content: [{ type: 'text', text: 'Done' }],
      structuredContent: { applied: true },
    });
  });
});

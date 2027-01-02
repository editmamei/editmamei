import { describe, expect, it } from 'vitest';
import { EditmameiServer } from '@editmamei/core/server.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { FULL_NOTE } from '@editmamei/platform/restart-notice.ts';
import { makeConnection, type FakePhotoshopConnection } from '../fixtures/fake-connection.ts';

/** A result says that Photoshop has to be started again soon, once, and only when the call was one of Photoshop's. */
interface Inside {
  session: { connection: FakePhotoshopConnection };
  kernel: { callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> };
  handleToolCall(name: string, args: Record<string, unknown>): Promise<ToolResult>;
}

const DONE: ToolResult = {
  content: [{ type: 'text', text: 'Done' }],
  structuredContent: { applied: true },
};

function serving(full: number | undefined, answer: ToolResult = DONE, inPhotoshop = true) {
  const server = new EditmameiServer() as unknown as Inside;
  const connection = makeConnection({ full });
  server.session.connection = connection;
  server.kernel.callTool = async () => {
    if (inPhotoshop) await connection.executeScript('1');
    return answer;
  };
  return { server, connection };
}

describe('the notice that Photoshop is nearly full', () => {
  it('is in the text and the data of the first result, and not in the next', async () => {
    const { server, connection } = serving(0.86);
    const first = await server.handleToolCall('preview', {});
    expect(first.content).toHaveLength(2);
    expect(first.content[0]).toEqual({ type: 'text', text: 'Done' });
    expect(first.content[1]).toMatchObject({ text: expect.stringContaining('86% used') });
    expect(first.structuredContent).toEqual({
      applied: true,
      restart_photoshop: expect.stringContaining('86% used'),
    });
    expect(await server.handleToolCall('preview', {})).toEqual(DONE);
    connection.full = 0.91;
    expect((await server.handleToolCall('preview', {})).content).toHaveLength(2);
  });

  it('is in every answer to how Photoshop is', async () => {
    const { server } = serving(0.86);
    for (let i = 0; i < 2; i++)
      expect((await server.handleToolCall('status', {})).content).toHaveLength(2);
  });

  it('is not said twice in a text that has it already, and still goes into the data', async () => {
    const answer = {
      ...DONE,
      content: [{ type: 'text' as const, text: `Editors: x\n${FULL_NOTE}` }],
    };
    const { server } = serving(0.98, answer);
    expect(await server.handleToolCall('status', {})).toEqual({
      content: answer.content,
      structuredContent: { applied: true, restart_photoshop: FULL_NOTE },
    });
  });

  it('gives a result without data no data', async () => {
    const { server } = serving(0.86, { content: [{ type: 'text', text: 'Done' }] });
    const result = await server.handleToolCall('preview', {});
    expect(result.content).toHaveLength(2);
    expect(result).not.toHaveProperty('structuredContent');
  });

  it.each([
    ['there is room', 0.84, DONE, true],
    ['it is not known', undefined, DONE, true],
    ['the call was not in Photoshop', 0.9, DONE, false],
    ['the call failed', 0.9, { ...DONE, isError: true }, true],
  ])('is not there when %s', async (_name, full, answer, inPhotoshop) => {
    const { server } = serving(full, answer, inPhotoshop);
    expect(await server.handleToolCall('preview', {})).toEqual(answer);
  });

  it('comes with the next good result after one that failed', async () => {
    const { server, connection } = serving(0.9, { ...DONE, isError: true });
    await server.handleToolCall('preview', {});
    server.kernel.callTool = async () => {
      await connection.executeScript('1');
      return DONE;
    };
    expect((await server.handleToolCall('preview', {})).content).toHaveLength(2);
  });
});

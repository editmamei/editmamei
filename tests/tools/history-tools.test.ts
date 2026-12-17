import { describe, it, expect, beforeEach } from 'vitest';
import { createHistoryTools } from '@editmamei/tools/history-tools.ts';
import { makeConnection, FakePhotoshopConnection } from '../fixtures/fake-connection.ts';
import { assertToolShape, callTool, textOf } from '../fixtures/tool-helpers.ts';
import { makeSnippetClient, FakeSnippetClient } from '../fixtures/fake-snippet-client.ts';

describe('createHistoryTools', () => {
  let conn: FakePhotoshopConnection;
  let snippetClient: FakeSnippetClient;
  beforeEach(() => {
    conn = makeConnection();
    snippetClient = makeSnippetClient();
  });

  it('returns 2 well-formed tools', () => {
    const tools = createHistoryTools(conn.asConnection(), snippetClient);
    assertToolShape(tools);
    // get_history merged into ps_inspect(what='history') — Phase 1b.
    expect(tools.map((t) => t.tool.name)).toEqual(['ps_undo', 'ps_redo']);
  });

  it('undo dispatches a script and defaults steps to 1', async () => {
    const tools = createHistoryTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_undo', {});
    expect(conn.executions).toHaveLength(1);
    expect(textOf(result)).toContain('Undo successful (1 step)');
  });

  it('undo handles multi-step counts and pluralizes', async () => {
    const tools = createHistoryTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_undo', { steps: 3 });
    expect(textOf(result)).toContain('Undo successful (3 steps)');
  });

  it('undo to_state_id selects that history state by its ID', async () => {
    conn = makeConnection({
      result: { evicted: false, stateId: 100, currentHistoryState: 'Name Change' },
    });
    const tools = createHistoryTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_undo', { to_state_id: 100 });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ undone: true, stateId: 100 });
    const script = conn.lastScript();
    expect(script).toContain("ref.putIdentifier(charIDToTypeID('HstS'), 100);");
    expect(script).toContain("executeAction(charIDToTypeID('slct'), desc, DialogModes.NO)");
  });

  it('undo to_state_id fails, marked evicted, when Photoshop has dropped the state', async () => {
    conn = makeConnection({
      result: { evicted: true, stateId: 160, currentHistoryState: 'Name Change' },
    });
    const tools = createHistoryTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_undo', { to_state_id: 100 });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ undone: false, evicted: true });
    expect(textOf(result)).toMatch(/no longer in the document history/);
  });

  it('undo refuses to_state_id with steps, or one that is not a whole number above 0', async () => {
    const tools = createHistoryTools(conn.asConnection(), snippetClient);
    for (const args of [{ to_state_id: 5, steps: 2 }, { to_state_id: 0 }, { to_state_id: 1.5 }]) {
      const result = await callTool(tools, 'ps_undo', args);
      expect(result.isError).toBe(true);
    }
    expect(conn.executions).toHaveLength(0);
  });

  it('redo dispatches a script and pluralizes correctly', async () => {
    const tools = createHistoryTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_redo', { steps: 2 });
    expect(conn.executions).toHaveLength(1);
    expect(textOf(result)).toContain('Redo successful (2 steps)');
  });
});

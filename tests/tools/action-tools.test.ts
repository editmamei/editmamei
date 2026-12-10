import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach } from 'vitest';
import { createActionTools } from '@editmamei/tools/action-tools.ts';
import { PLAY_ACTION_TIMEOUT_MS } from '@editmamei/utils/operation-timeouts.ts';
import { GoSnippetClient, coreBinaryName } from '@editmamei/api/snippet-client.ts';
import { makeConnection, FakePhotoshopConnection } from '../fixtures/fake-connection.ts';
import { makeSnippetClient, FakeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import { assertToolShape, callTool, textOf } from '../fixtures/tool-helpers.ts';

describe('createActionTools', () => {
  let conn: FakePhotoshopConnection;
  let sc: FakeSnippetClient;
  beforeEach(() => {
    conn = makeConnection();
    sc = makeSnippetClient();
  });

  it('returns 2 well-formed tools (list, play)', () => {
    const tools = createActionTools(conn.asConnection(), sc);
    assertToolShape(tools);
    expect(tools.map((t) => t.tool.name)).toEqual(['ps_list_actions', 'ps_play_action']);
  });

  it('gives an action the longer explicit timeout', async () => {
    const tools = createActionTools(conn.asConnection(), sc, { executeScriptAllowed: () => true });
    await callTool(tools, 'ps_play_action', { action_name: 'A', action_set_name: 'S' });
    expect(conn.lastTimeout()).toBe(PLAY_ACTION_TIMEOUT_MS);
    expect(PLAY_ACTION_TIMEOUT_MS).toBe(120_000);
  });

  // ===========================================================================
  // list_actions
  // ===========================================================================
  it('list_actions dispatches the listActions snippet and parses the result', async () => {
    const conn2 = makeConnection({
      result: {
        count: 2,
        sets: [
          { name: 'Default Actions', actions: ['Vignette', 'Sepia Toning'] },
          { name: 'My Actions', actions: ['Quick Sharpen'] },
        ],
      },
    });
    const tools = createActionTools(conn2.asConnection(), sc);
    const result = await callTool(tools, 'ps_list_actions', {});
    expect(result.isError).toBeUndefined();
    // The AM enumeration body (ASet/Actn) is golden-verified in go-core; here
    // we confirm the handler dispatched the right snippet + parsed the result.
    expect(sc.lastBuild().name).toBe('listActions');
    expect(textOf(result)).toMatch(/2 action set\(s\), 3 action\(s\) total/);
    const structured = result.structuredContent as { count: number; sets: unknown[] };
    expect(structured.count).toBe(2);
    expect(structured.sets).toHaveLength(2);
  });

  // The text content must name every set and action verbatim: many clients
  // show the model only the text, and play needs the exact strings.
  it('list_actions text content enumerates set names + action names (not just counts)', async () => {
    const conn2 = makeConnection({
      result: {
        count: 2,
        sets: [
          { name: 'Default Actions', actions: ['Vignette', 'Sepia Toning'] },
          { name: 'My Actions', actions: ['Quick Sharpen'] },
        ],
      },
    });
    const tools = createActionTools(conn2.asConnection(), sc);
    const result = await callTool(tools, 'ps_list_actions', {});
    const text = textOf(result);
    // Every set name appears verbatim, quoted.
    expect(text).toContain('"Default Actions"');
    expect(text).toContain('"My Actions"');
    // Every action name appears verbatim, quoted (so the LLM can copy
    // the exact string into play_action).
    expect(text).toContain('"Vignette"');
    expect(text).toContain('"Sepia Toning"');
    expect(text).toContain('"Quick Sharpen"');
    // Per-set action count surfaced inline.
    expect(text).toMatch(/"Default Actions" \(2\)/);
    expect(text).toMatch(/"My Actions" \(1\)/);
  });

  it('list_actions handles empty action sets (set exists but has no actions)', async () => {
    const conn2 = makeConnection({
      result: {
        count: 1,
        sets: [{ name: 'Empty Set', actions: [] }],
      },
    });
    const tools = createActionTools(conn2.asConnection(), sc);
    const result = await callTool(tools, 'ps_list_actions', {});
    expect(textOf(result)).toMatch(/"Empty Set" \(empty\)/);
  });

  it('list_actions reports zero sets cleanly when palette is empty', async () => {
    const conn2 = makeConnection({ result: { count: 0, sets: [] } });
    const tools = createActionTools(conn2.asConnection(), sc);
    const result = await callTool(tools, 'ps_list_actions', {});
    expect(textOf(result)).toMatch(/No action sets loaded/);
  });

  it('list_actions description nudges the LLM toward recorded user workflows', () => {
    const tools = createActionTools(conn.asConnection(), sc);
    const listActions = tools.find((t) => t.tool.name === 'ps_list_actions')!;
    const desc = listActions.tool.description ?? '';
    expect(desc).toMatch(/recorded workflow/i);
    // The discovery-signal in ps_ping should be the prompt that brings
    // the LLM here in the first place.
    expect(desc).toMatch(/custom_action_sets/);
  });

  // ===========================================================================
  // play_action
  // ===========================================================================
  it('play_action forwards action and set name', async () => {
    const tools = createActionTools(conn.asConnection(), sc, {
      executeScriptAllowed: () => true,
    });
    const result = await callTool(tools, 'ps_play_action', {
      action_name: 'Sharpen',
      action_set_name: 'Default Actions',
    });
    expect(sc.lastBuild().name).toBe('playAction');
    expect(sc.lastBuild().params.actionName).toBe('Sharpen');
    expect(sc.lastBuild().params.actionSetName).toBe('Default Actions');
    expect(textOf(result)).toMatch(/Action played.*Sharpen.*Default Actions/);
  });

  // An Action can contain a Scripts step, so the user's code-execution switch covers it too.
  it('play_action refuses without building or running anything when the user turned code execution off', async () => {
    const tools = createActionTools(conn.asConnection(), sc, {
      executeScriptAllowed: () => false,
    });
    const result = await callTool(tools, 'ps_play_action', {
      action_name: 'Sharpen',
      action_set_name: 'Default Actions',
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('ps_play_action is turned off');
    expect(textOf(result)).toContain('editmamei config set automation.allow_execute_script true');
    expect(() => sc.lastBuild()).toThrow(/no build\(\) calls recorded/);
    expect(() => conn.lastScript()).toThrow(/no script has been executed/);
  });

  it('play_action reads the setting on every call, so a change applies without a restart', async () => {
    let allowed = false;
    const tools = createActionTools(conn.asConnection(), sc, {
      executeScriptAllowed: () => allowed,
    });
    const args = { action_name: 'Sharpen', action_set_name: 'Default Actions' };
    expect((await callTool(tools, 'ps_play_action', args)).isError).toBe(true);
    allowed = true;
    await callTool(tools, 'ps_play_action', args);
    expect(sc.lastBuild().name).toBe('playAction');
  });

  it('list_actions stays available when code execution is off (it only reads the palette)', async () => {
    const tools = createActionTools(conn.asConnection(), sc, {
      executeScriptAllowed: () => false,
    });
    await callTool(tools, 'ps_list_actions', {});
    expect(sc.lastBuild().name).toBe('listActions');
  });

  // play_action validates the names itself, so it doesn't tell the model to
  // call ps_list_actions first.
  it('play_action description no longer instructs calling ps_list_actions first as a workaround', () => {
    const tools = createActionTools(conn.asConnection(), sc);
    const playActionTool = tools.find((t) => t.tool.name === 'ps_play_action')!;
    const desc = playActionTool.tool.description ?? '';
    expect(desc).not.toMatch(/Call ps_list_actions first/i);
    expect(desc).toMatch(/[Vv]alidates/);
    expect(desc).toMatch(/ps_list_actions/);
  });

  // ===========================================================================
  // play_action — real go-core content coverage (built core binary required).
  //
  // The tests above use FakeSnippetClient, whose "script" is a JSON echo of the
  // params, so it cannot show the pre-flight logic. This wires the REAL
  // GoSnippetClient into the same tool factory, still against a
  // FakePhotoshopConnection so nothing launches Photoshop. `npm run build`
  // produces the binary at dist/bin/; skips cleanly when it isn't built.
  // ===========================================================================
  const here = dirname(fileURLToPath(import.meta.url));
  const coreBinary = join(here, '..', '..', 'dist', 'bin', coreBinaryName());
  const coreIntegration = existsSync(coreBinary) ? describe : describe.skip;

  coreIntegration('play_action — real go-core pre-flight content', () => {
    it('dispatches a script containing the pre-flight name-resolution before app.doAction', async () => {
      const realClient = new GoSnippetClient({ binaryPath: coreBinary });
      const conn2 = makeConnection();
      const tools = createActionTools(conn2.asConnection(), realClient, {
        executeScriptAllowed: () => true,
      });
      await callTool(tools, 'ps_play_action', {
        action_name: 'Sharpen',
        action_set_name: 'Default Actions',
      });
      const script = conn2.lastScript();
      // The shared name-resolution helper actually landed (not an empty slot).
      expect(script).toContain('function getDescName(');
      // Both miss cases are distinguishable and list what's available.
      expect(script).toContain('Unknown action set:');
      expect(script).toContain('Unknown action:');
      // The requested names were substituted, not left as empty slots.
      expect(script).toContain('var __targetAction = "Sharpen";');
      expect(script).toContain('var __targetSet = "Default Actions";');
      expect(script).toContain('app.doAction("Sharpen", "Default Actions");');
    });
  });
});

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeEach } from 'vitest';
import { createActionTools } from '@editmamei/tools/action-tools.ts';
import {
  ACTION_OUTCOME_TIMEOUT_MS,
  PHOTOSHOP_SETTLE_TIMEOUT_MS,
  PLAY_ACTION_TIMEOUT_MS,
} from '@editmamei/utils/operation-timeouts.ts';
import { FULL_NOTE } from '@editmamei/platform/restart-notice.ts';
import { classifyError } from '@editmamei/utils/session-log.ts';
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

  // ===========================================================================
  // play_action — after a timeout
  // ===========================================================================
  describe('play_action after a timeout', () => {
    const TIMEOUT = `Script execution timeout after ${PLAY_ACTION_TIMEOUT_MS}ms (editmamei-core com).`;
    const args = { action_name: 'Sharpen', action_set_name: 'My Set' };
    const snippetOf = (script: string): string | undefined =>
      /"__snippet":"(\w+)"/.exec(script)?.[1];

    /** Plays an action that times out, with what the record then says. */
    async function play(
      record: () => unknown,
      { free = true, error = TIMEOUT }: { free?: boolean; error?: string } = {}
    ) {
      const c = makeConnection({
        free,
        resultFor: (script) => {
          if (snippetOf(script) === 'actionOutcome') return record();
          throw new Error(error);
        },
      });
      const tools = createActionTools(c.asConnection(), sc, { executeScriptAllowed: () => true });
      const result = await callTool(tools, 'ps_play_action', args);
      const played = c.allScripts().map(snippetOf);
      return { c, result, text: textOf(result), played };
    }

    it('says it was played when Photoshop finished it after the limit', async () => {
      const { c, result, text, played } = await play(() => ({ known: true, finished: true }));
      expect(result.isError).toBeUndefined();
      expect(text).toBe(
        'Action played: "Sharpen" from set "My Set". It took longer than 120 seconds, and Photoshop has finished it.'
      );
      expect(result.structuredContent).toEqual({
        success: true,
        ...args,
        message: 'It took longer than 120 seconds, and Photoshop has finished it.',
      });
      expect(c.waits).toEqual([PHOTOSHOP_SETTLE_TIMEOUT_MS]);
      expect(c.lastTimeout()).toBe(ACTION_OUTCOME_TIMEOUT_MS);
      expect(played).toEqual(['playAction', 'actionOutcome']);
    });

    it('asks for the record of its own call, with a new id each time', async () => {
      await play(() => ({ known: true, finished: true }));
      await play(() => ({ known: true, finished: true }));
      const ids = sc.allBuilds().map((b) => b.params.callId);
      expect(ids).toHaveLength(4);
      expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(ids[1]).toBe(ids[0]);
      expect(ids[3]).toBe(ids[2]);
      expect(ids[2]).not.toBe(ids[0]);
    });

    it('says why it stopped', async () => {
      const { result, text } = await play(() => ({
        known: true,
        finished: false,
        reason: 'The command "Fade" is not currently available.',
      }));
      expect(result.isError).toBe(true);
      expect(text).toBe(
        'Error playing action: "Sharpen" from set "My Set" stopped before its end: The command "Fade" is not ' +
          'currently available. The steps before that may have run, so check the document before playing it again.'
      );
    });

    it.each(['', '  ', undefined])('says so when Photoshop gave no reason (%j)', async (reason) => {
      const { text } = await play(() => ({ known: true, finished: false, reason }));
      expect(text).toContain('stopped before its end: Photoshop gave no reason. The steps');
    });

    it('says not to play it again while Photoshop does not answer, and asks it nothing', async () => {
      const { result, text, played } = await play(() => ({ known: true, finished: true }), {
        free: false,
      });
      expect(result.isError).toBe(true);
      expect(text).toContain('timed out after 120 seconds');
      expect(text).toContain('did not answer in the 30 seconds after that');
      expect(text).toContain('Do not play it again');
      // One message: neither the runner's own text nor the hint about a pending edit.
      expect(text).not.toContain('Script execution timeout');
      expect(text).not.toContain('Commit or cancel it');
      expect(classifyError(text)).toBe('timeout');
      expect(played).toEqual(['playAction']);
    });

    it.each([
      ['there is no record of this call', () => ({ known: false })],
      [
        'the record cannot be read',
        () => {
          throw new Error('General Photoshop error occurred.');
        },
      ],
    ])('never says it finished when %s', async (_label, record) => {
      const { result, text } = await play(record);
      expect(result.isError).toBe(true);
      expect(text).toContain('how it ended is not known');
      expect(text).toContain('Check the document before playing it again');
      expect(classifyError(text)).toBe('timeout');
    });

    it('keeps the note about a Photoshop that has to be started again', async () => {
      const { text } = await play(() => ({ known: false }), { error: `${TIMEOUT} ${FULL_NOTE}` });
      expect(text).toContain(FULL_NOTE);
    });

    it.each([
      'Unknown action: "Sharpen" in set "My Set". Available actions in that set: Blur.',
      'Photoshop did not answer within 30000ms: an earlier script timed out and may still be working, or a dialog may be open. This call did not run. Try again once Photoshop is free.',
    ])('passes on any other failure without waiting: %s', async (error) => {
      const { c, text, played } = await play(() => ({ known: true, finished: true }), { error });
      expect(text).toContain(error);
      expect(c.waits).toEqual([]);
      expect(played).toEqual(['playAction']);
    });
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

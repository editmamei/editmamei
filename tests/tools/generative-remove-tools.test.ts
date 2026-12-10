/**
 * ps_generative_remove — Photoshop's generative Remove on the selection, behind an Adobe Firefly
 * credits approval, as ps_relight is. These pin the gate: nothing runs Remove without a yes. The
 * live check is a real removal in Photoshop, which spends credits.
 */
import { describe, expect, it } from 'vitest';
import { createGenerativeRemoveTools } from '@editmamei/tools/generative-remove-tools.ts';
import { runWithCallApproval, type CallApprovalChannel } from '@editmamei/core/call-approval.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import { assertToolShape, callTool } from '../fixtures/tool-helpers.ts';

const NAME = 'ps_generative_remove';

function setup(hasSelection = true) {
  const conn = makeConnection({
    resultFor: (script) =>
      script.includes('removeButton')
        ? { removed: true, layer: 'Layer 1', new_layer: true, history_changed: true }
        : { has_selection: hasSelection, layer: 'Background' },
  });
  const tools = createGenerativeRemoveTools(conn.asConnection());
  const removes = () => conn.executions.filter((e) => e.script.includes('removeButton'));
  return { conn, tools, removes };
}

const answering = (action: 'accept' | 'decline', approve = true): CallApprovalChannel => ({
  supportsForm: true,
  elicit: async () => ({ action, content: action === 'accept' ? { approve } : undefined }),
});

async function call(
  tools: ReturnType<typeof createGenerativeRemoveTools>,
  args: Record<string, unknown>,
  channel?: CallApprovalChannel,
  boundTo = NAME
) {
  if (!channel) return callTool(tools, NAME, args);
  const { result } = await runWithCallApproval(channel, boundTo, () => callTool(tools, NAME, args));
  return result;
}

describe('createGenerativeRemoveTools', () => {
  it('is one open-world tool that spends Adobe credits', () => {
    const { tools } = setup();
    assertToolShape(tools);
    expect(tools[0].tool.name).toBe(NAME);
    expect(tools[0].spendsAdobeCredits).toBe(true);
    expect(tools[0].tool.annotations?.openWorldHint).toBe(true);
  });

  it('removes on a yes', async () => {
    const { tools, removes } = setup();
    const r = await call(tools, {}, answering('accept'));
    expect(removes()).toHaveLength(1);
    expect(r.structuredContent).toMatchObject({ removed: true, layer: 'Layer 1' });
  });

  it('runs nothing on a no, an unticked box, or a call from inside another tool', async () => {
    for (const [channel, boundTo, reason] of [
      [answering('decline'), NAME, 'declined'],
      [answering('accept', false), NAME, 'declined'],
      [answering('accept'), 'run_steps', 'nested'],
    ] as const) {
      const { tools, removes } = setup();
      const r = await call(tools, {}, channel, boundTo);
      expect(removes()).toEqual([]);
      expect(r.structuredContent).toMatchObject({ removed: false, reason });
    }
  });

  it('asks in the chat where the app has no prompt, and runs only with confirm_adobe_credits', async () => {
    const noForm: CallApprovalChannel = { supportsForm: false };
    const a = setup();
    const r = await call(a.tools, {}, noForm);
    expect(a.removes()).toEqual([]);
    expect(r.structuredContent).toMatchObject({ reason: 'needs_confirmation' });
    const b = setup();
    await call(b.tools, { confirm_adobe_credits: true }, noForm);
    expect(b.removes()).toHaveLength(1);
  });

  it('asks nobody when nothing is selected', async () => {
    let asked = false;
    const channel: CallApprovalChannel = {
      supportsForm: true,
      elicit: async () => {
        asked = true;
        return { action: 'accept', content: { approve: true } };
      },
    };
    const { tools, removes } = setup(false);
    const r = await call(tools, {}, channel);
    expect(asked).toBe(false);
    expect(removes()).toEqual([]);
    expect(r.structuredContent).toMatchObject({ reason: 'no_selection' });
  });
});

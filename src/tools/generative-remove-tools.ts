import type { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import type { PhotoshopConnection } from '../platform/connection.js';
import { requestApproval } from '../core/call-approval.js';
import { runScript } from '../utils/run-script.js';
import { toolErrorResult } from '../utils/tool-helpers.js';
import { validateArgs, type JsonSchemaObject } from '../utils/validate.js';

/**
 * ps_generative_remove: Photoshop's generative Remove on the selection (the Remove button of the
 * contextual task bar, `removeButton`), which rebuilds the selected area with Adobe's generative
 * AI in Adobe's cloud. It spends Adobe Firefly generative credits from the person's Adobe
 * account, so it asks the person before every run, as ps_relight does, and it is not offered at
 * all while Adobe generative features are turned off. The retouch verb's generative_remove op
 * reaches it after setting up the selection; on its own it works on the selection there is.
 */

export const GENERATIVE_REMOVE_TOOL_NAME = 'ps_generative_remove';

/** Room for a cloud render on a slow connection. */
const GENERATIVE_REMOVE_BUDGET_MS = 240_000;

const inputSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    confirm_adobe_credits: {
      type: 'boolean',
      description:
        "Only for apps that can't show Editmamei's approval prompt: set true AFTER the person has said yes in the chat to spending Adobe Firefly generative credits on this removal. Ignored when the app can show the prompt; the prompt always decides there.",
    },
  },
};

const ID = (s: string) => `charIDToTypeID('${s}')`;

/** Whether there is a document with a selection to remove. */
const PROBE = `if(app.documents.length===0)throw new Error('No document is open in Photoshop.');
var r=new ActionReference();r.putProperty(${ID('Prpr')},${ID('fsel')});r.putEnumerated(${ID('Dcmn')},${ID('Ordn')},${ID('Trgt')});
return {has_selection:executeActionGet(r).hasKey(${ID('fsel')}),layer:app.activeDocument.activeLayer.name};`;

/** Press Remove on the selection, and say what changed. */
const REMOVE = `var d=app.activeDocument;var h0=d.historyStates.length;var b0=d.activeHistoryState.name;var n0=d.layers.length;
executeAction(stringIDToTypeID('removeButton'),undefined,DialogModes.NO);
return {removed:true,layer:d.activeLayer.name,new_layer:d.layers.length>n0,history_changed:d.historyStates.length!==h0||d.activeHistoryState.name!==b0};`;

function notRemoved(text: string, reason: string): ToolResult {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent: { removed: false, reason },
  };
}

export function approvalMessage(layer: string | undefined): string {
  // The name comes from the document: keep it short and on one line inside its quotes.
  const name = layer
    ?.replace(/[\s"\p{Cc}\p{Cf}]+/gu, ' ')
    .trim()
    .slice(0, 60);
  const target = name ? `the layer "${name}"` : 'the active layer';
  return (
    `Remove the selected area of ${target} with Photoshop's generative Remove?\n\n` +
    "Photoshop rebuilds it in Adobe's cloud, which uses Adobe Firefly generative credits from your " +
    'Adobe account (not Editmamei credits).'
  );
}

async function generativeRemove(
  connection: PhotoshopConnection,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  let args: Record<string, unknown>;
  let probe: { has_selection?: boolean; layer?: string };
  try {
    args = validateArgs(inputSchema, rawArgs);
    probe = (await runScript(connection, PROBE)) as typeof probe;
  } catch (error) {
    return toolErrorResult('Error removing', error);
  }
  // Nobody is asked about a removal that can't run.
  if (probe?.has_selection !== true) {
    return notRemoved(
      'Not removed: nothing is selected. Select what to remove first. Nothing changed and no credits were used.',
      'no_selection'
    );
  }

  const outcome = await requestApproval({
    tool: GENERATIVE_REMOVE_TOOL_NAME,
    key: 'adobe_credits',
    message: approvalMessage(probe.layer),
    checkboxTitle: 'Use Adobe Firefly credits',
  });
  if (outcome === 'pending') {
    // 2026-07-28: the question went back with the result; this text is never sent.
    return notRemoved('Waiting for the person to approve the Adobe Firefly credits.', 'pending');
  }
  if (outcome === 'declined') {
    return notRemoved(
      'Not removed: the person did not approve spending Adobe Firefly generative credits. Nothing changed and no credits were used. Ask before trying again, or use retouch op=fill, which is free.',
      'declined'
    );
  }
  if (outcome === 'nested') {
    return notRemoved(
      'Not removed: generative_remove has to be called on its own, not as a step inside another tool, because each run needs the person’s own approval. Nothing changed and no credits were used.',
      'nested'
    );
  }
  if (outcome === 'failed') {
    return notRemoved(
      "Not removed: Editmamei couldn't show the approval prompt, so nothing changed and no credits were used.",
      'prompt_failed'
    );
  }
  if (outcome === 'unsupported' && args.confirm_adobe_credits !== true) {
    return notRemoved(
      "Not removed yet: this app can't show Editmamei's approval prompt. Ask the person in the chat whether to spend Adobe Firefly generative credits from their Adobe account on this removal, and only if they say yes, call it again with confirm_adobe_credits: true.",
      'needs_confirmation'
    );
  }

  try {
    const r = (await runScript(connection, REMOVE)) as {
      layer?: string;
      new_layer?: boolean;
      history_changed?: boolean;
    };
    const text =
      r?.history_changed === false
        ? 'Photoshop accepted the generative Remove but recorded no change in its History, so it may not have run. Check a preview before trying again: each try spends Adobe credits.'
        : `Removed the selected area with Photoshop's generative Remove${r?.new_layer ? `, on the new layer "${r.layer}"` : ''}. Check it with a preview at full size.`;
    return {
      content: [{ type: 'text' as const, text }],
      structuredContent: {
        removed: r?.history_changed !== false,
        layer: r?.layer,
        new_layer: r?.new_layer === true,
      },
    };
  } catch (error) {
    return toolErrorResult(
      "Error running Photoshop's generative Remove (it needs Photoshop signed in and online)",
      error
    );
  }
}

export function createGenerativeRemoveTools(connection: PhotoshopConnection): ToolDefinition[] {
  return [
    {
      tool: {
        name: GENERATIVE_REMOVE_TOOL_NAME,
        description:
          "Remove the selected area with Photoshop's generative Remove, which rebuilds it in Adobe's cloud. Spends Adobe Firefly generative credits from the person's Adobe account and asks the person every time. Use content-aware fill first; this is for a big object on a busy background that fill smears. Needs Photoshop signed in and online.",
        inputSchema,
        outputSchema: {
          type: 'object',
          properties: {
            removed: { type: 'boolean' },
            reason: {
              type: 'string',
              description:
                "Why nothing was removed: 'no_selection', 'declined', 'needs_confirmation', 'nested', 'prompt_failed' or 'pending'.",
            },
            layer: { type: 'string', description: 'The layer the result is on.' },
            new_layer: { type: 'boolean' },
          },
        },
        annotations: {
          title: 'Generative Remove (Adobe Firefly credits)',
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: true,
        },
      },
      spendsAdobeCredits: true,
      budgetMs: GENERATIVE_REMOVE_BUDGET_MS,
      handler: async (args) => generativeRemove(connection, args),
    },
  ];
}

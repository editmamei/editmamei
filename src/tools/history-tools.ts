import { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import { PhotoshopConnection } from '../platform/connection.js';
import type { SnippetClient } from '../api/snippet-client.js';
import { runScript } from '../utils/run-script.js';
import { type JsonSchemaObject } from '../utils/validate.js';
import { toolErrorResult, runSnippetTool } from '../utils/tool-helpers.js';

const undoSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    steps: {
      type: 'integer',
      description: 'Number of steps to undo (default: 1)',
      minimum: 1,
      default: 1,
    },
  },
};

/**
 * Selects a history state by its ID. When Photoshop won't, the script reports why instead of
 * throwing, and the cursor stays where it was. The state counts as dropped from the history only
 * when every state left was read and none has the ID: Photoshop refuses it while it is busy too.
 * States are read by index, which an action reference counts from 1, snapshots included.
 */
export function undoToStateScript(stateId: number): string {
  return `if (app.documents.length === 0) throw new Error('No document is open in Photoshop');
function __current() {
  var r = new ActionReference();
  r.putEnumerated(charIDToTypeID('HstS'), charIDToTypeID('Ordn'), charIDToTypeID('Trgt'));
  var d = executeActionGet(r);
  return { id: d.getInteger(stringIDToTypeID('ID')), name: d.getString(stringIDToTypeID('name')) };
}
var ref = new ActionReference();
ref.putIdentifier(charIDToTypeID('HstS'), ${Math.trunc(stateId)});
var desc = new ActionDescriptor();
desc.putReference(charIDToTypeID('null'), ref);
var evicted = false;
var reason = null;
try { executeAction(charIDToTypeID('slct'), desc, DialogModes.NO); } catch (e) {
  reason = String((e && e.message) || e);
  try {
    var states = app.activeDocument.historyStates;
    var there = false;
    for (var i = 0; i < states.length && !there; i++) {
      if (states[i].snapshot) continue;
      var at = new ActionReference();
      at.putIndex(stringIDToTypeID('historyState'), i + 1);
      there = executeActionGet(at).getInteger(stringIDToTypeID('ID')) === ${Math.trunc(stateId)};
    }
    evicted = !there;
  } catch (eRead) {}
}
var now = __current();
return { evicted: evicted, reason: reason, stateId: now.id, currentHistoryState: now.name };`;
}

async function undoToState(connection: PhotoshopConnection, stateId: number): Promise<ToolResult> {
  try {
    const { evicted, reason, ...r } = ((await runScript(connection, undoToStateScript(stateId))) ??
      {}) as {
      evicted?: boolean;
      reason?: string | null;
      stateId?: number;
      currentHistoryState?: string;
    };
    if (evicted) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `History state ${stateId} is no longer in the document history: Photoshop keeps a limited number of states and has dropped it. Nothing was undone.`,
          },
        ],
        isError: true,
        structuredContent: { undone: false, evicted: true, ...r },
      };
    }
    if (reason) {
      const why = reason.replace(/[.\s]*$/, '.');
      return {
        content: [
          {
            type: 'text' as const,
            text: `Photoshop could not go back to history state ${stateId}: ${why} Nothing was undone.`,
          },
        ],
        isError: true,
        structuredContent: { undone: false, reason, ...r },
      };
    }
    return {
      content: [
        {
          type: 'text' as const,
          text: `Went back to history state ${stateId} ("${String(r.currentHistoryState ?? '')}").`,
        },
      ],
      structuredContent: { undone: true, ...r },
    };
  } catch (error) {
    return toolErrorResult('Error undoing', error);
  }
}

const redoSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    steps: {
      type: 'integer',
      description: 'Number of steps to redo (default: 1)',
      minimum: 1,
      default: 1,
    },
  },
};

const HISTORY_STEP_RESULT_SCHEMA = {
  type: 'object' as const,
  properties: {
    undone: { type: 'boolean' },
    redone: { type: 'boolean' },
    steps: { type: 'number' },
    currentHistoryState: { type: 'string' },
    stateId: { type: 'number' },
    evicted: { type: 'boolean' },
    reason: { type: 'string' },
    remainingStates: { type: 'number' },
    availableRedoSteps: { type: 'number' },
    context: { type: 'object' },
  },
};

export function createHistoryTools(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient
): ToolDefinition[] {
  return [
    {
      tool: {
        name: 'ps_undo',
        description:
          'Step backward in the document history (equivalent to Ctrl/Cmd+Z). WHEN TO REACH FOR THIS: after an experimental destructive bake (ps_merge mode=visible/flatten, ps_filter op=apply type=*_blur/sharpen/noise) produced a wrong result; or to revert an entire branch of exploration. Non-destructive workflows (adjustment layers + masks) rarely need this — just tweak/delete the offending layer instead. Reversible via ps_redo as long as no new edit has been made since. Returns current history state, remaining steps, and document context.',
        inputSchema: undoSchema,
        outputSchema: HISTORY_STEP_RESULT_SCHEMA,
        annotations: {
          title: 'Undo',
          // Not destructive: undo *reverses* destruction. Not idempotent:
          // each call advances the history cursor by N steps.
          idempotentHint: false,
        },
      },
      // to_state_id (go back to the history state with that ID, as ps_inspect what=history gives
      // it) is meant for run_steps rollback, so it is left out of the schema that callers read: an
      // ID keeps naming its state when a full history list drops its oldest states, which an index
      // does not.
      handler: async (args) => {
        if (args.to_state_id === undefined) return undo(connection, snippetClient, args);
        const id = args.to_state_id;
        if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) {
          return toolErrorResult('Error undoing', 'to_state_id must be a whole number above 0');
        }
        if (args.steps !== undefined) {
          return toolErrorResult('Error undoing', 'give steps or to_state_id, not both');
        }
        return undoToState(connection, id);
      },
    },
    {
      tool: {
        name: 'ps_redo',
        description:
          'Step forward in the document history (equivalent to Ctrl/Cmd+Shift+Z). Only works if ps_undo was the last operation; making a fresh edit destroys the redo stack. Returns updated context.',
        inputSchema: redoSchema,
        outputSchema: HISTORY_STEP_RESULT_SCHEMA,
        annotations: {
          title: 'Redo',
          idempotentHint: false,
        },
      },
      handler: async (args) => redo(connection, snippetClient, args),
    },
    // The old dedicated get_history reader merged into ps_inspect(what='history')
    // on 2026-06-26 (Phase 1b). getHistory is exported below for inspect-tools.ts.
  ];
}

async function undo(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  return runSnippetTool({
    connection,
    snippetClient,
    rawArgs,
    schema: undoSchema,
    snippet: 'undo',
    errorPrefix: 'Error undoing',
    params: (args) => ({ steps: args.steps as number }),
    successText: (result, args) => {
      const steps = args.steps as number;
      return `Undo successful (${steps} step${steps > 1 ? 's' : ''})\nResult: ${JSON.stringify(result)}`;
    },
  });
}

async function redo(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  return runSnippetTool({
    connection,
    snippetClient,
    rawArgs,
    schema: redoSchema,
    snippet: 'redo',
    errorPrefix: 'Error redoing',
    params: (args) => ({ steps: args.steps as number }),
    successText: (result, args) => {
      const steps = args.steps as number;
      return `Redo successful (${steps} step${steps > 1 ? 's' : ''})\nResult: ${JSON.stringify(result)}`;
    },
  });
}

export async function getHistory(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient
): Promise<ToolResult> {
  try {
    const script = await snippetClient.build('getHistoryStates');
    const result = await runScript(connection, script);

    return {
      content: [
        {
          type: 'text' as const,
          text: `History States:\n${JSON.stringify(result, null, 2)}`,
        },
      ],
      structuredContent: result as Record<string, unknown>,
    };
  } catch (error) {
    return toolErrorResult('Error getting history', error);
  }
}

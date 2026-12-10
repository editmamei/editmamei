/**
 * Photoshop's Actions palette: `ps_list_actions` reads it, `ps_play_action`
 * plays one recorded action by name.
 *
 * An Action can hold a Scripts step, so playing one runs code. Play therefore
 * honors the same switch as `execute_script`, `automation.allow_execute_script`,
 * read on every call so `editmamei config set` applies without a restart. No
 * tool can change it. Listing only reads the palette and stays available.
 */
import { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import { PhotoshopConnection } from '../platform/connection.js';
import type { SnippetClient } from '../api/snippet-client.js';
import { runScript } from '../utils/run-script.js';
import { validateArgs, type JsonSchemaObject } from '../utils/validate.js';
import { toolErrorResult, runSnippetTool } from '../utils/tool-helpers.js';
import { loadSettings } from '../core/settings.js';
import { PLAY_ACTION_TIMEOUT_MS, getToolTimeoutMs } from '../utils/operation-timeouts.js';

const playActionSchema: JsonSchemaObject = {
  type: 'object',
  properties: {
    action_name: {
      type: 'string',
      description: 'Name of the action to play',
    },
    action_set_name: {
      type: 'string',
      description: 'Name of the action set containing the action',
    },
  },
  required: ['action_name', 'action_set_name'],
};

const listActionsSchema: JsonSchemaObject = {
  type: 'object',
  properties: {},
};

export interface ActionToolsOptions {
  /** Whether the user allows tools that run code. Defaults to reading settings.json per call. */
  executeScriptAllowed?: () => boolean;
}

const defaultExecuteScriptAllowed = (): boolean =>
  loadSettings().settings.automation.allow_execute_script;

/** The refusal while the user has turned code execution off. */
export function codeExecutionOffResult(toolName: string): ToolResult {
  return {
    content: [
      {
        type: 'text' as const,
        text:
          `${toolName} is turned off by the user (automation.allow_execute_script ` +
          'is false). Only the user can turn it back on, with ' +
          '`editmamei config set automation.allow_execute_script true`.',
      },
    ],
    isError: true,
  };
}

export function createActionTools(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  options: ActionToolsOptions = {}
): ToolDefinition[] {
  const executeScriptAllowed = options.executeScriptAllowed ?? defaultExecuteScriptAllowed;
  return [
    {
      tool: {
        name: 'ps_list_actions',
        description:
          'Enumerate the Photoshop Actions palette: returns every Action Set and the actions inside it. Read-only, cheap, no document required. Reach for this when the user references a recorded workflow ("apply my import action", "run the batch resize", "play my retouching macro") — Actions are how power users codify repeated multi-step edits, and `ps_ping` reports `custom_action_sets` so you can tell at session start whether any exist. ps_play_action validates its own action_name/action_set_name against the palette and lists what is actually available on a miss, so calling this first is a convenience for browsing the whole palette upfront, not a required workaround.',
        inputSchema: listActionsSchema,
        outputSchema: {
          type: 'object',
          properties: {
            count: { type: 'number' },
            sets: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  actions: { type: 'array', items: { type: 'string' } },
                },
              },
            },
            context: { type: 'object' },
          },
        },
        annotations: {
          title: 'List Actions',
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      handler: async () => listActions(connection, snippetClient),
    },
    {
      tool: {
        name: 'ps_play_action',
        description:
          "Play a recorded action from the Photoshop Actions palette. Validates action_name and action_set_name against the palette before running: an unknown set or action throws an error naming which one didn't match and listing what is actually available, so a bad name is self-correctable without a separate ps_list_actions call. Open-world: whatever the action does, it runs with full Photoshop permissions and can touch anything (layers, document state, filesystem). Off when the user has turned off code execution, because an action can contain a script step. Does NOT return context — the caller cannot predict the action's scope; query state separately with a get_* tool if needed.",
        inputSchema: playActionSchema,
        outputSchema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            action_name: { type: 'string' },
            action_set_name: { type: 'string' },
          },
          required: ['success'],
        },
        annotations: {
          title: 'Play Recorded Action',
          destructiveHint: true,
          openWorldHint: true,
        },
      },
      handler: async (args) =>
        executeScriptAllowed()
          ? playAction(connection, snippetClient, args)
          : codeExecutionOffResult('ps_play_action'),
    },
  ];
}

async function listActions(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient
): Promise<ToolResult> {
  return runSnippetTool({
    connection,
    snippetClient,
    rawArgs: {},
    schema: listActionsSchema,
    snippet: 'listActions',
    errorPrefix: 'Error listing actions',
    // The text names every set and action: many clients show the model only
    // the text, and play needs the exact strings.
    successText: (result) => {
      const r = result as {
        count: number;
        sets: Array<{ name: string; actions: string[] }>;
        context?: Record<string, unknown>;
      };
      const totalActions = r.sets.reduce((n, s) => n + s.actions.length, 0);
      if (!r.count) {
        return 'No action sets loaded in the Actions palette';
      }
      const lines: string[] = [`${r.count} action set(s), ${totalActions} action(s) total:`];
      for (const set of r.sets) {
        if (set.actions.length === 0) {
          lines.push(`- "${set.name}" (empty)`);
        } else {
          const actionList = set.actions.map((a) => `"${a}"`).join(', ');
          lines.push(`- "${set.name}" (${set.actions.length}): ${actionList}`);
        }
      }
      return lines.join('\n');
    },
  });
}

async function playAction(
  connection: PhotoshopConnection,
  snippetClient: SnippetClient,
  rawArgs: Record<string, unknown>
): Promise<ToolResult> {
  try {
    const args = validateArgs(playActionSchema, rawArgs);
    const actionName = args.action_name as string;
    const actionSetName = args.action_set_name as string;

    const script = await snippetClient.build('playAction', { actionName, actionSetName });
    // Explicit, not just the table's budget: an action's length can't be known,
    // and an explicit timeout always wins at runScript.
    await runScript(connection, script, getToolTimeoutMs('ps_play_action', PLAY_ACTION_TIMEOUT_MS));

    return {
      content: [
        {
          type: 'text' as const,
          text: `Action played: "${actionName}" from set "${actionSetName}"`,
        },
      ],
      structuredContent: {
        success: true,
        action_name: actionName,
        action_set_name: actionSetName,
      },
    };
  } catch (error) {
    return toolErrorResult('Error playing action', error);
  }
}

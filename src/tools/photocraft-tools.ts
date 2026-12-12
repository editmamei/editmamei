/**
 * PhotoCraft's raw escape hatches, served under their own names beside the verbs (as
 * execute_script is for Photoshop): run PhotoCraft engine commands by id, and look them up. The
 * verbs never route through these; they run PhotoCraft directly (src/editors/photocraft).
 *
 * Running commands honors the user's code switch, `automation.allow_execute_script`, read on
 * every call like execute_script's. Listing only reads and stays available.
 */
import type { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import { PhotoCraftError, type PhotoCraftBackend } from '../backends/photocraft/backend.js';
import { DENIED_RAW, step } from '../editors/photocraft/steps.js';
import { loadSettings } from '../core/settings.js';
import { codeExecutionOffResult } from './action-tools.js';

type Args = Record<string, unknown>;

function ok(text: string, structured: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text }], structuredContent: structured };
}

function fail(e: unknown): ToolResult {
  const message = e instanceof Error ? e.message : String(e);
  const code = e instanceof PhotoCraftError ? e.code : 'error';
  return {
    content: [{ type: 'text', text: message }],
    structuredContent: { error: code, message },
    isError: true,
  };
}

const wrap =
  (fn: (args: Args) => Promise<ToolResult>) =>
  async (args: Args): Promise<ToolResult> => {
    try {
      return await fn(args);
    } catch (e) {
      return fail(e);
    }
  };

export interface PhotoCraftToolsOptions {
  /** Whether the user allows tools that run code. Defaults to reading settings.json per call. */
  executeScriptAllowed?: () => boolean;
}

export function createPhotoCraftTools(
  pc: PhotoCraftBackend,
  options: PhotoCraftToolsOptions = {}
): ToolDefinition[] {
  const allowed =
    options.executeScriptAllowed ?? (() => loadSettings().settings.automation.allow_execute_script);
  const runSteps: ToolDefinition = {
    tool: {
      name: 'pc_run_steps',
      title: 'PhotoCraft: run commands',
      description:
        "Run PhotoCraft engine commands in order on one document, as one unit: if any step fails, the document goes back to how it was. Each step is {id, params}; find ids and their params with pc_list_commands. Commands that touch files, preferences, plug-ins or the app are refused. Prefer the verbs; this is for what they don't cover.",
      inputSchema: {
        type: 'object',
        properties: {
          document: {
            description: 'The PhotoCraft document: its index (default: the active one).',
            type: 'integer',
            minimum: 0,
          },
          label: { type: 'string', description: 'A short name for this unit.' },
          steps: {
            type: 'array',
            minItems: 1,
            maxItems: 50,
            items: {
              type: 'object',
              properties: { id: { type: 'string' }, params: { type: 'object' } },
              required: ['id'],
            },
          },
        },
        required: ['steps'],
      },
      outputSchema: { type: 'object', additionalProperties: true },
    },
    handler: wrap(async (args) => {
      if (!allowed()) return codeExecutionOffResult('pc_run_steps');
      const raw = (Array.isArray(args.steps) ? args.steps : []) as Array<{
        id?: unknown;
        params?: unknown;
      }>;
      if (!raw.length) throw new PhotoCraftError('steps is empty.', 'bad_input');
      const steps = raw.map((s) =>
        step(String(s.id ?? ''), s.params && typeof s.params === 'object' ? (s.params as Args) : {})
      );
      const denied = steps.map((s) => s.id).filter((id) => DENIED_RAW.test(id));
      if (denied.length) {
        throw new PhotoCraftError(
          `Not allowed in pc_run_steps: ${denied.join(', ')}. Nothing was changed.`,
          'bad_input'
        );
      }
      await pc.connect();
      const unknown = steps.map((s) => s.id).filter((id) => !pc.hasCommand(id));
      if (unknown.length) {
        throw new PhotoCraftError(
          `PhotoCraft has no command ${unknown.join(', ')}. Look ids up with pc_list_commands. Nothing was changed.`,
          'bad_input'
        );
      }
      const doc = await pc.editing(args.document);
      const label =
        typeof args.label === 'string' && args.label.trim() ? args.label.trim() : 'Editmamei steps';
      const results = await pc.run(label, steps);
      return ok(`Ran ${steps.length} step(s) as "${label}" on ${doc.name}.`, {
        document: doc.index,
        completed: steps.length,
        results,
      });
    }),
  };

  const listCommands: ToolDefinition = {
    tool: {
      name: 'pc_list_commands',
      title: 'PhotoCraft: list commands',
      description:
        "Find PhotoCraft engine commands for pc_run_steps. `filter` matches id, label or keywords (e.g. 'blur', 'sharpen', 'vignette'); `id` returns one command's parameters.",
      inputSchema: {
        type: 'object',
        properties: { filter: { type: 'string' }, id: { type: 'string' } },
      },
      annotations: { readOnlyHint: true },
      outputSchema: { type: 'object', additionalProperties: true },
    },
    handler: wrap(async (args) => {
      if (typeof args.id === 'string') {
        if (DENIED_RAW.test(args.id)) {
          throw new PhotoCraftError(`${args.id} can't be run through pc_run_steps.`, 'bad_input');
        }
        const r = await pc.call<Array<{ id: string; label: string; params: unknown }>>(
          'command_list',
          { id: args.id }
        );
        const row = Array.isArray(r.data) ? r.data[0] : undefined;
        if (!row) throw new PhotoCraftError(`No command ${args.id}.`, 'bad_input');
        return ok(
          `${row.id} (${row.label}): ${typeof row.params === 'string' ? row.params : JSON.stringify(row.params)}`,
          { command: row }
        );
      }
      const r = await pc.call<Array<{ id: string; label: string; enabled: boolean }>>(
        'command_list',
        { compact: true, filter: typeof args.filter === 'string' ? args.filter : null }
      );
      const rows = (Array.isArray(r.data) ? r.data : [])
        .filter((c) => !DENIED_RAW.test(c.id))
        .slice(0, 80);
      return ok(rows.map((c) => `${c.id} — ${c.label}`).join('\n') || 'No match.', {
        commands: rows,
      });
    }),
  };

  return [runSteps, listCommands].map((d) => ({
    ...d,
    tool: { ...d.tool, annotations: { ...(d.tool.annotations ?? {}), title: d.tool.title } },
  }));
}

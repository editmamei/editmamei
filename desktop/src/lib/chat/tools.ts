// Which engine tools the model is offered, and in what shape.
import type { ToolInfo } from '../engine.svelte';
import type { ToolSpec } from './types';

export type ToolsMode = 'focused' | 'all';

/** Core Photoshop tools: look, open, adjust non-destructively, select, plan, review, mark up, export, undo. */
export const FOCUSED_PS = [
  'ps_ping',
  'ps_document',
  'ps_overview',
  'ps_open_document',
  'ps_close_document',
  'ps_get_preview',
  'ps_inspect',
  'ps_get_histogram',
  'ps_export',
  'ps_undo',
  'ps_redo',
  'ps_add_adjustment_layer',
  'ps_set_layer',
  'ps_select_subject',
  'ps_layer_mask',
  'ps_plan_edit',
  'ps_find_mindset',
  'ps_review_edit',
  'ps_my_mindset',
  'ps_mark_up'
];

/** The same idea for GIMP, used only when the engine has no Photoshop tools. */
export const FOCUSED_GIMP = [
  'gimp_ping',
  'gimp_overview',
  'gimp_open_document',
  'gimp_close_document',
  'gimp_get_preview',
  'gimp_inspect',
  'gimp_get_histogram',
  'gimp_export',
  'gimp_add_adjustment',
  'gimp_layer',
  'gimp_select',
  'gimp_layer_mask',
  'gimp_plan_edit',
  'gimp_find_mindset',
  'gimp_review_edit',
  'gimp_my_mindset',
  'gimp_mark_up'
];

/**
 * Tools that run code or other tools (the "automation" group). The chat never offers them in any mode and
 * never runs them, whatever the model asks for: text a model read in a photo or a panel could steer it to one.
 */
export const CHAT_DENIED = new Set([
  'ps_execute_script',
  'ps_play_action',
  'ps_batch',
  'ps_sequence',
  'gimp_batch',
  'gimp_execute_script',
  'gimp_run_script',
  'gimp_play_action'
]);
const DENIED_SHAPE = /^(ps|gimp)_.*(execute_script|run_script|play_action|batch|sequence)/;

export function isChatDenied(name: string): boolean {
  return CHAT_DENIED.has(name) || DENIED_SHAPE.test(name);
}

/** The tools for a mode. Names the engine does not have are skipped, so an older engine still works. */
export function selectTools(all: ToolInfo[], mode: ToolsMode): ToolInfo[] {
  const allowed = all.filter((t) => !isChatDenied(t.name));
  if (mode === 'all') return allowed;
  const hasPs = all.some((t) => t.name.startsWith('ps_'));
  const wanted = new Set(hasPs ? FOCUSED_PS : FOCUSED_GIMP);
  return allowed.filter((t) => wanted.has(t.name));
}

export interface ApprovalNeed {
  /** destructiveHint is true: asked every time, no "allow for this chat". */
  destructive: boolean;
}

/** null when the tool is annotated read-only; otherwise the user must approve each call. */
export function approvalNeed(tool: Pick<ToolInfo, 'annotations'> | undefined): ApprovalNeed | null {
  const a = tool?.annotations;
  if (a?.readOnlyHint === true && a.destructiveHint !== true) return null;
  return { destructive: a?.destructiveHint === true };
}

/** The first paragraph, cut to `max` characters at a word boundary. */
export function compactDescription(text: string, max: number): string {
  const first = text.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ');
  if (first.length <= max) return first;
  const cut = first.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).trimEnd() + '...';
}

/**
 * A copy of a JSON Schema with every nested `description` cut to `max` characters. The schema's shape (types, enums,
 * required, bounds) is untouched, so calls stay valid; only the prose shrinks.
 */
export function compactSchema<T>(schema: T, max: number): T {
  if (Array.isArray(schema)) return schema.map((s) => compactSchema(s, max)) as T;
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    out[k] = k === 'description' && typeof v === 'string' ? compactDescription(v, max) : compactSchema(v, max);
  }
  return out as T;
}

/**
 * `maxFieldDescription`, when given, also shortens the descriptions inside each tool's input schema. Local models
 * need it: the full schemas of the focused set are about 13K tokens, most of a 16K context.
 */
export function toToolSpecs(tools: ToolInfo[], maxDescription: number, maxFieldDescription?: number): ToolSpec[] {
  return tools.map((t) => ({
    name: t.name,
    description: compactDescription(t.description, maxDescription),
    inputSchema: maxFieldDescription ? compactSchema(t.inputSchema, maxFieldDescription) : t.inputSchema
  }));
}

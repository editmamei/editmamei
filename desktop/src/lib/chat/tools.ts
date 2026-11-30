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

/** The tools for a mode. Names the engine does not have are skipped, so an older engine still works. */
export function selectTools(all: ToolInfo[], mode: ToolsMode): ToolInfo[] {
  if (mode === 'all') return all;
  const hasPs = all.some((t) => t.name.startsWith('ps_'));
  const wanted = new Set(hasPs ? FOCUSED_PS : FOCUSED_GIMP);
  return all.filter((t) => wanted.has(t.name));
}

/** The first paragraph, cut to `max` characters at a word boundary. */
export function compactDescription(text: string, max: number): string {
  const first = text.trim().split(/\n\s*\n/)[0].replace(/\s+/g, ' ');
  if (first.length <= max) return first;
  const cut = first.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 20)).trimEnd() + '...';
}

export function toToolSpecs(tools: ToolInfo[], maxDescription: number): ToolSpec[] {
  return tools.map((t) => ({
    name: t.name,
    description: compactDescription(t.description, maxDescription),
    inputSchema: t.inputSchema
  }));
}

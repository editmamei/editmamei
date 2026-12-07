// The chat on the engine's verb surface (Engine 2): one tool per capability, the same in every editor, grouped into
// families. The engine routes a call to an editor itself, so the chat names neither editor's tools. An engine without
// verbs keeps the per-editor lists in tools.ts.
import type { ToolInfo } from '../engine.svelte';

/** The tools that plan and review an edit with a mindset; the planner of Editmamei AI hides these (preplan.ts). */
export const MINDSET_VERBS = ['plan_edit', 'my_mindset'] as const;

/** Whether the engine's tools are the verb surface: they carry a family. Plain per-editor tools do not. */
export function isVerbSurface(tools: readonly Pick<ToolInfo, 'family'>[]): boolean {
  return tools.some((t) => !!t.family);
}

/** A per-editor tool name (ps_, gimp_, pc_), which on the verb surface is only a leftover no verb covers. */
const LEGACY_NAME = /^(ps|gimp|pc)_/;

/**
 * The verbs the chat can offer, in the engine's order. `allowed` is already cleared of tools the chat never offers; the
 * leftover per-editor tools stay out too, since the engine can't route them. families.ts sorts the rest.
 */
export function verbTools(allowed: ToolInfo[]): ToolInfo[] {
  return allowed.filter((t) => !!t.family || !LEGACY_NAME.test(t.name));
}

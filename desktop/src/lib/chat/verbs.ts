// The chat on the engine's verb surface (Engine 2): one tool per capability, the same in every editor, grouped into
// families. The engine routes a call to an editor itself, so the chat names neither editor's tools. An engine without
// verbs keeps the per-editor lists in tools.ts.
import type { ToolInfo } from '../engine.svelte';

/**
 * What the short ("focused") tool list is made of on the verb surface, the one place verb names are chosen for it.
 * Whole families first; single verbs only where a family is too wide for a short list.
 */
export const VERB_FOCUS = {
  /** Status and the tool guide; plan and review with a mindset. */
  families: ['help', 'mindsets'],
  /** Enough for most edits: open, look, select, adjust, mask, export, step back, crop, rotate or flip, effects, mark up. */
  verbs: [
    'open_photo',
    'close_photo',
    'inspect',
    'preview',
    'select',
    'add_adjustment',
    'layer',
    'layer_mask',
    'export_photo',
    'history',
    'crop',
    'transform_image',
    'get_histogram',
    'add_effect',
    'mark_up',
  ],
  /** Editmamei AI is offered these on top: its plans call for them (selections, the sky, raw, retouching). */
  editmameiAiExtra: ['modify_selection', 'replace_sky', 'develop', 'retouch'],
  /** Editor-neutral tools served under their own names: layouts, video, sound, folder listing. */
  neutral: ['make_graphic', 'make_video', 'make_sound', 'list_folder'],
} as const;

/** The tools that plan and review an edit with a mindset; the planner of Editmamei AI hides these (preplan.ts). */
export const MINDSET_VERBS = ['plan_edit', 'my_mindset'] as const;

/** Whether the engine's tools are the verb surface: they carry a family. Plain per-editor tools do not. */
export function isVerbSurface(tools: readonly Pick<ToolInfo, 'family'>[]): boolean {
  return tools.some((t) => !!t.family);
}

/** A per-editor tool name (ps_, gimp_, pc_), which on the verb surface is only a leftover no verb covers. */
const LEGACY_NAME = /^(ps|gimp|pc)_/;

/**
 * The verbs for a mode. `allowed` is already cleared of tools the chat never offers. "all" lists every verb, the focused
 * ones first, then the editor-neutral tools; the leftover per-editor tools stay out, since the engine can't route them.
 */
export function selectVerbTools(
  allowed: ToolInfo[],
  mode: 'focused' | 'all',
  opts: { editmameiAi?: boolean } = {}
): ToolInfo[] {
  const focus = new Set<string>([
    ...VERB_FOCUS.verbs,
    ...VERB_FOCUS.neutral,
    ...(opts.editmameiAi ? VERB_FOCUS.editmameiAiExtra : []),
  ]);
  const families = new Set<string>(VERB_FOCUS.families);
  const focused = (t: ToolInfo) => focus.has(t.name) || (!!t.family && families.has(t.family));
  const offered = allowed.filter((t) => !!t.family || !LEGACY_NAME.test(t.name));
  if (mode === 'focused') return offered.filter(focused);
  return [...offered.filter(focused), ...offered.filter((t) => !focused(t))];
}

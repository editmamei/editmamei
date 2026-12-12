/**
 * Tiers of what runs DIRECTLY: editors and ops whose bindings run the editor through its own typed
 * functions, with no tool in between (see `Binding.tool` in src/verbs/types.ts). Registered tools
 * keep their tiers in tool-tiers.ts. This module imports nothing at run time, so the editors and the
 * router can read it without loading the verb catalog.
 */
import type { Tier } from './tool-tiers.js';

/** Whether something of `tier` may run in `edition` (an unknown tier passes, as in tool-tiers.ts). */
export function tierAllows(tier: Tier | undefined, edition: Tier): boolean {
  if (tier === 'none') return false;
  if (tier === 'dev') return edition === 'dev';
  if (edition === 'community') return tier !== 'pro';
  // edition is 'pro' or 'dev' → community + pro tools both pass.
  return true;
}

/**
 * Editors whose ops run directly (no tool of their own in between, see `Binding.tool` in
 * src/verbs/types.ts), by edition. An editor missing here, or not allowed in this edition, never
 * shows as connected: a session with it switched on behaves as if it were off.
 */
export const EDITOR_TIERS: Readonly<Record<string, Tier>> = {
  photocraft: 'dev',
};

/**
 * Tiers of ops that run directly, keyed `<verb>_<op>_<editor>` (`<verb>_<editor>` for a verb
 * with no op field). Unlike TOOL_TIERS, a missing row FAILS CLOSED: the op is `'dev'`. So a new op
 * reaches a shipped build only when a row here promotes it, in the commit that records it working.
 */
export const OP_TIERS: Readonly<Record<string, Tier>> = {};

/** The OP_TIERS key for one op in one editor. */
export function opTierKey(verb: string, op: string, editor: string): string {
  return op === 'default' ? `${verb}_${editor}` : `${verb}_${op}_${editor}`;
}

/** Whether a directly run editor may be used at all in this edition. */
export function isEditorAllowedInEdition(editor: string, edition: Tier): boolean {
  return tierAllows(EDITOR_TIERS[editor] ?? 'dev', edition);
}

/** Whether a directly run op may run in this edition: its editor's tier and its own. */
export function isOpAllowedInEdition(
  verb: string,
  op: string,
  editor: string,
  edition: Tier
): boolean {
  return (
    isEditorAllowedInEdition(editor, edition) &&
    tierAllows(OP_TIERS[opTierKey(verb, op, editor)] ?? 'dev', edition)
  );
}

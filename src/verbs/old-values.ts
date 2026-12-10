/**
 * Where each value of an old tool's discriminator went (its op, mode, type or what), for the tools
 * the verbs in the new form replace. A value whose name is an op of the replacing verb, bound in
 * the same editor, needs no entry. tests/verbs/old-values.test.ts fails on any value with no home,
 * so nothing an existing user calls can vanish without a ledger line saying where it went or why.
 *
 * - `verb` / `op`: the verb op that does it now.
 * - `later`: the verb that will take it once its family is rewritten. Until then the old call
 *   still runs on the verbs surface, not refused.
 * - `retired`: dropped on purpose, and why.
 *
 * A key `<tool>.*` covers the whole tool: the calls of it that don't convert to a verb call
 * exactly (convert.ts), because what they used is gone.
 */
import { FAMILY_DISCRIMINATORS, FAMILY_OLD_FIELDS, FAMILY_OLD_VALUES } from './families/index.js';

export type OldValueHome =
  { verb: string; op: string } | { later: string; note: string } | { retired: string };

/**
 * Which field of an old tool holds its op, where the tool has more than one enum field. Each family
 * declares its own (`discriminators`).
 */
export const DISCRIMINATOR: Readonly<Record<string, string>> = FAMILY_DISCRIMINATORS;

/**
 * Keys are `<tool>.<field>=<value>`. Each family keeps its own lines (families/<f>/old-values.ts);
 * this is all of them.
 */
export const OLD_VALUES: Readonly<Record<string, OldValueHome>> = FAMILY_OLD_VALUES;

/**
 * Where each field of an old tool went, when neither an exact conversion nor a verb field of the
 * same name (or a known rename) carries it. tests/verbs/old-fields.test.ts fails on any field
 * with no home, so a setting can't be dropped without a line saying where it went or why.
 * - `verb` / `field`: the verb field that takes it now, under another name.
 * - `later`: the verb that will take it; the note says what's missing.
 * - `retired`: dropped on purpose, and why.
 */
export type OldFieldHome =
  | { verb: string; field: string; note?: string }
  | { later: string; note: string }
  | { retired: string };

export const OLD_FIELDS: Readonly<Record<string, OldFieldHome>> = FAMILY_OLD_FIELDS;

const CANDIDATES = ['op', 'mode', 'type', 'what', 'method', 'property', 'kind'];

/**
 * The field holding an old tool's op: the declared one, else its only enum field among the usual
 * names. Undefined when it has none, or several and none is declared (the test catches that).
 */
export function discriminatorOf(
  tool: string,
  properties: Record<string, { enum?: unknown[] }> | undefined
): string | undefined {
  if (DISCRIMINATOR[tool]) return DISCRIMINATOR[tool];
  const found = CANDIDATES.filter((k) => Array.isArray(properties?.[k]?.enum));
  return found.length === 1 ? found[0] : undefined;
}

/** The whole-tool line (`<tool>.*`) for the calls of `tool` that have no verb form. */
export function wholeToolHome(tool: string): OldValueHome | undefined {
  return OLD_VALUES[`${tool}.*`];
}

/** The ledger entry for one old call, if its discriminator value has one. */
export function oldValueHome(
  tool: string,
  args: Record<string, unknown>,
  field: string | undefined
): OldValueHome | undefined {
  if (!field || typeof args[field] !== 'string') return undefined;
  return OLD_VALUES[`${tool}.${field}=${String(args[field])}`];
}

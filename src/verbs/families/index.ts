/**
 * The verbs written in the new form (define.ts), one folder per family: `spec.ts` holds the
 * verbs, and `photoshop.ts`, `gimp.ts`, `photocraft.ts` each editor's bindings for them.
 *
 * A verb here replaces any earlier definition of the same name (catalog.ts) and its bindings
 * replace the adapter's old ones whole: the old binding for that verb is never consulted again.
 *
 * A family also carries what the old tools it replaces need: `oldValues`, where each old op value
 * went (old-values.ts), and `conversions`, each old call rewritten as its verb call (convert.ts).
 */
import type { Conversion } from '../convert-util.js';
import type { OldFieldHome, OldValueHome } from '../old-values.js';
import type { AdapterBindings, EditorId, VerbSpec } from '../types.js';
import { automationFamily } from './automation/index.js';
import { adjustFamily } from './adjust/index.js';
import { coreFamily } from './core/index.js';
import { retouchFamily } from './retouch/index.js';
import { sceneFamily } from './scene/index.js';
import { textFamily } from './text/index.js';
import { layersFamily } from './layers/index.js';
import { selectionFamily } from './selection/index.js';
import { documentFamily } from './document/index.js';
import { lookFamily } from './look/index.js';

export interface Family {
  verbs: VerbSpec[];
  bindings: Partial<Record<EditorId, AdapterBindings>>;
  /** Keys are `<tool>.<field>=<value>`; see old-values.ts. */
  oldValues?: Record<string, OldValueHome>;
  /** Keys are `<tool>.<field>`: where an old field went that no conversion or same-named verb field carries. */
  oldFields?: Record<string, OldFieldHome>;
  /** An old tool's op field, where it has more than one enum field; see old-values.ts. */
  discriminators?: Record<string, string>;
  /** Keyed by old tool name; consulted before convert.ts's own table. */
  conversions?: Record<string, Conversion>;
}

const FAMILY_LIST: Family[] = [
  coreFamily,
  automationFamily,
  retouchFamily,
  sceneFamily,
  textFamily,
  layersFamily,
  selectionFamily,
  documentFamily,
  lookFamily,
  adjustFamily,
];

export const FAMILY_VERBS: readonly VerbSpec[] = FAMILY_LIST.flatMap((f) => f.verbs);

export const FAMILY_VERB_NAMES: ReadonlySet<string> = new Set(FAMILY_VERBS.map((v) => v.name));

/** Every family's bindings for one editor. */
export function familyBindings(editor: EditorId): AdapterBindings {
  const out: AdapterBindings = {};
  for (const f of FAMILY_LIST) Object.assign(out, f.bindings[editor] ?? {});
  return out;
}

/** Every family's old-value ledger lines. A key in two families is a mistake the test catches. */
export const FAMILY_OLD_VALUES: Readonly<Record<string, OldValueHome>> = Object.assign(
  {},
  ...FAMILY_LIST.map((f) => f.oldValues ?? {})
);

/** Every family's old-field ledger lines. */
export const FAMILY_OLD_FIELDS: Readonly<Record<string, OldFieldHome>> = Object.assign(
  {},
  ...FAMILY_LIST.map((f) => f.oldFields ?? {})
);

/** Every family's declared op fields for old tools. */
export const FAMILY_DISCRIMINATORS: Readonly<Record<string, string>> = Object.assign(
  {},
  ...FAMILY_LIST.map((f) => f.discriminators ?? {})
);

/** Every family's old-call conversions. */
export const FAMILY_CONVERSIONS: Readonly<Record<string, Conversion>> = Object.assign(
  {},
  ...FAMILY_LIST.map((f) => f.conversions ?? {})
);

/** Ledger keys or conversion tools claimed by more than one family. */
export function familyOverlaps(): string[] {
  const seen = new Set<string>();
  const dup: string[] = [];
  for (const f of FAMILY_LIST) {
    for (const k of [
      ...Object.keys(f.oldValues ?? {}),
      ...Object.keys(f.oldFields ?? {}),
      ...Object.keys(f.conversions ?? {}),
    ]) {
      if (seen.has(k)) dup.push(k);
      seen.add(k);
    }
  }
  return dup;
}

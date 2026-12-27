/**
 * The legacy-name map: every per-editor tool name the verbs replace, and the verb that replaced it.
 * Built from the catalog, never hand-kept.
 *
 * Used four ways (plan "Current users"):
 *   - a top-level call to an old name, on the verbs surface, is refused with the verb to call;
 *   - tool_guide finds a verb by an old name, and lists the old names each verb replaced;
 *   - run_steps and saved looks still accept old names inside step lists;
 *   - `editmamei migrate --scan` reports which of a person's files use old names.
 */
import { CORE_VERBS, ESCAPE_HATCHES, GENERATED, HINT_RENAMES, RENAMED_TOOLS } from './catalog.js';
import { convertCall } from './convert.js';
import { discriminatorOf, oldValueHome, wholeToolHome } from './old-values.js';

let map: Map<string, string> | undefined;
let refusedPattern: RegExp | undefined;
/** Names folded into a verb in name only (alsoReplaces): no binding runs them yet. */
let hintOnly: Set<string> | undefined;

function build(): Map<string, string> {
  const m = new Map<string, string>();
  hintOnly = new Set();
  for (const v of CORE_VERBS) for (const t of v.replaces) m.set(t, v.name);
  for (const g of GENERATED) {
    for (const t of Object.values(g.from)) if (t) m.set(t, g.name);
    for (const t of g.alsoReplaces ?? []) {
      if (!m.has(t)) hintOnly.add(t);
      m.set(t, g.name);
    }
  }
  // Retired template and GIMP look tools: their job is now a saved look.
  for (const t of [
    'gimp_look',
    'gimp_preset_look',
    'ps_template_apply',
    'ps_template_save',
    'ps_template_list',
    'ps_template_recall',
    'ps_template_delete',
    'ps_template_verify',
    'ps_template_create_evidence',
  ]) {
    m.set(t, 'apply_look');
  }
  for (const [t, v] of Object.entries(RENAMED_TOOLS)) m.set(t, v);
  for (const [t, v] of Object.entries(HINT_RENAMES)) {
    if (m.has(t)) continue;
    hintOnly.add(t);
    m.set(t, v);
  }
  for (const t of ESCAPE_HATCHES) m.delete(t);
  return m;
}

/** The verb that replaced a legacy tool name, or undefined if it isn't one. */
export function legacyToVerb(name: string): string | undefined {
  map ??= build();
  return map.get(name);
}

/**
 * The verb that runs everything `name` did, or undefined. Only these old names are refused and
 * hidden on the verbs surface; a name folded in for migration hints only stays callable.
 */
export function coveringVerb(name: string): string | undefined {
  map ??= build();
  return hintOnly!.has(name) ? undefined : map.get(name);
}

export function isLegacyName(name: string): boolean {
  return legacyToVerb(name) !== undefined;
}

export function legacyNames(): string[] {
  map ??= build();
  return [...map.keys()];
}

/** Every old name `verb` replaced, sorted: what a user's notes or saved prompts may still say. */
export function namesReplacedBy(verb: string): string[] {
  map ??= build();
  return [...map]
    .filter(([, v]) => v === verb)
    .map(([t]) => t)
    .sort();
}

/** The refusal text for a top-level call to an old name. */
export function renamedMessage(name: string): string {
  const verb = legacyToVerb(name);
  const renamed = Object.hasOwn(RENAMED_TOOLS, name) ? RENAMED_TOOLS[name] : undefined;
  if (renamed) return `${name} is now ${renamed}: the same tool and fields under a new name.`;
  return `${name} is now ${verb}. Call ${verb} instead: it works in every connected editor and takes a document id like "ps:1234". tool_guide tool=${verb} shows its fields; tool_guide alone lists every verb.`;
}

/** What the verbs surface does with a top-level call to an old name that a verb covers. */
export type OldCall =
  | { run: true; note: string }
  | {
      run: false;
      message: string;
      suggested_call?: { verb: string; args: Record<string, unknown> };
    };

/**
 * Refuse the old call, naming the verb, and the same call in verb form when it converts exactly.
 * A value whose verb isn't written yet (old-values.ts, `later`) still runs: refusing it would
 * leave nothing to call.
 */
export function oldCall(
  name: string,
  args: Record<string, unknown>,
  properties: Record<string, { enum?: unknown[] }> | undefined
): OldCall {
  const home = oldValueHome(name, args, discriminatorOf(name, properties));
  if (home && 'later' in home) {
    return { run: true, note: `${name} still runs here: ${home.note}` };
  }
  if (home && 'retired' in home) {
    const field = discriminatorOf(name, properties)!;
    return {
      run: false,
      message: `${name} ${field}=${String(args[field])} is gone: ${home.retired} tool_guide lists every verb.`,
    };
  }
  const c = convertCall(name, args);
  if (c.exact) {
    return {
      run: false,
      message: `${renamedMessage(name)} The same call: ${c.verb} ${JSON.stringify(c.args)}.`,
      suggested_call: { verb: c.verb, args: c.args },
    };
  }
  const whole = wholeToolHome(name);
  if (whole && 'retired' in whole) {
    return {
      run: false,
      message: `${renamedMessage(name)} This call has no verb form: ${whole.retired}`,
    };
  }
  return { run: false, message: renamedMessage(name) };
}

/**
 * `text` with every refused old name replaced by its verb. A module's tool text written for the
 * tools surface ("call ps_plan_edit with ...") would otherwise send the AI to a name the verbs
 * surface refuses. Names that stay callable (escape hatches, hint-only) are left as they are.
 */
export function rewriteLegacyNames(text: string): string {
  map ??= build();
  if (!refusedPattern) {
    const names = [...map.keys()]
      .filter((n) => coveringVerb(n))
      .sort((a, b) => b.length - a.length);
    refusedPattern = new RegExp(String.raw`\b(${names.join('|')})\b`, 'g');
  }
  return text.replace(refusedPattern, (name) => coveringVerb(name) ?? name);
}

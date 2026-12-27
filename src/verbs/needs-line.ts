/**
 * The line of a served description that says which field each action can't go without, written from
 * the rules a call is held to (needs/), so the two never differ. An action whose own words name the
 * field already is left out.
 */
import { guidePointer } from './guide-text.js';
import { NEEDS } from './needs/index.js';
import type { VerbSpec } from './types.js';

const names = (text: string, field: string): boolean => new RegExp(`\\b${field}\\b`).test(text);

const listed = (words: readonly string[], last: string): string =>
  words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${last} ${words.at(-1)}`;

/** What `op` needs, each as the fields of which one is enough. */
function needed(verb: VerbSpec, op: VerbSpec['ops'][number]): string[][] {
  const properties = verb.input.properties ?? {};
  const out: string[][] = (op.requires ?? []).map((f) => [f]);
  for (const rule of NEEDS[verb.name]?.rules ?? []) {
    if (rule.fix.do !== 'ask' || rule.editors || rule.accepted) continue;
    if (rule.ops && !rule.ops.includes(op.name)) continue;
    if (rule.kind === 'needs' && !out.some((o) => o.includes(rule.field))) out.push([rule.field]);
    if (rule.kind === 'some_of') out.push(rule.fields.filter((f) => f in properties));
  }
  return out.filter((o) => o.length > 0 && o.every((f) => f in properties));
}

/** "Needs: radius_px for gaussian_blur and median; length_px for motion_blur.", over `ops`. */
export function needsLine(verb: VerbSpec, ops: readonly string[]): string | undefined {
  if (!verb.opField) return undefined;
  const lines = verb.description.split('\n');
  const byNeed = new Map<string, string[]>();
  for (const op of verb.ops) {
    if (!ops.includes(op.name)) continue;
    const said = lines.find((l) => l.startsWith(`- ${op.name}:`)) ?? '';
    for (const fields of needed(verb, op)) {
      if (fields.some((f) => names(said, f))) continue;
      const need = listed(fields, 'or');
      byNeed.set(need, [...(byNeed.get(need) ?? []), op.name]);
    }
  }
  if (!byNeed.size) return undefined;
  // Fields the same actions need are said together.
  const byOps = new Map<string, string[]>();
  for (const [need, of] of byNeed) {
    const whose = of.length === ops.length ? '' : ` for ${listed(of, 'and')}`;
    byOps.set(whose, [...(byOps.get(whose) ?? []), need]);
  }
  const parts = [...byOps].map(([whose, needs]) => listed(needs, 'and') + whose);
  return `Needs: ${parts.join('; ')}.`;
}

/** The verb's description with that line before its example or its pointer to the guide. */
export function withNeeds(verb: VerbSpec, ops: readonly string[]): string {
  const line = needsLine(verb, ops);
  if (!line) return verb.description;
  const lines = verb.description.split('\n');
  const at = lines.findIndex(
    (l) => l.startsWith('Example:') || l === guidePointer(verb.name).trim()
  );
  lines.splice(at < 0 ? lines.length : at, 0, line);
  return lines.join('\n');
}

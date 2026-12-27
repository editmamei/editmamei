/*
 * Writes docs/old-tool-names.md: every 1.x tool name, and what replaced it, for people and AI
 * updating saved prompts, skills and scripts. Built from the verb tables in src/verbs/, never
 * hand-kept. tests/integration/old-tool-names-doc.test.ts fails when the file and the code
 * disagree. Run with `npm run docs:old-tool-names`.
 *
 * Only names that shipped (tier community or pro) are listed: nobody's files use the others.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SHIPPED_BEFORE_RETIRING, TOOL_TIERS } from '../src/core/tool-tiers.ts';
import { CORE_VERBS, ESCAPE_HATCHES, RENAMED_TOOLS } from '../src/verbs/catalog.ts';
import { convertCall } from '../src/verbs/convert.ts';
import { coveringVerb, legacyNames, legacyToVerb } from '../src/verbs/legacy.ts';
import { OLD_FIELDS, OLD_VALUES, type OldValueHome } from '../src/verbs/old-values.ts';

export const OLD_TOOL_NAMES_DOC = fileURLToPath(
  new URL('../docs/old-tool-names.md', import.meta.url)
);

// A renamed tool's old name shipped with the tier its new name has; a retired one with its own.
const tierOf = (tool: string) =>
  SHIPPED_BEFORE_RETIRING[tool] ?? TOOL_TIERS[RENAMED_TOOLS[tool] ?? tool];
const shipped = (tool: string) => tierOf(tool) === 'community' || tierOf(tool) === 'pro';
const byName = (a: string, b: string) => a.localeCompare(b, 'en');
const code = (s: string) => `\`${s}\``;
const cell = (s: string) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const opFieldOf = new Map(CORE_VERBS.map((v) => [v.name, v.opField]));

function table(head: string[], rows: string[][]): string {
  if (!rows.length) return '_None._';
  const line = (r: string[]) => `| ${r.map(cell).join(' | ')} |`;
  return [line(head), line(head.map(() => '---')), ...rows.map(line)].join('\n');
}

/** `<tool>.<field>=<value>` or `<tool>.*` into its parts. */
function splitValueKey(key: string) {
  const dot = key.indexOf('.');
  const tool = key.slice(0, dot);
  const rest = key.slice(dot + 1);
  if (rest === '*') return { tool, field: undefined, value: undefined };
  const eq = rest.indexOf('=');
  return { tool, field: rest.slice(0, eq), value: rest.slice(eq + 1) };
}

/** The 2.0 call an empty old call becomes, when it converts exactly: its fixed string fields. */
function fixedCall(tool: string, verb: string): string {
  const c = convertCall(tool, {});
  if (!c.exact || c.verb !== verb) return code(verb);
  const fixed = Object.entries(c.args)
    .filter(([, v]) => typeof v === 'string')
    .map(([k, v]) => `${k}=${String(v)}`);
  return code([verb, ...fixed].join(' '));
}

function toolRows(): string[][] {
  return legacyNames()
    .filter((n) => shipped(n) && coveringVerb(n))
    .sort(byName)
    .map((n) => [code(n), fixedCall(n, coveringVerb(n)!)]);
}

function valueEntries() {
  return Object.entries(OLD_VALUES)
    .map(([key, home]) => ({ key, home, ...splitValueKey(key) }))
    .filter((e) => shipped(e.tool))
    .sort((a, b) => byName(a.key, b.key));
}

function movedValueRows(): string[][] {
  const rows: string[][] = [];
  for (const e of valueEntries()) {
    if (!('verb' in e.home) || e.field === undefined) continue;
    const opField = opFieldOf.get(e.home.verb);
    // A verb with one op takes the old value as an ordinary field: nothing moved.
    if (!opField || e.home.op === 'default') continue;
    if (opField === e.field && e.home.op === e.value && legacyToVerb(e.tool) === e.home.verb) {
      continue;
    }
    rows.push([
      code(`${e.tool} ${e.field}=${e.value}`),
      code(`${e.home.verb} ${opField}=${e.home.op}`),
    ]);
  }
  return rows;
}

function oldCallLabel(e: { tool: string; field?: string; value?: string }): string {
  return e.field === undefined
    ? `${code(e.tool)}, any call the 2.0 tool can't take`
    : code(`${e.tool} ${e.field}=${e.value}`);
}

function movedFieldRows(): string[][] {
  return Object.entries(OLD_FIELDS)
    .filter(([key, home]) => {
      const [tool, field] = key.split('.');
      if (!shipped(tool) || !('verb' in home)) return false;
      // Same field name on the tool that replaced it: nothing to move.
      return !(home.field === field && home.verb === legacyToVerb(tool) && !home.note);
    })
    .sort(([a], [b]) => byName(a, b))
    .map(([key, home]) => {
      const [tool, field] = key.split('.');
      const h = home as { verb: string; field: string; note?: string };
      return [code(`${tool} ${field}`), code(`${h.verb} ${h.field}`), h.note ?? ''];
    });
}

function removedRows(): string[][] {
  const rows: string[][] = [];
  for (const e of valueEntries()) {
    if ('retired' in e.home) rows.push([oldCallLabel(e), e.home.retired]);
  }
  for (const [key, home] of Object.entries(OLD_FIELDS).sort(([a], [b]) => byName(a, b))) {
    const [tool, field] = key.split('.');
    if (shipped(tool) && 'retired' in home) rows.push([code(`${tool} ${field}`), home.retired]);
  }
  return rows;
}

function notYetRows(): string[][] {
  const rows: string[][] = [];
  for (const e of valueEntries()) {
    const home: OldValueHome = e.home;
    if ('later' in home) rows.push([oldCallLabel(e), code(home.later), home.note]);
  }
  return rows;
}

function ownNames(): string {
  const kept = [
    ...ESCAPE_HATCHES.filter(shipped),
    ...legacyNames().filter((n) => shipped(n) && !coveringVerb(n)),
  ].sort(byName);
  return kept.map((n) => `- ${code(n)}`).join('\n') || '_None._';
}

export function renderOldToolNamesDoc(): string {
  return `# Old tool names

Editmamei 2.0 has one set of tools for every editor. The 1.x names that start with \`ps_\` or
\`gimp_\` are gone, except the few kept at the end of this page. A call to an old name is refused,
and the error names the tool that replaced it. When the call converts exactly, the error also
gives the same call in the new form.

Use this page to update saved prompts, skills and scripts. To list the old names your own files
still use, run \`editmamei migrate --scan <file or folder>\`. Step lists in \`run_steps\` and
saved looks still accept old names.

Generated from the tool tables in \`src/verbs/\`. A test keeps the two identical.

## What changed in every call

- A tool that works on a document takes \`document\`, an id tagged with its editor, such as
  \`"ps:1234"\` or \`"gimp:3"\`. \`open_photo\` and \`inspect\` return these ids. GIMP's \`image\`
  field is now \`document\`.
- Each call names its document and its layer. Nothing switches the active document or the
  selected layer first.
- \`tool_guide tool=<name>\` shows a tool's fields, and \`tool_guide\` alone lists every tool.

## Tools

The 2.0 tool for each old name. Where the old tool was one fixed job, the 2.0 call shows the
option that does it.

${table(['Old name', '2.0 call'], toolRows())}

## Ops, modes and types that moved

An op, mode or type keeps its name in the 2.0 tool unless it is listed here. The field that holds
it may have a new name: \`tool_guide\` shows it.

${table(['Old call', '2.0 call'], movedValueRows())}

## Fields that moved

A field keeps its name in the 2.0 tool unless it is listed here or below.

${table(['Old field', '2.0 field', 'How'], movedFieldRows())}

## Removed

${table(['Old call or field', 'Why, and what to use'], removedRows())}

## Not in a 2.0 tool yet

These still run under the old name.

${table(['Old call', 'Goes to', 'What is missing'], notYetRows())}

## Kept under their own names

${ownNames()}
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(OLD_TOOL_NAMES_DOC, renderOldToolNamesDoc());
}

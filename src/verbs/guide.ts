/**
 * Guided verbs (decision 97): a verb with a `guide` is served lean. Its description says when to
 * pick it, and each field in its schema shows one short line. `tool_guide` gives the rest from the
 * same spec: every field's full text, which editors run each op, an example call per op, sample
 * results, notes, and the old tool names it replaced. Nothing is written twice, so the guide can't
 * drift from what the verb accepts.
 */
import { namesReplacedBy, legacyToVerb } from './legacy.js';
import { listsOpFields, opsTaking } from './define.js';
import { guidePointer, leadSentences, takersIn } from './guide-text.js';
export * from './guide-text.js';
import type { Schema } from './schema-check.js';
import { labelOf } from './editors.js';
import type { EditorId, VerbSpec } from './types.js';

/** A schema with every description, at any depth, cut to its first sentence. */
function shortenDeep(s: Schema, top?: string): Schema {
  const out: Record<string, unknown> = { ...s };
  if (typeof s.description === 'string') out.description = top ?? leadSentences(s.description);
  if (s.properties) {
    out.properties = Object.fromEntries(
      Object.entries(s.properties).map(([k, v]) => [k, shortenDeep(v)])
    );
  }
  if (s.items) out.items = shortenDeep(s.items);
  if (s.oneOf) out.oneOf = s.oneOf.map((x) => shortenDeep(x));
  return out as Schema;
}

/** A field's line, which the list of actions it starts with takes no room from. */
function shortLine(text: string, ops: readonly string[]): string {
  const takers = takersIn(text, ops);
  const lead = takers.length ? `${takers.join(', ')}: ` : '';
  return lead + leadSentences(text.slice(lead.length));
}

/** The properties as served: a guided verb's descriptions cut to one short line each. */
export function servedProperties(
  verb: Pick<VerbSpec, 'guide'> & { ops?: readonly { name: string }[] },
  properties: Record<string, unknown>
): Record<string, unknown> {
  if (!verb.guide) return properties;
  const ops = (verb.ops ?? []).map((o) => o.name);
  return Object.fromEntries(
    Object.entries(properties).map(([k, v]) => {
      const text = (v as Schema).description;
      const short =
        verb.guide?.short?.[k] ?? (typeof text === 'string' ? shortLine(text, ops) : undefined);
      return [k, shortenDeep(v as Schema, short)];
    })
  );
}

/** One field's line in the guide: type, range or values, and its full text. */
function fieldLine(name: string, s: Schema): string {
  const bits: string[] = [];
  const type = [s.type ?? []].flat().join(' or ');
  if (type) bits.push(type);
  if (s.enum) bits.push(`one of ${s.enum.map((v) => JSON.stringify(v)).join(', ')}`);
  if (s.minimum !== undefined || s.maximum !== undefined) {
    bits.push(`${s.minimum ?? '…'} to ${s.maximum ?? '…'}`);
  }
  const head = `- \`${name}\`${bits.length ? ` (${bits.join('; ')})` : ''}`;
  const desc = typeof s.description === 'string' ? s.description : '';
  let line = desc ? `${head}: ${desc}` : head;
  const props = Object.entries(s.properties ?? s.items?.properties ?? {});
  for (const [k, sub] of props) line += `\n  ${fieldLine(k, sub).replace(/\n/g, '\n  ')}`;
  return line;
}

export interface GuideContext {
  /** The editors that run `op` of `verb` in this session. */
  editorsFor(verb: string, op: string): EditorId[];
  /** Old tool names not to list: the tools behind ops this edition leaves out. */
  hidden?: ReadonlySet<string>;
  /** False on a host's surface, which never had per-editor names: list none of them. */
  oldNames?: boolean;
  /** The name to show for an editor: a host's own editors carry their own labels. */
  label?: (editor: EditorId) => string;
}

/** The guide for one verb (or one of its ops), as markdown and as structured content. */
export function renderGuide(
  verb: VerbSpec,
  ctx: GuideContext,
  only?: string
): { text: string; structured: Record<string, unknown> } {
  const props = (verb.input.properties ?? {}) as Record<string, Schema>;
  const ops = only ? verb.ops.filter((o) => o.name === only) : verb.ops;
  const lines: string[] = [
    `# ${verb.name}: ${verb.title}`,
    '',
    verb.description.replace(guidePointer(verb.name), '').trim(),
  ];
  for (const n of verb.guide?.notes ?? []) lines.push('', n);

  const opsOut: Record<string, unknown>[] = [];
  for (const o of ops) {
    // A verb whose ops don't list their own fields takes every field on every op.
    const fields =
      verb.opField && listsOpFields(verb)
        ? Object.keys(props).filter(
            (f) => f !== verb.opField && opsTaking(verb, f).some((x) => x.name === o.name)
          )
        : Object.keys(props).filter((f) => f !== verb.opField);
    const editors = ctx.editorsFor(verb.name, o.name);
    const own = verb.guide?.ops?.[o.name];
    lines.push('', verb.opField ? `## ${verb.opField}=${o.name}` : '## Fields');
    if (o.summary) lines.push(o.summary);
    lines.push(
      `Runs in: ${editors.length ? editors.map((e) => (ctx.label ?? labelOf)(e)).join(', ') : 'no editor connected now'}${o.tier === 'pro' ? ' (Pro)' : ''}${o.native ? '; one editor’s own op' : ''}.`
    );
    if (o.requires?.length) lines.push(`Needs: ${o.requires.join(', ')}.`);
    for (const f of fields) lines.push(fieldLine(f, props[f]));
    for (const n of own?.notes ?? []) lines.push('', n);
    if (o.example) lines.push('', `Example: ${JSON.stringify(o.example)}`);
    if (own?.result) lines.push(`Sample result: ${JSON.stringify(own.result)}`);
    opsOut.push({
      op: o.name,
      ...(o.summary ? { summary: o.summary } : {}),
      editors,
      ...(o.requires?.length ? { requires: o.requires } : {}),
      fields,
      ...(o.example ? { example: o.example } : {}),
      ...(own?.result ? { sample_result: own.result } : {}),
    });
  }
  if (!only && ops.length === 0) {
    for (const [f, s] of Object.entries(props)) lines.push(fieldLine(f, s));
  }
  const was =
    ctx.oldNames === false ? [] : namesReplacedBy(verb.name).filter((n) => !ctx.hidden?.has(n));
  if (was.length) lines.push('', `Replaces the old tools: ${was.join(', ')}.`);
  return {
    text: lines.join('\n'),
    structured: {
      tool: verb.name,
      ...(verb.opField ? { op_field: verb.opField } : {}),
      ops: opsOut,
      ...(was.length ? { replaces: was } : {}),
    },
  };
}

/** A served tool that isn't a verb. */
export interface PlainTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: { properties?: Record<string, unknown>; required?: string[] };
}

/** The guide for a served tool that isn't a verb: its own description and every field. */
export function renderToolGuide(tool: PlainTool): {
  text: string;
  structured: Record<string, unknown>;
} {
  const props = (tool.inputSchema.properties ?? {}) as Record<string, Schema>;
  const required = tool.inputSchema.required ?? [];
  const lines = [`# ${tool.name}${tool.title ? `: ${tool.title}` : ''}`];
  if (tool.description) lines.push('', tool.description.trim());
  const fields = Object.keys(props);
  lines.push('', '## Fields');
  if (!fields.length) lines.push('None.');
  for (const f of fields) {
    const line = fieldLine(f, props[f]);
    lines.push(required.includes(f) ? line.replace(/^- `[^`]+`/, '$& (required)') : line);
  }
  return {
    text: lines.join('\n'),
    structured: { tool: tool.name, fields, required },
  };
}

export interface GuideMatch {
  tool: string;
  op?: string;
  why: string;
}

const STOP = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'of',
  'to',
  'in',
  'on',
  'for',
  'with',
  'my',
  'it',
  'its',
  'this',
  'that',
  'from',
  'by',
  'make',
  'how',
]);

/** A word cut to its stem, so "soften" finds "soft" and "blurring" finds "blur". */
function stem(w: string): string {
  const s = w.replace(/(ing|en|ed|es|er|ly|s)$/, '');
  return s.length >= 4 ? s : w;
}

/**
 * The verbs and ops a query points at: an old tool name finds the verb that replaced it, alone;
 * words find verbs and ops by name, title, op lines, description and field names. Best first, at
 * most 10, and none far below the best. `oldNames: false` (a host's surface, which never had
 * per-editor names) neither reads nor names them.
 */
export function searchGuides(
  verbs: Iterable<VerbSpec>,
  query: string,
  { oldNames = true }: { oldNames?: boolean } = {}
): GuideMatch[] {
  const q = query.trim().toLowerCase();
  const all = [...verbs];
  const old = oldNames ? legacyToVerb(q) : undefined;
  if (old && all.some((v) => v.name === old)) return [{ tool: old, why: `${q} is now ${old}` }];
  const raw = q.split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));
  const words = raw.map(stem);
  if (!words.length) return [];
  const out: (GuideMatch & { score: number })[] = [];
  const has = (text: string | undefined, w: string) => !!text && text.toLowerCase().includes(w);
  for (const v of all) {
    let score = 0;
    const name = v.name.toLowerCase();
    for (const w of words) {
      if (name === w) score += 20;
      else if (name.includes(w)) score += 8;
      if (has(v.title, w)) score += 4;
      if (has(v.description, w)) score += 1;
      if (Object.keys(v.input.properties ?? {}).some((k) => k.includes(w))) score += 2;
    }
    // An op named by the whole query ("gaussian blur") beats one named by a single word, which
    // beats one whose line mentions the words.
    const joined = raw.join('_');
    const whole = v.ops.find((o) => o.name.toLowerCase() === joined);
    const named = v.ops.find((o) => words.some((w) => o.name.toLowerCase() === w));
    let op = whole ?? named;
    if (whole && raw.length > 1) score += 20;
    else if (named) score += 10;
    else {
      let best = 0;
      for (const o of v.ops) {
        const n = words.filter((w) => has(o.name, w) || has(o.summary, w)).length;
        if (n > best) [best, op] = [n, o];
      }
      score += 3 * best;
    }
    if (oldNames && namesReplacedBy(v.name).some((n) => words.some((w) => n.includes(w)))) {
      score += 3;
    }
    if (score > 0) {
      out.push({
        tool: v.name,
        ...(op && v.opField ? { op: op.name } : {}),
        why: v.title,
        score,
      });
    }
  }
  out.sort((a, b) => b.score - a.score);
  const floor = (out[0]?.score ?? 0) / 4;
  return out
    .filter((m) => m.score >= floor)
    .slice(0, 10)
    .map(({ score: _s, ...m }) => m);
}

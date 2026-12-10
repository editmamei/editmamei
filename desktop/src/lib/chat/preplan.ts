// Mindset planning for Editmamei AI. The planning tools take an `op` with different fields per op, and the open models
// behind Editmamei AI loop on them. So for Editmamei AI the chat hides them and offers one plain tool instead: the model
// only decides whether an edit should be planned, and the app finds the mindset and makes the plan itself.
import { outcomeFromResult, type Outcome } from './results';
import type { ToolSpec } from './types';
import { MINDSET_VERBS } from './verbs';

export const MINDSET_TOOL = 'plan_with_mindset';

/** The planning tools the model doesn't see while the app plans for it. */
export const HIDDEN_FOR_APP_PLANNING = new Set(['ps_plan_edit', 'ps_my_mindset', 'gimp_plan_edit', 'gimp_my_mindset', ...MINDSET_VERBS]);

/** The planning verb of the engine's verb surface: it routes to an editor itself. */
export const PLAN_VERB = 'plan_edit';

const DEFAULT_MINDSET = { mindset: 'family_photographer', name: 'The Family Photographer' };

/**
 * The planning tool: the plan_edit verb when the engine has verbs, else that of the editor the engine drives, or null
 * when it has none (no Pro module). Photoshop only when ps_ping is there, the rule the tool lists use: a GIMP-only
 * engine can still register a few ps_ tools.
 */
export function plannerOf(has: (name: string) => boolean): string | null {
  if (has(PLAN_VERB)) return PLAN_VERB;
  if (has('ps_ping')) return has('ps_plan_edit') ? 'ps_plan_edit' : null;
  return has('gimp_plan_edit') ? 'gimp_plan_edit' : null;
}

export const MINDSET_TOOL_SPEC: ToolSpec = {
  name: MINDSET_TOOL,
  description:
    "Plan an open-ended photo edit with a mindset: a professional editor's way of working. Call it once, before " +
    'editing, when the user asks to improve or edit a photo without saying how. Pass their own words. It picks the ' +
    'mindset that fits and returns its plan for the open photo: follow that plan. Not for a change the user spelled ' +
    'out, and not for posters or layouts.',
  inputSchema: {
    type: 'object',
    properties: {
      request: { type: 'string', description: "The user's own words about the edit, in English." },
      sees: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional: what you see in the photo, a few words each.'
      },
      image: {
        type: 'integer',
        description:
          'GIMP only, and needed there: the image id, as gimp_overview or the open result shows it. Photoshop plans the active document.'
      }
    },
    required: ['request']
  }
};

/** The same tool on the verb surface: a document (not a GIMP image id) says which photo, when more than one editor has one open. */
const SPEC_PROPS = MINDSET_TOOL_SPEC.inputSchema.properties as Record<string, unknown>;
export const MINDSET_TOOL_SPEC_VERBS: ToolSpec = {
  ...MINDSET_TOOL_SPEC,
  inputSchema: {
    type: 'object',
    properties: {
      request: SPEC_PROPS.request,
      sees: SPEC_PROPS.sees,
      document: {
        type: 'string',
        description: 'Optional: the id of the photo to plan, as inspect with what=documents lists it (like "ps:1234"). Leave out when only one is open.'
      }
    },
    required: ['request']
  }
};

/** The line the system prompt gets when the tool is offered. */
export const MINDSET_PROMPT =
  `For an open-ended photo edit that doesn't say how ("make it better", "edit this photo"), call ${MINDSET_TOOL} ` +
  'first with the user\'s words, follow the plan it returns, and say in one line which mindset you used. For a ' +
  "specific change, or anything that isn't a photo edit, do exactly what was asked.";

type Raw = { content?: unknown; structuredContent?: unknown; isError?: boolean };
type Call = (name: string, args: Record<string, unknown>) => Promise<Raw>;

interface Pick {
  mindset: string;
  name: string;
  style?: string;
  job?: string;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** The first suggestion of a find answer (its structured content), or undefined. */
export function firstSuggestion(structured: unknown): Pick | undefined {
  if (!structured || typeof structured !== 'object') return undefined;
  const s = structured as { suggestions?: unknown; job?: unknown };
  const first = Array.isArray(s.suggestions) ? (s.suggestions[0] as Record<string, unknown> | undefined) : undefined;
  const mindset = str(first?.mindset);
  if (!first || !mindset) return undefined;
  return { mindset, name: str(first.name) ?? mindset, style: str(first.style), job: str(first.job) ?? str(s.job) };
}

/** Runs the app-side tool: find the mindset for the user's words, then plan the open photo with it. */
export async function planWithMindset(args: Record<string, unknown>, planner: string, call: Call): Promise<Outcome> {
  const request = str(args.request)?.slice(0, 300);
  if (!request) {
    return { text: '"request" is needed: the user\'s own words about the edit.', images: [], isError: true };
  }
  // GIMP has no active image: the plan needs the one to edit, checked before anything runs.
  const verb = planner === PLAN_VERB;
  const gimp = planner.startsWith('gimp_');
  const document = verb && str(args.document) ? str(args.document)!.slice(0, 80) : undefined;
  const image = Number.isInteger(args.image) && (args.image as number) > 0 ? (args.image as number) : undefined;
  if (gimp && image === undefined) {
    return {
      text: '"image" is needed in GIMP: the id of the image to plan, as gimp_overview or the open result shows it.',
      images: [],
      isError: true
    };
  }
  const findArgs: Record<string, unknown> = { op: 'find', request, count: 2 };
  if (Array.isArray(args.sees)) {
    const sees = args.sees.flatMap((v) => (str(v) ? [str(v)!.slice(0, 40)] : [])).slice(0, 6);
    if (sees.length) findArgs.sees = sees;
  }
  const found = await call(planner, findArgs);
  if (found.isError) return outcomeFromResult(found);
  const pick = firstSuggestion(found.structuredContent) ?? DEFAULT_MINDSET;

  const planArgs: Record<string, unknown> = { op: 'plan', mindset: pick.mindset };
  if (gimp) planArgs.image = image;
  if (document) planArgs.document = document;
  if ('style' in pick && pick.style) planArgs.style = pick.style;
  if ('job' in pick && pick.job) planArgs.job = pick.job;
  const raw = await call(planner, planArgs);
  const plan = outcomeFromResult(raw);
  if (plan.isError) return plan;
  // The whole plan, not the usual cut at MAX_RESULT_TEXT: its later stages (color, sharpening with the settings each
  // filter needs) are the part the model follows last, and a cut plan left it guessing (spike, 12-03).
  const text = fullText(raw) || plan.text;
  return {
    ...plan,
    text: `Mindset: ${pick.name} (${pick.mindset}). Follow this plan for what the user asked.\n\n${text}`
  };
}

/** Most plan text passed on; real plans run about 10 to 15 thousand characters. */
export const MAX_PLAN_TEXT = 40_000;

/** A result's text parts joined, cut only at MAX_PLAN_TEXT. */
function fullText(raw: Raw): string {
  const content = Array.isArray(raw.content) ? (raw.content as Record<string, unknown>[]) : [];
  const text = content
    .map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n');
  return text.length > MAX_PLAN_TEXT ? text.slice(0, MAX_PLAN_TEXT) + '\n[truncated]' : text;
}

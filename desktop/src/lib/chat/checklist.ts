// The checklist of an edit in the chat: before the first change the model writes down what the person asked for, and at the
// end the engine checks each point. The engine keeps the list and does the checking (plan_edit); these are two small tools
// for it, the same on every plan and for every model, and the field the planning tools get for a request that is left open.
import { outcomeFromResult, type Outcome } from './results';
import { fullText, isEmpty, PLAN_VERB, type Call } from './preplan';
import type { ToolInfo, ToolSpec } from './types';

export const LIST_TOOL = 'edit_checklist';
export const CHECK_TOOL = 'check_edit';

type Schema = Record<string, unknown>;

/** The engine's own schema of a checklist, or null when this engine keeps none. */
export function engineList(tools: readonly Pick<ToolInfo, 'name' | 'inputSchema'>[]): Schema | null {
  const props = tools.find((t) => t.name === PLAN_VERB)?.inputSchema.properties as Record<string, Schema> | undefined;
  return props?.checklist ?? null;
}

/** The list as the chat's tools ask for it. `check` is required too: some models fill in only what a tool requires. */
function points(list: Schema): Schema {
  const items = (list.items ?? {}) as Schema;
  return {
    ...list,
    description: 'What the user asked for, one point each, also when it is only one. Nothing they did not ask for.',
    items: { ...items, required: ['goal', 'check'] }
  };
}

const DOCUMENTS: Schema = {
  type: 'array',
  items: { type: 'string' },
  maxItems: 4,
  description: 'Optional: the ids of the photos, like "ps:1234". Name several when they get the same edit. Leave out when only one is open.'
};

export const listSpec = (list: Schema): ToolSpec => ({
  name: LIST_TOOL,
  description:
    'Write down what the user asked for, before the first change to a photo or a design, also a small one. Call it when they said ' +
    `what to change; then make exactly those changes. ${CHECK_TOOL} and every save check the points. Changes nothing itself.`,
  inputSchema: { type: 'object', properties: { points: points(list), documents: DOCUMENTS }, required: ['points'] }
});

export const CHECK_SPEC: ToolSpec = {
  name: CHECK_TOOL,
  description:
    'Check the finished edit: which points of the checklist are met, and what the edit damaged (a color cast, washed-out whites, gray ' +
    'blacks). Call it when the changes are made, before you say you are done. Changes nothing itself.',
  inputSchema: { type: 'object', properties: { documents: DOCUMENTS }, required: [] }
};

/** A planning tool that takes the list with the plan. */
export const withList = (spec: ToolSpec, list: Schema): ToolSpec => ({
  ...spec,
  inputSchema: {
    ...spec.inputSchema,
    properties: { ...(spec.inputSchema.properties as Schema), checklist: points(list) },
    required: [...((spec.inputSchema.required as string[] | undefined) ?? []), 'checklist']
  }
});

/** The part of the system prompt about it. `planner`: the tool that plans a request that is left open, if there is one. */
export function checklistPrompt(planner: string | null): string {
  return [
    'Every edit of a photo or a design starts with a checklist and ends with a check, also a small one:',
    `- Before the first change, write down what the user asked for, one point each, and nothing they did not ask for. When they said what to change, call ${LIST_TOOL} and make exactly those changes.` +
      (planner ? ` When they left it open, or want a new design, call ${planner} with the points as its checklist instead.` : ''),
    `- When the changes are made, call ${CHECK_TOOL} before you say you are done. Fix what it finds and check once more; if something is still open then, say so plainly.`,
    planner === PLAN_VERB
      ? ''
      : `- Where a tool result says plan_edit with checklist, call ${LIST_TOOL}; where it says op=review, call ${CHECK_TOOL}.`,
    '- A question, or work on no photo or design, needs neither.'
  ]
    .filter(Boolean)
    .join('\n');
}

/** A list of ids, also when it came as text. */
function idsIn(given: unknown): unknown[] {
  if (typeof given !== 'string') return Array.isArray(given) ? given : [given];
  try {
    const list: unknown = JSON.parse(given);
    return Array.isArray(list) ? list : [given];
  } catch {
    return given.split(',');
  }
}

/**
 * The photos a call to one of the two tools names: none, the one, or several. Undefined when one is no id: left out, the
 * call would be about another photo.
 */
export function photosOf(args: Record<string, unknown>): Record<string, unknown> | undefined {
  const given = isEmpty(args.documents) ? args.document : args.documents;
  const ids = (isEmpty(given) ? [] : idsIn(given)).map((v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : v)).filter((v) => !isEmpty(v));
  if (!ids.every((v) => typeof v === 'string')) return undefined;
  if (!ids.length) return {};
  return ids.length === 1 ? { document: ids[0] } : { documents: ids };
}

const NO_IDS: Outcome = { text: '"documents" is a list of the ids of the photos, like ["ps:1234"]. Nothing was done.', images: [], isError: true };

const whole = (raw: Awaited<ReturnType<Call>>): Outcome => {
  const out = outcomeFromResult(raw);
  return out.isError ? out : { ...out, text: fullText(raw) || out.text };
};

/** Hands the list in. */
export async function keepList(args: Record<string, unknown>, call: Call): Promise<Outcome> {
  const list = isEmpty(args.points) ? args.checklist : args.points;
  if (isEmpty(list)) {
    return { text: '"points" is needed: one point for each thing the user asked for, with its goal and how to check it.', images: [], isError: true };
  }
  const photos = photosOf(args);
  return photos ? whole(await call(PLAN_VERB, { op: 'plan', checklist: list, ...photos })) : NO_IDS;
}

/** Checks the edit against the list. */
export async function checkEdit(args: Record<string, unknown>, call: Call): Promise<Outcome> {
  const photos = photosOf(args);
  return photos ? whole(await call(PLAN_VERB, { op: 'review', ...photos })) : NO_IDS;
}

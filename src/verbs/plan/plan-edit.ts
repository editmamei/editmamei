/**
 * plan_edit, with its checklist: the list is kept and checked by the engine for everyone, and what
 * is left of the call goes on to a mindset, or to the general plan where there is none.
 */
import type { ToolResult } from '../../core/tool-registry.js';
import { CORE_VERBS } from '../catalog.js';
import { checkVerbArgs } from '../check-args.js';
import type { Args } from '../correct/work.js';
import { without } from '../correct/work.js';
import { errorResult, type VerbEngine } from '../engine.js';
import { PLAN_EDIT_INPUT, plansDesign } from '../pro-schemas.js';
import { VerbError } from '../types.js';
import { pointsSent, readChecklist, type Point } from './checklist.js';
import type { Checked } from './desk.js';

const SPEC = CORE_VERBS.find((v) => v.name === 'plan_edit')!;
const given = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

/** `one` with the text, pictures and fields of `more` after its own. */
function joined(one: ToolResult, more: ToolResult): ToolResult {
  const warnings = [one, more]
    .map((r) => r.structuredContent?.warning)
    .filter((w) => typeof w === 'string');
  return {
    ...one,
    content: [...(one.content ?? []), ...(more.content ?? [])],
    structuredContent: {
      ...more.structuredContent,
      ...one.structuredContent,
      ...(warnings.length > 1 ? { warning: warnings.join(' ') } : {}),
    },
  };
}

/** Several documents, also when they came as text. */
export function documentsIn(v: unknown): unknown {
  if (typeof v !== 'string' || !v.trim()) return v;
  try {
    const list: unknown = JSON.parse(v);
    return Array.isArray(list) ? list : [list];
  } catch {
    return v.split(',').map((d) => d.trim());
  }
}

/**
 * Whether a list with a job, and no mindset, leaves nothing to choose: each point can be measured.
 * The rules of a job come with a mindset, so what is left to say of one is what every mindset suits.
 */
const saysItAll = (job: unknown, points: readonly Point[]): boolean =>
  PHOTO_JOBS.includes(job) && points.length > 0 && points.every((p) => p.check !== 'look');
const JOBS = (PLAN_EDIT_INPUT.properties?.job as { enum?: unknown[] } | undefined)?.enum ?? [];
const PHOTO_JOBS = JOBS.filter((j) => j !== 'design');
const WITH_A_LOOK =
  'Only if the person also wants a look that suits the job: plan_edit op=plan with job, without checklist, lists the mindsets.';

/** Runs the call. `plan`: what plans and reviews without the list. */
export async function planEdit(
  engine: VerbEngine,
  sent: Args,
  plan: (rest: Args) => Promise<ToolResult>
): Promise<ToolResult> {
  const { plans } = engine;
  // Read before anything is awaited: the host's current conversation may change meanwhile.
  const by = plans.by();
  const listed = given(sent.checklist);
  const op = given(sent.op) ? sent.op : listed ? 'plan' : sent.op;
  try {
    if (!listed && op !== 'review') {
      return await planned(engine, without(sent, ['checklist']), by, plan);
    }
    await engine.looked(sent);
    const points = listed ? readChecklist(sent.checklist) : [];
    const more =
      given(sent.mindset) ||
      given(sent.my_mindset) ||
      (given(sent.job) && !(op === 'plan' && listed && saysItAll(sent.job, points)));
    let list: ToolResult | undefined;
    let args: Args = {
      ...sent,
      ...(given(sent.documents) ? { documents: documentsIn(sent.documents) } : {}),
    };
    if (op === 'review' || (op === 'plan' && !more)) {
      // A misspelled field would leave the call with another photo than the one that was meant.
      checkVerbArgs(SPEC, op, without(args, ['checklist', 'documents']));
    }
    if (listed) {
      list = await plans.write(args, points, {
        by,
        fresh: plansDesign(args) && !given(args.document),
        left: pointsSent(args.checklist).length - points.length,
        planned: more,
      });
      args = without(args, ['checklist', ...(op === 'plan' ? ['documents'] : [])]);
    }
    if (op !== 'review') {
      // The list says it all where nothing else is asked for.
      if (op === 'plan' && !more) {
        const hint: ToolResult = { content: [{ type: 'text', text: WITH_A_LOOK }] };
        return given(sent.job) ? joined(list!, hint) : list!;
      }
      const answer = await planned(engine, { ...args, op }, by, plan);
      return joined(answer, list!);
    }
    const { checked, missed } = await checksOf(engine, args, by);
    const reviewed = await plan(without(args, ['checklist']));
    const besides = missed.length ? notChecked(missed) : { content: [], structuredContent: {} };
    if (!checked.length) {
      return missed.length && !reviewed.isError ? joined(reviewed, besides) : reviewed;
    }
    const check = plans.withChecks(besides, checked);
    // The general critique is for an edit without points of its own.
    const general = reviewed.structuredContent?.needs_pro === true;
    if (general && checked.some((c) => c.report.points.length)) return check;
    if (!reviewed.isError) return joined(reviewed, check);
    // Without a mindset there is no critique to miss.
    if (!checked.some((c) => c.mindset)) return check;
    const failed = without(reviewed.structuredContent ?? {}, ['code', 'message']);
    return joined({ ...reviewed, isError: false, structuredContent: failed }, check);
  } catch (e) {
    if (e instanceof VerbError) return errorResult(e);
    throw e;
  }
}

/** The most documents one review looks at. */
const MOST_REVIEWED = 4;

/** The checks of the documents a review names, or of the one it is about, and what to say of the others. */
async function checksOf(
  { plans }: VerbEngine,
  args: Args,
  by: string | undefined
): Promise<{ checked: Checked[]; missed: string[] }> {
  const named = Array.isArray(args.documents) ? [...new Set<unknown>(args.documents)] : [];
  if (named.length > MOST_REVIEWED) {
    throw new VerbError(
      `documents takes up to ${MOST_REVIEWED} at once. Review the others in another call.`,
      'bad_input',
      { fields: ['documents'] }
    );
  }
  const checked: Checked[] = [];
  const missed: string[] = [];
  for (const document of named.length ? named : [args.document]) {
    const one = without({ ...args, document }, ['documents']);
    const r = await plans.review(one, by).catch(() => ({ instead: 'could not be checked' }));
    // Of several, the picture of each: the places to look at are asked for one photo at a time.
    if ('checked' in r) {
      const c = r.checked;
      checked.push(named.length > 1 ? { ...c, images: c.images.slice(0, 1) } : c);
    } else if (named.length && r.instead) missed.push(`${String(document)} ${r.instead}.`);
  }
  return { checked, missed };
}

function notChecked(missed: readonly string[]): ToolResult {
  const warning = missed.join(' ');
  return { content: [{ type: 'text', text: warning }], structuredContent: { warning } };
}

/** Runs what is left of a call, and remembers a mindset it took on. */
async function planned(
  engine: VerbEngine,
  args: Args,
  by: string | undefined,
  plan: (rest: Args) => Promise<ToolResult>
): Promise<ToolResult> {
  const answer = await plan(args);
  const mindset = answer.structuredContent?.mindset;
  if ((args.op ?? 'plan') === 'plan' && !answer.isError && typeof mindset === 'string') {
    await engine.plans.tookMindset(args, by).catch(() => undefined);
  }
  return answer;
}

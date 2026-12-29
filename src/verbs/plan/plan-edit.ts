/**
 * plan_edit, with its checklist: the list is kept and checked by the engine for everyone, and what
 * is left of the call goes on to a mindset, or to the general plan where there is none.
 */
import type { ToolResult } from '../../core/tool-registry.js';
import { errorResult, type VerbEngine } from '../engine.js';
import { plansDesign } from '../pro-schemas.js';
import { VerbError } from '../types.js';
import type { Args } from '../correct/work.js';
import { without } from '../correct/work.js';
import { readChecklist } from './checklist.js';

const given = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

/** `one` with the text, pictures and fields of `more` after its own. */
function joined(one: ToolResult, more: ToolResult): ToolResult {
  return {
    ...one,
    content: [...(one.content ?? []), ...(more.content ?? [])],
    structuredContent: { ...more.structuredContent, ...one.structuredContent },
  };
}

/** Runs the call. `plan`: what plans and reviews without the list. */
export async function planEdit(
  engine: VerbEngine,
  args: Args,
  plan: (rest: Args) => Promise<ToolResult>
): Promise<ToolResult> {
  const listed = given(args.checklist);
  const op = given(args.op) ? args.op : listed ? 'plan' : args.op;
  try {
    if (op === 'plan') {
      const design = plansDesign(args);
      const mindset = given(args.mindset) || given(args.my_mindset);
      if (listed) await engine.looked(args);
      const points = listed ? readChecklist(args.checklist) : undefined;
      const list =
        points && (await engine.plans.write(args, points, design && !given(args.document)));
      // The list says it all where nothing else is asked for.
      if (list && !mindset && !given(args.job)) return list;
      const rest: Args = { ...without(args, ['checklist', ...(list ? ['documents'] : [])]), op };
      const planned = await plan(rest);
      if (!planned.isError && typeof planned.structuredContent?.mindset === 'string') {
        await engine.plans.tookMindset(args);
      }
      if (!list) return planned;
      return joined(planned, list);
    }
    const several = Array.isArray(args.documents) && args.documents.length > 0;
    if (op !== 'review' || several) return plan(without(args, ['checklist']));
    const checked = await engine.plans.review(args);
    const reviewed = await plan(without(args, ['checklist']));
    if (!checked) return reviewed;
    // The general critique is for an edit without points of its own.
    const general = reviewed.structuredContent?.needs_pro === true;
    const { checklist = [] } = checked.structuredContent?.critic as { checklist?: unknown[] };
    return reviewed.isError || (general && checklist.length) ? checked : joined(reviewed, checked);
  } catch (e) {
    if (e instanceof VerbError) return errorResult(e);
    throw e;
  }
}

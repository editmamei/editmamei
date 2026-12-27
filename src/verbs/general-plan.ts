/**
 * What plan_edit answers where no module supplies its mindsets: not a bare refusal but the general
 * way to a good edit, so the call still helps. It names no mindset and measures nothing itself.
 */
import type { ToolResult } from '../core/tool-registry.js';

const PLAN = [
  'Look first: preview the photo. Name its subject, what is good and must stay, and the one to ' +
    'three things that hold it back.',
  'Measure the start: get_histogram gives the clipped share at 0 and 255, the percentiles and ' +
    'the median. Keep them to compare with.',
  'Decide on two to four changes that serve the subject and the user’s own words, and what to ' +
    'leave alone. A photo that is already good needs little.',
  'Work from large to small: crop and straighten, then the light of the whole photo, then color, ' +
    'then single areas through a selection or mask, then distractions, and sharpening last. ' +
    'Keep each change editable: its own layer, or a live filter in GIMP.',
  'Judge every change in the picture it answers with: is the photo better, or only different? ' +
    'If it is too strong, make it gentler or take it back with history. GIMP has no undo there: ' +
    'keep a history checkpoint before each risky change.',
];

const REVIEW = [
  'Preview the whole photo, then the subject and one busy edge up close with region.',
  'Critique it as someone who did not make the edit. Is the subject what you see first? Do skin, ' +
    'food, sky and whites have a believable color? Are there halos, hard mask edges, smears or ' +
    'repeated texture? Is any change visible as an effect?',
  'Measure: get_histogram against the start. A larger share clipped at 255 means lost light ' +
    'parts; a raised low percentile means gray, hazy blacks. compare op=regions checks two areas ' +
    'that should match.',
  'Fix the worst thing found, by easing off a layer before adding another, and look again. Stop ' +
    'when the next change would not be missed.',
  'Check it against what the user asked, and tell them what you changed and what you left alone.',
];

const PRO =
  'Mindsets, with their own plans and critiques, need Editmamei Pro. No mindset was taken on. ' +
  'This is the general way to a good edit: follow it.';

const listed = (title: string, steps: readonly string[]) =>
  `${title}:\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;

/** The general plan for a call of `op` that needs Pro. */
export function generalPlan(op: unknown, editor?: unknown): ToolResult {
  const reviewing = op === 'review';
  const text = [
    PRO,
    ...(reviewing ? [] : [listed('Plan', PLAN)]),
    listed(reviewing ? 'Review' : 'Before calling it done', REVIEW),
  ].join('\n\n');
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      ...(typeof editor === 'string' ? { editor } : {}),
      mindset: null,
      needs_pro: true,
      note: PRO,
      ...(reviewing ? {} : { plan: PLAN }),
      review: REVIEW,
    },
  };
}

/** A plan_edit result, with the general plan in place of the refusal that it needs Pro. */
export function orGeneralPlan(result: ToolResult, op: unknown): ToolResult {
  const sc = result.structuredContent;
  return result.isError && sc?.code === 'needs_pro' ? generalPlan(op, sc.editor) : result;
}

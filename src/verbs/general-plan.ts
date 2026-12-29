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
    'leave alone. A photo that is already good needs little. Hand them in as the checklist, with ' +
    'what the user asked: plan_edit op=plan checklist.',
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
  'On a page of words and shapes, judge that instead of light and color: every word, number and ' +
    'price as given, nothing cut off or on top of something else, equal margins, easy to read.',
];

/** The same for a page of words and shapes, where a photo's light and color are not the work. */
const DESIGN_PLAN = [
  'List every word it must carry, exactly as the user gave it, and what is read first, second ' +
    'and third. Ask for a missing fact (a date, a price); never invent one. Hand the words in as ' +
    'the checklist: plan_edit op=plan job=design checklist, each with check=words.',
  'Choose before you build: the size it runs at, one or two type families, three or four text ' +
    'sizes, two or three colors, one margin all around, and the edge the text lines up on.',
  'Build the big parts first (background, picture, blocks), then the words from the first read ' +
    'to the last. Keep each part a layer of its own, and the text live.',
  'Edit a photo that goes into it on its own first. In a design that is already in layers, change ' +
    'only what the user named.',
];

const DESIGN_REVIEW = [
  'Preview it small (max_px 400): is it clear in two seconds what this is, and what to do?',
  'Preview each part up close with region: every word, number and price as given, nothing cut ' +
    'off, touching or on top of something else.',
  'Is every line easy to read against what is behind it? Are the margins equal, do things line ' +
    'up, and does equal text have equal size?',
  'Fix the worst thing found and look again. Then tell the user what you made and what they can ' +
    'still change.',
];

const PRO =
  'Mindsets, with their own plans and critiques, need Editmamei Pro. No mindset was taken on. ' +
  'This is the general way to a good result: follow it.';

const listed = (title: string, steps: readonly string[]) =>
  `${title}:\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`;

/** The general plan for a call of `op` that needs Pro; `job` design is a page, not a photo. */
export function generalPlan(op: unknown, editor?: unknown, job?: unknown): ToolResult {
  const design = typeof job === 'string' && job.trim().toLowerCase() === 'design';
  const reviewing = op === 'review';
  const [plan, review] = design ? [DESIGN_PLAN, DESIGN_REVIEW] : [PLAN, REVIEW];
  const text = [
    PRO,
    ...(reviewing ? [] : [listed('Plan', plan)]),
    listed(reviewing ? 'Review' : 'Before calling it done', review),
  ].join('\n\n');
  return {
    content: [{ type: 'text', text }],
    structuredContent: {
      ...(typeof editor === 'string' ? { editor } : {}),
      mindset: null,
      needs_pro: true,
      note: PRO,
      ...(reviewing ? {} : { plan }),
      review,
    },
  };
}

/** The refusals of a sound call: it needs Pro, or several editors could hold the photo, which a general plan never reads. */
const PLANS_ANYWAY: readonly unknown[] = ['needs_pro', 'ambiguous_document'];

/** A plan_edit result, with the general plan in place of a refusal that is no fault of the call. */
export function orGeneralPlan(result: ToolResult, op: unknown, job?: unknown): ToolResult {
  const sc = result.structuredContent;
  return result.isError && PLANS_ANYWAY.includes(sc?.code)
    ? generalPlan(op, sc?.editor, job)
    : result;
}

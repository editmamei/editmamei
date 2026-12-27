/**
 * Answers that show what the call did. A selection comes with what it covers: its picture, its
 * share of the photo, and what looks wrong. A placed picture or a new mask comes with the photo.
 */
import { isNestedCall } from '../../core/call-approval.js';
import type { ToolResult } from '../../core/tool-registry.js';
import type { Args } from './work.js';

/** The picture's long edge: enough to see where the edge runs, small enough to send every time. */
export const SEEN_PX = 640;

/** Below this share of the photo, in percent, a selection is most likely a miss. */
const SPECK = 0.05;
/** From this share on, the selection holds next to nothing back. */
const WHOLE = 98;

const own = <T>(of: Readonly<Record<string, T>>, k: string): T | undefined =>
  Object.hasOwn(of, k) ? of[k] : undefined;

type Look = (args: Args) => Promise<ToolResult | undefined>;

/** What `look` renders, or undefined when it fails: the call itself went well. */
async function seenBy(look: Look, args: Args): Promise<ToolResult | undefined> {
  try {
    const seen = await look(args);
    return seen?.isError ? undefined : seen;
  } catch {
    return undefined;
  }
}

const hasImage = (r: ToolResult): boolean => (r.content ?? []).some((c) => c.type === 'image');

/** The calls that leave a selection worth looking at. */
const SELECTS: Record<string, (op: string, args: Args) => boolean> = {
  select: (op) => op !== 'all' && op !== 'none',
  modify_selection: (_op, args) => args.save_as === undefined,
  saved_selection: (op) => op === 'load',
};

/** The calls whose result only a look can judge: where a thing landed, what a mask hides. */
const SHOWS: Record<string, readonly string[]> = {
  place_image: ['file', 'cut_out'],
  layer_mask: ['create', 'gradient', 'invert'],
};

/** Whether the client itself made this call, and its answer should show the photo. */
export function changesPicture(verb: string, op: string): boolean {
  return Boolean(own(SHOWS, verb)?.includes(op)) && !isNestedCall(verb);
}

/** Whether the client itself made this call, and it changed the selection. */
export function changesSelection(verb: string, op: string, args: Args): boolean {
  // A step's picture would only fill the batch's answer.
  return Boolean(own(SELECTS, verb)?.(op, args)) && !isNestedCall(verb);
}

function warning(percent: number): string | undefined {
  if (percent < SPECK) {
    return 'Next to nothing is selected, so an edit now would hardly show. Select again: a wider range or tolerance, or mode=object with a box around the whole thing.';
  }
  if (percent >= WHOLE) {
    return 'Nearly the whole photo is selected, so an edit now changes all of it. If only a part was meant, select again.';
  }
  return undefined;
}

/** The result of a selecting call with the picture `look` renders. As it was when that fails. */
export async function withSelectionSeen(result: ToolResult, look: Look): Promise<ToolResult> {
  const said = result.structuredContent ?? {};
  const seen = await seenBy(look, { view: 'overlay', max_px: SEEN_PX });
  if (!seen) return result;
  const { has_selection, selected_percent: percent } = seen.structuredContent ?? {};
  if (has_selection === false) {
    const told = 'Nothing is selected now, so an edit would change the whole layer.';
    return {
      ...result,
      content: [...(result.content ?? []), { type: 'text', text: told }],
      structuredContent: { ...said, has_selection: false, warning: told },
    };
  }
  const images = hasImage(result) ? [] : (seen.content ?? []).filter((c) => c.type === 'image');
  const wrong = typeof percent === 'number' ? warning(percent) : undefined;
  const told = [
    ...(typeof percent === 'number' ? [`${percent}% of the photo is selected.`] : []),
    ...(images.length ? ['The picture shows it washed red.'] : []),
    ...(wrong ? [wrong] : []),
  ].join(' ');
  return {
    ...result,
    content: [
      ...(result.content ?? []),
      ...(told ? [{ type: 'text' as const, text: told }] : []),
      ...images,
    ],
    structuredContent: {
      ...said,
      ...(typeof percent === 'number' ? { selected_percent: percent } : {}),
      ...(wrong ? { warning: said.warning ? `${String(said.warning)} ${wrong}` : wrong } : {}),
    },
  };
}

/** The result of a call with the photo as it looks now, and how to read positions off that picture. */
export async function withPhotoSeen(result: ToolResult, look: Look): Promise<ToolResult> {
  if (hasImage(result)) return result;
  const seen = await seenBy(look, { max_px: SEEN_PX });
  const images = (seen?.content ?? []).filter((c) => c.type === 'image');
  if (!images.length) return result;
  const positions = seen!.structuredContent?.positions;
  const told = `The picture shows the photo now.${typeof positions === 'string' ? ` ${positions}` : ''}`;
  return {
    ...result,
    content: [...(result.content ?? []), { type: 'text', text: told }, ...images],
    structuredContent: {
      ...result.structuredContent,
      ...(typeof positions === 'string' ? { positions } : {}),
    },
  };
}

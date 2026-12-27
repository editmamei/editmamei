/** A selection answered with what it covers: its picture, its share of the photo, and what looks wrong. */
import { isNestedCall } from '../../core/call-approval.js';
import type { ToolResult } from '../../core/tool-registry.js';
import type { Args } from './work.js';

/** The picture's long edge: enough to see where the edge runs, small enough to send every time. */
export const SEEN_PX = 640;

/** Below this share of the photo, in percent, a selection is most likely a miss. */
const SPECK = 0.05;
/** From this share on, the selection holds next to nothing back. */
const WHOLE = 98;

/** The calls that leave a selection worth looking at. */
const SELECTS: Record<string, (op: string, args: Args) => boolean> = {
  select: (op) => op !== 'all' && op !== 'none',
  modify_selection: (_op, args) => args.save_as === undefined,
  saved_selection: (op) => op === 'load',
};

/** Whether the client itself made this call, and it changed the selection. */
export function changesSelection(verb: string, op: string, args: Args): boolean {
  // A step's picture would only fill the batch's answer.
  return Object.hasOwn(SELECTS, verb) && SELECTS[verb]!(op, args) && !isNestedCall(verb);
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
export async function withSelectionSeen(
  result: ToolResult,
  look: (args: Args) => Promise<ToolResult | undefined>
): Promise<ToolResult> {
  const own = result.structuredContent ?? {};
  let seen: ToolResult | undefined;
  try {
    seen = await look({ view: 'overlay', max_px: SEEN_PX });
  } catch {
    return result;
  }
  if (!seen || seen.isError) return result;
  const { has_selection, selected_percent: percent } = seen.structuredContent ?? {};
  if (has_selection === false) {
    const told = 'Nothing is selected now, so an edit would change the whole layer.';
    return {
      ...result,
      content: [...(result.content ?? []), { type: 'text', text: told }],
      structuredContent: { ...own, has_selection: false, warning: told },
    };
  }
  const drawn = (result.content ?? []).some((c) => c.type === 'image');
  const images = drawn ? [] : (seen.content ?? []).filter((c) => c.type === 'image');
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
      ...own,
      ...(typeof percent === 'number' ? { selected_percent: percent } : {}),
      ...(wrong ? { warning: own.warning ? `${String(own.warning)} ${wrong}` : wrong } : {}),
    },
  };
}

/**
 * Answers that show what the call did. A selection comes with what it covers: its picture, its
 * share of the photo, and what looks wrong. A call that changes how the photo looks comes with the
 * photo (looks.ts says which do).
 */
import { isNestedCall } from '../../core/call-approval.js';
import type { ToolResult } from '../../core/tool-registry.js';
import type { Box, LayerRead } from './read.js';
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

/**
 * What `look` renders, or why it failed: the call itself went well. Neither where the editor has
 * nothing to look with.
 */
async function lookOnce(look: Look, args: Args): Promise<{ seen?: ToolResult; why?: string }> {
  try {
    const seen = await look(args);
    if (!seen?.isError) return { seen };
    const said = seen.content?.find((c) => c.type === 'text');
    return { why: said?.type === 'text' ? said.text : 'the editor gave no reason' };
  } catch (e) {
    return { why: e instanceof Error ? e.message : String(e) };
  }
}

const seenBy = async (look: Look, args: Args): Promise<ToolResult | undefined> =>
  (await lookOnce(look, args)).seen;

const hasImage = (r: ToolResult): boolean => (r.content ?? []).some((c) => c.type === 'image');

/** The calls that leave a selection worth looking at. */
const SELECTS: Record<string, (op: string, args: Args) => boolean> = {
  select: (op) => op !== 'all' && op !== 'none',
  modify_selection: (_op, args) => args.save_as === undefined,
  saved_selection: (op) => op === 'load',
};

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

/**
 * The result of a selecting call with the picture `look` renders, or with why there is none.
 * `pictured` false: the numbers alone.
 */
export async function withSelectionSeen(
  result: ToolResult,
  look: Look,
  pictured = true
): Promise<ToolResult> {
  const said = result.structuredContent ?? {};
  const { seen, why } = await lookOnce(look, { view: 'overlay', max_px: SEEN_PX });
  if (why !== undefined) {
    const missing = `What is selected now could not be shown: ${why}`;
    return {
      ...result,
      content: [...(result.content ?? []), { type: 'text', text: missing }],
      structuredContent: { ...said, picture_error: missing },
    };
  }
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
  const images =
    !pictured || hasImage(result) ? [] : (seen.content ?? []).filter((c) => c.type === 'image');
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

/**
 * The result of a call with the photo as the call left it, or `part` of it alone, and how to read
 * positions off that picture.
 */
export async function withPhotoSeen(
  result: ToolResult,
  look: Look,
  part?: Box
): Promise<ToolResult> {
  if (hasImage(result)) return result;
  const seen = await seenBy(look, { max_px: SEEN_PX, ...(part ? { region: part } : {}) });
  const images = (seen?.content ?? []).filter((c) => c.type === 'image');
  if (!images.length) return result;
  const positions = seen!.structuredContent?.positions;
  const shows = part
    ? 'The picture shows the repaired part of the photo, not all of it.'
    : 'The picture shows the photo now.';
  const told = `${shows}${typeof positions === 'string' ? ` ${positions}` : ''}`;
  return {
    ...result,
    content: [...(result.content ?? []), { type: 'text', text: told }, ...images],
    structuredContent: {
      ...result.structuredContent,
      ...(typeof positions === 'string' ? { positions } : {}),
    },
  };
}

/** The long edge of the picture of a measured region: enough to tell what it is. */
const MEASURED_PX = 256;

/** The result of measuring `region` with a picture of it: numbers alone don't say what was hit. */
export async function withRegionSeen(
  result: ToolResult,
  look: Look,
  region: unknown
): Promise<ToolResult> {
  if (hasImage(result)) return result;
  const seen = await seenBy(look, { max_px: MEASURED_PX, region });
  const images = (seen?.content ?? []).filter((c) => c.type === 'image');
  if (!images.length) return result;
  const told = 'The picture shows what was measured, and nothing around it.';
  return {
    ...result,
    content: [...(result.content ?? []), { type: 'text', text: told }, ...images],
  };
}

/** The most layers an answer lists. */
const MOST_LAYERS = 20;

/** The result with the document's layers, top to bottom: what a walk through the history left. */
export function withLayersListed(
  result: ToolResult,
  layers: readonly LayerRead[] | undefined
): ToolResult {
  if (!layers?.length) return result;
  const listed = layers
    .slice(0, MOST_LAYERS)
    .map((l) => ({ name: l.name, kind: l.kind, hidden: !l.visible }));
  const more = layers.length - listed.length;
  const said = listed.map((l) => `${l.name} (${l.kind}${l.hidden ? ', hidden' : ''})`).join(', ');
  return {
    ...result,
    content: [
      ...(result.content ?? []),
      {
        type: 'text',
        text: `Layers now, top to bottom: ${said}${more ? `, and ${more} more` : ''}.`,
      },
    ],
    structuredContent: {
      ...result.structuredContent,
      layers: listed,
      ...(more ? { layers_more: more } : {}),
    },
  };
}

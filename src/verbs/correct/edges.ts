/** Words that run off the photo: the editors make them without a word, and the picture shows them cut. */
import type { ToolResult } from '../../core/tool-registry.js';
import type { DocReader } from './read.js';

/** What a soft edge may stand past the photo unseen, in pixels. */
const SLACK = 2;

/** The result of a text call, saying which edges the text crosses and what brings it back. */
export async function withCutOff(result: ToolResult, read: DocReader): Promise<ToolResult> {
  const { layer } = result.structuredContent ?? {};
  if (typeof layer !== 'string') return result;
  const [at, size] = [await read.placeOf(layer), await read.size()];
  if (!at || !size) return result;
  const past = {
    left: Math.round(-at.x),
    top: Math.round(-at.y),
    right: Math.round(at.x + at.width - size.width),
    bottom: Math.round(at.y + at.height - size.height),
  };
  const cut = Object.entries(past).filter(([, px]) => px > SLACK);
  if (!cut.length) return result;
  const back = (before: number, after: number): number =>
    before > SLACK ? before : after > SLACK ? -after : 0;
  const by = [back(past.left, past.right), back(past.top, past.bottom)];
  const fits = at.width <= size.width && at.height <= size.height;
  const told =
    `Part of the text is cut off: it runs past the ${cut.map(([side, px]) => `${side} edge by ${px} px`).join(' and the ')}. ` +
    (fits
      ? `transform_layer op=move layer ${JSON.stringify(layer)} by ${JSON.stringify(by)} brings it back whole.`
      : 'It is larger than the photo: make it smaller.');
  return {
    ...result,
    content: [...(result.content ?? []), { type: 'text', text: told }],
    structuredContent: { ...result.structuredContent, cut_off: Object.fromEntries(cut) },
  };
}

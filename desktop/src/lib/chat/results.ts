// A tool result, flattened for the model and for the tool card.
import type { ImagePart } from './types';

export const MAX_RESULT_TEXT = 8000;
/** A check of several photos answers with a picture of each, up to 4. */
const MAX_IMAGES = 4;
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface Outcome {
  text: string;
  images: ImagePart[];
  isError: boolean;
}

export function outcomeFromResult(res: {
  content?: unknown;
  structuredContent?: unknown;
  isError?: boolean;
}): Outcome {
  const content = Array.isArray(res.content) ? (res.content as Record<string, unknown>[]) : [];
  let text = content
    .map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n');
  if (!text && res.structuredContent != null) text = JSON.stringify(res.structuredContent);
  const images: ImagePart[] = [];
  for (const c of content) {
    if (images.length >= MAX_IMAGES) break;
    if (
      c?.type === 'image' &&
      (c.mimeType === 'image/png' || c.mimeType === 'image/jpeg') &&
      typeof c.data === 'string' &&
      c.data.length > 0 &&
      c.data.length <= 6_000_000 &&
      B64.test(c.data)
    ) {
      images.push({ data: c.data, mimeType: c.mimeType });
    }
  }
  if (text.length > MAX_RESULT_TEXT) text = text.slice(0, MAX_RESULT_TEXT) + '\n[truncated]';
  return { text, images, isError: !!res.isError };
}

/** One line for the collapsed tool card: the first lines of the result, joined. */
export function summarize(o: Outcome): string {
  const flat = o.text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(' ');
  const bits = [flat.length > 140 ? flat.slice(0, 137) + '...' : flat];
  if (o.images.length) bits.push(`${o.images.length} image${o.images.length > 1 ? 's' : ''}`);
  return bits.filter(Boolean).join(' · ') || (o.isError ? 'failed' : 'done');
}

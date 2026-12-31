// What the providers send in place of an image a model will not get.
import type { ChatMsg, ImagePart } from './types';

export const NO_IMAGE_NOTE = '[An image was returned, but this model cannot see images. Use the numbers and text instead.]';
export const OLDER_IMAGE_NOTE = '[An earlier image was left out to save the model\'s memory. Ask for a new preview if you need to see it again.]';

export const OLDER_PHOTO_NOTE =
  '[One or more photos the user attached earlier were left out: this chat has too many pictures for one request. If you need them, open them from their path if you know it, or ask the user to attach them again.]';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** The images of a message that a model can be sent. A saved chat may hold others, or none where they belong. */
export function imagesOf(m: ChatMsg): ImagePart[] {
  const images: unknown = m.role === 'user' || m.role === 'tool' ? m.images : undefined;
  return Array.isArray(images) ? (images as (ImagePart | null)[]).filter((i): i is ImagePart => typeof i?.data === 'string' && IMAGE_TYPES.has(i.mimeType)) : [];
}

/**
 * What the images of one request may come to, for a model that gets those of the whole chat, in base64 characters and in number. Past
 * `MOST` old previews go until `LEFT` is met. `FULL` is as far as a request can go: Editmamei AI takes 16 MiB with up to 600 kB of
 * text, and 100 images. An own key with Anthropic takes larger requests and has the same limits here, since each preview is paid for
 * again with every request.
 */
export const IMAGES = {
  FULL: { size: 16_000_000, count: 98 },
  MOST: { size: 12_000_000, count: 90 },
  LEFT: { size: 6_000_000, count: 45 }
};

/** Whether a model that takes up to `max` images gets those of the whole chat, and not only the newest few. */
export const getsWholeChat = (max: number): boolean => max >= IMAGES.FULL.count;

/** What stands in for a message's images that stay behind: a new preview does not bring back a photo the person attached. */
export const olderNote = (m: ChatMsg): string => (m.role === 'user' && !m.fromPanel ? OLDER_PHOTO_NOTE : OLDER_IMAGE_NOTE);

/**
 * The messages whose images stay behind, for a model that otherwise gets all of them. Old previews go first and many at once, since the
 * model can take a new one; those it has not answered yet stay. Only when the request would not fit do they go too, and the photos that
 * the person attached, the oldest first. It goes by the conversation from its start, so nothing changes until a limit is passed again: the requests between begin
 * alike, and the provider's cache keeps working.
 */
export function imagesLeftOut(messages: readonly ChatMsg[]): Set<number> {
  const out = new Set<number>();
  const each = messages.map((m) => {
    const images = imagesOf(m);
    return { size: images.reduce((n, i) => n + i.data.length, 0), count: images.length, preview: m.role === 'tool' || (m.role === 'user' && !!m.fromPanel) };
  });
  const sum = { size: 0, count: 0 };
  const over = (limit: { size: number; count: number }) => sum.size > limit.size || sum.count > limit.count;
  const drop = (before: number, until: { size: number; count: number }, previewsOnly: boolean) => {
    for (let i = 0; i < before && over(until); i++) {
      const m = each[i]!;
      if (!m.count || out.has(i) || (previewsOnly && !m.preview)) continue;
      out.add(i);
      sum.size -= m.size;
      sum.count -= m.count;
    }
  };
  /** Where the messages begin that the model has not answered yet. */
  let unseen = 0;
  for (const [i, m] of messages.entries()) {
    if (m.role === 'assistant') unseen = i;
    sum.size += each[i]!.size;
    sum.count += each[i]!.count;
    if (over(IMAGES.MOST)) drop(unseen, IMAGES.LEFT, true);
    if (over(IMAGES.FULL)) drop(i, IMAGES.MOST, false);
  }
  return out;
}

/** Index of the last message that carries images, or -1. Only that one keeps its images for a vision model. */
export function newestImageIndex(messages: ChatMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if ((m.role === 'user' || m.role === 'tool') && m.images?.length) return i;
  }
  return -1;
}

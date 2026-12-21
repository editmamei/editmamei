// What the providers send in place of an image a model will not get.
import type { ChatMsg } from './types';

export const NO_IMAGE_NOTE = '[An image was returned, but this model cannot see images. Use the numbers and text instead.]';
export const OLDER_IMAGE_NOTE = '[An earlier image was left out to save the model\'s memory. Ask for a new preview if you need to see it again.]';

/** Index of the last message that carries images, or -1. Only that one keeps its images for a vision model. */
export function newestImageIndex(messages: ChatMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if ((m.role === 'user' || m.role === 'tool') && m.images?.length) return i;
  }
  return -1;
}

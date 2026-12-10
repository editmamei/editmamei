/**
 * What the GIMP adapter remembers per image: the saved channel that holds its current selection,
 * and which channels a filter uses as its mask.
 *
 * GIMP has no live marquee here: a selection is a saved channel, and a filter made while one is
 * current keeps that channel as its mask for good. So every `select` writes a fresh channel
 * (v2 design, rule 6). Writing into a channel a filter already uses is refused by GIMP, which is
 * why "brighten the sky, then select the ground" used to fail.
 */
import { randomBytes } from 'node:crypto';

const current = new Map<string, string>();
const used = new Set<string>();
let counter = 0;
// Saved channels outlive the session in an .xcf: a reopened file may still hold an earlier
// session's selection, kept as a filter's mask, which GIMP refuses to overwrite.
let session = randomBytes(3).toString('hex');

const key = (image: string, channel: string) => `${image}/${channel}`;

/** The channel holding the image's current selection, if there is one. */
export function gimpSelection(image: string): string | undefined {
  return current.get(image);
}

/** A channel name no select has used yet, in this session or an earlier one. */
export function freshSelectionChannel(): string {
  counter += 1;
  return `editmamei-selection-${session}-${counter}`;
}

export function setGimpSelection(image: string, channel: string | undefined): void {
  if (channel === undefined) current.delete(image);
  else current.set(image, channel);
}

/** A filter now uses this channel as its mask: it must outlive later selections. */
export function markChannelUsed(image: string, channel: string): void {
  used.add(key(image, channel));
}

export function channelUsed(image: string, channel: string): boolean {
  return used.has(key(image, channel));
}

/** An image was closed, or replaced by a restored checkpoint (`to`). */
export function moveGimpImage(from: string, to?: string): void {
  const sel = current.get(from);
  current.delete(from);
  if (to !== undefined && sel !== undefined) current.set(to, sel);
  for (const k of [...used]) {
    if (!k.startsWith(`${from}/`)) continue;
    used.delete(k);
    if (to !== undefined) used.add(`${to}/${k.slice(from.length + 1)}`);
  }
}

/** For tests: names then run editmamei-selection-<token>-1, -2 and so on. */
export function resetGimpSelections(token = 't'): void {
  current.clear();
  used.clear();
  counter = 0;
  session = token;
}

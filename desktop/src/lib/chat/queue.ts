// Messages typed while the assistant works: held, shown greyed out, and sent when the turn ends ("Send now" stops the
// turn first). Pure, so it is unit tested; the chat store owns the list.
import type { Attachment } from './attachments';
import type { TurnEnd } from './loop';

export interface QueuedMessage {
  id: number;
  text: string;
  attachments: Attachment[];
}

/**
 * The queued message a finished turn sends next, or null to wait. "Send now" (steerTo) wins while that message is still
 * queued. Otherwise the oldest goes out after a turn that ended on its own; after Stop or an error the queue waits for
 * the person, so a failing provider is not sent message after message.
 */
export function nextQueued(pending: readonly QueuedMessage[], end: TurnEnd, steerTo: number | null): number | null {
  if (steerTo !== null) return pending.some((m) => m.id === steerTo) ? steerTo : null;
  if (end === 'stopped' || end === 'error') return null;
  return pending[0]?.id ?? null;
}

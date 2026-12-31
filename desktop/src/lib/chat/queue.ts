// Messages typed while the assistant works: kept, shown greyed out, and sent when the turn ends ("Send now" stops the
// turn first). Pure, so it is unit tested; the chat store owns the list.
import type { Attachment } from './attachments';
import type { TurnEnd } from './loop';

export interface QueuedMessage {
  id: number;
  text: string;
  attachments: Attachment[];
  /** The number of the sign-in it was typed under: it goes out by itself for none other. */
  era?: Promise<number>;
  /** Someone signed in or out since it was typed: it goes out only when the person says so. */
  held?: boolean;
}

/**
 * The queued message a finished turn sends next, or null to wait. "Send now" (steerTo) wins while that message is still
 * queued. Otherwise the oldest goes out after a turn that ended on its own; after Stop or an error the queue waits for
 * the person, so a failing provider is not sent message after message. A held one always waits for the person.
 */
export function nextQueued(pending: readonly QueuedMessage[], end: TurnEnd, steerTo: number | null): number | null {
  if (steerTo !== null) return pending.some((m) => m.id === steerTo) ? steerTo : null;
  if (end === 'stopped' || end === 'error') return null;
  return pending.find((m) => !m.held)?.id ?? null;
}

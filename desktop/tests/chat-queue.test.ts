import { describe, expect, it } from 'vitest';
import { nextQueued, type QueuedMessage } from '../src/lib/chat/queue';

const q = (...ids: number[]): QueuedMessage[] => ids.map((id) => ({ id, text: `m${id}`, attachments: [] }));

describe('message queue', () => {
  it('sends the oldest queued message after a turn that ended on its own', () => {
    for (const end of ['done', 'step_limit', 'stuck'] as const) expect(nextQueued(q(4, 7), end, null)).toBe(4);
  });

  it('waits for the person after Stop or an error', () => {
    expect(nextQueued(q(4, 7), 'stopped', null)).toBeNull();
    expect(nextQueued(q(4, 7), 'error', null)).toBeNull();
  });

  it('"Send now" sends that message once the turn has stopped, ahead of older ones', () => {
    expect(nextQueued(q(4, 7), 'stopped', 7)).toBe(7);
    expect(nextQueued(q(4, 7), 'done', 7)).toBe(7);
  });

  it('a "Send now" message removed before the turn stopped sends nothing', () => {
    expect(nextQueued(q(4), 'stopped', 7)).toBeNull();
  });

  it('an empty queue sends nothing', () => {
    expect(nextQueued([], 'done', null)).toBeNull();
  });
});

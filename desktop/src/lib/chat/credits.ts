// A person's Editmamei credits as the chat shows them: what the service says about them, the figures, and the words for a
// call they could not pay for. Shared with the hosted chat.

/** What an account shows beside the total. Times are epoch ms. */
export interface Credits {
  /** How many there were when some were last added. */
  of: number;
  /** The next free top-up: to how many, for someone who has fewer. */
  topUp?: { to: number; at: number };
  /** What the current monthly period took. */
  used: { since: number; edits: number; ai: number };
}

/** What came as someone's credits, or null when it is not that. */
export function readCredits(raw: unknown): Credits | null {
  const numbers = <K extends string>(v: unknown, ...keys: K[]): Record<K, number> | null => {
    const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
    // The last moment a date can name.
    const max = 8.64e15;
    return keys.every((k) => typeof o[k] === 'number' && (o[k] as number) >= 0 && (o[k] as number) <= max)
      ? (Object.fromEntries(keys.map((k) => [k, o[k]])) as Record<K, number>)
      : null;
  };
  const r = (raw ?? {}) as Record<string, unknown>;
  const all = numbers(raw, 'of');
  const used = numbers(r.used, 'since', 'edits', 'ai');
  if (!all || !used) return null;
  const topUp = numbers(r.topUp, 'to', 'at');
  return { ...all, used, ...(topUp ? { topUp } : {}) };
}

/** How full the credits bar is, 0 to 100. */
export const creditsBar = (left: number, of: number): number =>
  of > 0 ? Math.min(100, Math.max(0, (left / of) * 100)) : 0;

/** "January 5", in UTC, where the months of an account turn. */
export const dayText = (ms: number): string =>
  new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

/** Under this many credits, the chat says how many are left. */
export const LOW_CREDITS = 20;

/** Whole credits, rounded down: nobody is shown one they cannot spend. */
export const shownCredits = (credits: number): string => Math.max(0, Math.floor(credits)).toLocaleString('en-US');

/** "1 credit left", "12 credits left". */
export const creditsLeftText = (credits: number): string =>
  `${shownCredits(credits)} ${shownCredits(credits) === '1' ? 'credit' : 'credits'} left`;

/** How a turn ends when credits cannot pay for the next answer, by the service's word for why. */
export const PAY_TEXT = {
  no_credits: 'You are out of credits. Buy more to keep going, or wait for next month\u2019s free ones.',
  free_paused:
    'Free chats are full for today. Your free credits are still yours: come back tomorrow, or buy credits to keep going now.',
  credits_busy: 'You have a few edits running at once. Wait for one to finish, then try again.',
  not_allowed: 'This account cannot use the chat yet.'
} as const;
export type PayProblem = keyof typeof PAY_TEXT;

/** The endings that buying credits gets past. */
export const asksToBuy = (text: string): boolean => text === PAY_TEXT.no_credits || text === PAY_TEXT.free_paused;

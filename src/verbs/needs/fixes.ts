/** The fixes the tables use, by short names. */
import type { Filler, Fix } from '../needs.js';

export const ask = (what: string): Fix => ({ do: 'ask', what });
export const fill = (from: Filler, or?: string): Fix => ({
  do: 'fill',
  from,
  ...(or !== undefined ? { or } : {}),
});
export const use = (value: unknown): Fix => ({ do: 'use', value });
export const set = (field: string, value: unknown): Fix => ({ do: 'set', field, value });
export const step = (how: string): Fix => ({ do: 'step', how });
export const DROP: Fix = { do: 'drop' };
export const SORT: Fix = { do: 'sort' };
export const LIMIT: Fix = { do: 'limit' };
export const LEAVE_OUT: Fix = { do: 'leave_out' };

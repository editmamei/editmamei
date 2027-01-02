import { describe, it, expect } from 'vitest';
import {
  closeCase,
  leftOpen,
  nothingCompared,
  type Call,
  type CallResult,
} from '../../scripts/lib/conformance-close.ts';

const says = (text: string, more: Partial<CallResult> = {}): CallResult => ({
  content: [{ type: 'text', text }],
  ...more,
});

describe('closeCase', () => {
  const good = () => ({ verdict: 'match' }) as { verdict: string; error?: string };

  it('closes the named document without saving and leaves the row as it is', async () => {
    const calls: unknown[] = [];
    const call: Call = async (...a) => (calls.push(a), says('Closed.'));
    const row = good();
    await closeCase(call, 'pc:3', row);
    expect(calls).toEqual([['close_photo', { document: 'pc:3', save: false }]]);
    expect(row).toEqual({ verdict: 'match' });
  });

  it('fails the row when the close is refused', async () => {
    const row = good();
    await closeCase(async () => says('The editor is busy.', { isError: true }), 'pc:3', row);
    expect(row).toEqual({ verdict: 'failed', error: 'close_photo: The editor is busy.' });
  });

  it('fails the row, and not the run, when the call itself fails', async () => {
    const row = good();
    await closeCase(() => Promise.reject(new Error('timed out')), 'pc:3', row);
    expect(row).toEqual({ verdict: 'failed', error: 'close_photo: timed out' });
  });

  it('keeps an earlier error first', async () => {
    const row = { verdict: 'failed', error: 'crop: no such region' };
    await closeCase(async () => says('busy', { isError: true }), 'pc:3', row);
    expect(row.error).toBe('crop: no such region; then close_photo: busy');
  });
});

describe('nothingCompared', () => {
  it('says so when no case reached a comparison, with the first reason', () => {
    expect(
      nothingCompared([{ error: 'open_photo: outside the folders' }, { error: 'open_photo: no' }])
    ).toBe('none of the 2 cases could be compared; the first: open_photo: outside the folders');
  });

  it('says so when no case was run at all', () => {
    expect(nothingCompared([])).toMatch(/no case/);
  });

  it('is quiet once one case was compared', () => {
    expect(nothingCompared([{ error: 'crop: no' }, { diff: { p95: 9 } }])).toBeUndefined();
  });
});

describe('leftOpen', () => {
  const lists =
    (documents: string[], unreachable: string[] = []): Call =>
    async () =>
      says('', {
        structuredContent: { documents: documents.map((document) => ({ document })), unreachable },
      });

  it('names only the documents the run opened itself', async () => {
    expect(await leftOpen(lists(['ps:1', 'ps:7']), new Set(['ps:7', 'ps:8']))).toBe(
      'still open: ps:7'
    );
    expect(await leftOpen(lists(['ps:1']), new Set(['ps:7']))).toBeUndefined();
  });

  it('does not read a list it could not get as nothing open', async () => {
    const opened = new Set(['pc:1']);
    expect(await leftOpen(lists([], ['PhotoCraft: did not answer']), opened)).toMatch(
      /did not answer/
    );
    expect(await leftOpen(async () => says('no', { isError: true }), opened)).toMatch(/no$/);
    expect(await leftOpen(() => Promise.reject(new Error('gone')), opened)).toMatch(/gone/);
  });
});

/** The parts of the live PhotoCraft suite's support that need no PhotoCraft. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeAfter, keepsHome, type ToolResult } from '../photocraft-live/support.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('keepsHome', () => {
  it('keeps the engine log of a file in which a test failed', () => {
    expect(keepsHome(['pass', 'fail', 'pass'])).toBe(true);
  });

  it('keeps it when no test got to run', () => {
    expect(keepsHome([])).toBe(true);
  });

  it('removes the home when every test passed', () => {
    expect(keepsHome(['pass', 'pass'])).toBe(false);
  });
});

describe('closeAfter', () => {
  const closing = async (answer: () => Promise<ToolResult>) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const call = vi.fn(answer);
    await closeAfter({ call }, 'pc:2');
    expect(call).toHaveBeenCalledWith('close_photo', { document: 'pc:2' });
    return warn.mock.calls.map(([line]) => line);
  };

  it('says nothing about a close that worked', async () => {
    expect(await closing(async () => ({}))).toEqual([]);
  });

  it('logs a close that was refused or got no answer, and throws neither', async () => {
    const refused = { isError: true, content: [{ type: 'text', text: 'busy' }] };
    expect(await closing(async () => refused)).toEqual(['could not close pc:2: busy']);
    vi.restoreAllMocks();
    expect(await closing(() => Promise.reject(new Error('timed out')))).toEqual([
      'could not close pc:2: timed out',
    ]);
  });
});

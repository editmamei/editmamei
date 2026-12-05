import { describe, expect, it } from 'vitest';
import { errorCode, errorText } from '../src/lib/errors';

describe('errorText and errorCode', () => {
  it('reads a command error', () => {
    const e = { code: 'claude_running', message: 'Claude Desktop is open. Close it, then try again.' };
    expect(errorCode(e)).toBe('claude_running');
    expect(errorText(e)).toBe('Claude Desktop is open. Close it, then try again.');
  });

  it('reads a string, an Error and a surprise', () => {
    expect(errorText('Ollama did not answer.')).toBe('Ollama did not answer.');
    expect(errorText(new Error('Stopped.'))).toBe('Stopped.');
    expect(errorCode('cancelled')).toBeUndefined();
    expect(errorText(undefined)).toBe('Something went wrong. Try again.');
    expect(errorText({ code: 5 })).toBe('Something went wrong. Try again.');
  });
});

import { describe, expect, it } from 'vitest';
import { entryText, missing, phaseText, SWITCHES, when } from '../src/lib/remote';

describe('the Remote control page', () => {
  it('says what an AI app did in words', () => {
    expect(entryText({ verb: 'open_photo', about: 'beach.jpg' })).toBe('Open photo: beach.jpg');
    expect(entryText({ verb: 'preview', about: '' })).toBe('Preview');
  });

  it('asks for the folders before it can be turned on', () => {
    expect(missing({ folders: [], output: null })).toContain('Share a folder');
    expect(missing({ folders: ['C:\\Photos'], output: null })).toContain('saved');
    expect(missing({ folders: ['C:\\Photos'], output: 'C:\\Done' })).toBe('');
  });

  it('has a switch for each thing an AI app may do', () => {
    expect(SWITCHES.map((s) => s.key)).toEqual(['preview', 'edit', 'save']);
  });

  it('says the day of anything before today', () => {
    const now = new Date(2026, 4, 10, 15, 0);
    const at = (d: Date) => Math.floor(d.getTime() / 1000);
    expect(when(at(new Date(2026, 4, 10, 9, 5)), now)).not.toContain('May');
    expect(when(at(new Date(2026, 4, 9, 9, 5)), now)).toContain('9');
    expect(when(at(new Date(2026, 4, 9, 9, 5)), now).length).toBeGreaterThan(when(at(new Date(2026, 4, 10, 9, 5)), now).length);
  });

  it('never calls a lost connection "On"', () => {
    expect(phaseText('waiting')).toBe('Reconnecting');
  });
});

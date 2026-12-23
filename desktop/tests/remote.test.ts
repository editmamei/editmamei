import { describe, expect, it } from 'vitest';
import { entryText, missing, phaseText } from '../src/lib/remote';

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

  it('never calls a lost connection "On"', () => {
    expect(phaseText('waiting')).toBe('Reconnecting');
  });
});

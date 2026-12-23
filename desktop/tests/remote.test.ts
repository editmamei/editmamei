import { describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

import Sidebar from '../src/lib/Sidebar.svelte';
import { remote } from '../src/lib/remote-state.svelte';
import { entryText, missing, phaseText, sleepText, staysText, SWITCHES, when, type RemoteStatus } from '../src/lib/remote';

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

  it('promises to keep only a Windows computer awake', () => {
    expect(sleepText('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toContain('stays awake');
    for (const other of ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'Mozilla/5.0 (X11; Linux x86_64)', '']) {
      expect(sleepText(other)).not.toContain('stays awake');
    }
  });

  it('says that it goes on with the window closed, and when it is on again', () => {
    for (const on of [true, false, null]) expect(staysText(on)).toContain('window closed');
    expect(staysText(true)).toContain('turns on again when you sign in to Windows');
    expect(staysText(false)).toContain('it is off when the app opens again');
    expect(staysText(null)).not.toContain('sign in to Windows');
  });

  it('is in the sidebar only where the app has it', () => {
    const sidebar = () => render(Sidebar, { props: { current: 'home', onselect: () => {} } }).body;
    expect(sidebar()).not.toContain('nav-remote');
    remote.status = { available: false, phase: 'off' } as RemoteStatus;
    expect(sidebar()).not.toContain('nav-remote');
    remote.status = { available: true, phase: 'off' } as RemoteStatus;
    expect(sidebar()).toContain('nav-remote');
    remote.status = null;
  });

  it('never calls a lost connection "On"', () => {
    expect(phaseText('waiting')).toBe('Reconnecting');
  });
});

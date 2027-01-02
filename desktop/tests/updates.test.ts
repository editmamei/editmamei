import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));

import { invoke } from '@tauri-apps/api/core';
import UpdateBanner from '../src/lib/UpdateBanner.svelte';
import InstallUpdate from '../src/lib/InstallUpdate.svelte';
import { chat } from '../src/lib/chat/chat.svelte';
import type { UpdateInfo, UpdateSettings } from '../src/lib/cli';
import { OWN_NAME, type RemoteStatus } from '../src/lib/remote';
import { launchCheckLock } from '../src/lib/settings/launch-check';
import { needsConfirm, restartWarning, Updates, updates, workingHere, type UpdateCalls } from '../src/lib/updates.svelte';

const V2: UpdateInfo = { current: '0.1.0', version: '0.2.0', notes: 'Faster exports.', date: null };
const V3: UpdateInfo = { ...V2, version: '0.3.0' };

const says = (launch: UpdateSettings['launch'], on = launch === 'check'): UpdateSettings => ({ on, launch, blocked: null });

function make(launch: UpdateSettings['launch'], over: Partial<UpdateCalls> = {}) {
  const calls = {
    settings: vi.fn(async () => says(launch)),
    set: vi.fn(async (on: boolean) => says(on ? 'check' : 'quiet')),
    check: vi.fn(async (): Promise<UpdateInfo | null> => V2),
    checkAtLaunch: vi.fn(async (): Promise<UpdateInfo | null> => V2),
    install: vi.fn(async () => {}),
    ...over
  };
  return { calls, u: new Updates(calls) };
}

describe('when the app opens', () => {
  it('checks once and offers the update when the setting is on', async () => {
    const { calls, u } = make('check');
    await u.start();
    await u.start();
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(1);
    expect(u.offered).toEqual(V2);
    expect(u.asking).toBe(false);
    expect(calls.install).not.toHaveBeenCalled();
  });

  it('checks nothing and asks nothing when it is off or blocked', async () => {
    const { calls, u } = make('quiet');
    await u.start();
    expect(calls.checkAtLaunch).not.toHaveBeenCalled();
    expect(u.offered).toBeNull();
    expect(u.asking).toBe(false);
  });

  it('only asks an earlier install, and checks nothing before the answer', async () => {
    const { calls, u } = make('ask');
    await u.start();
    expect(u.asking).toBe(true);
    expect(calls.checkAtLaunch).not.toHaveBeenCalled();
  });

  it('says nothing when there is no update, the check fails, or the setting cannot be read', async () => {
    for (const over of [
      { checkAtLaunch: async () => null },
      { checkAtLaunch: async () => Promise.reject(new Error('down')) },
      { settings: async () => Promise.reject(new Error('gone')) }
    ]) {
      const { u } = make('check', over);
      await u.start();
      expect(u.offered).toBeNull();
      expect(u.asking).toBe(false);
      expect(u.note).toBe('');
    }
  });

  it('keeps what the button said, an update or none, when a slower launch check comes in after it', async () => {
    for (const button of [V3, null]) {
      let answer!: (v: UpdateInfo) => void;
      const { u } = make('check', { checkAtLaunch: () => new Promise((r) => (answer = r)), check: async () => button });
      const started = u.start();
      await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
      await u.check();
      answer(V2);
      await started;
      expect(u.update).toEqual(button);
    }
  });

  it('offers what it found also when the button was pressed meanwhile and that check fails', async () => {
    // The one ends before the other, either way round.
    for (const first of ['launch', 'button'] as const) {
      let found!: (v: UpdateInfo) => void;
      let fail!: (e: Error) => void;
      const { calls, u } = make('check', {
        checkAtLaunch: vi.fn(() => new Promise<UpdateInfo>((r) => (found = r))),
        check: () => new Promise((_, r) => (fail = r))
      });
      const started = u.start();
      await vi.waitFor(() => expect(calls.checkAtLaunch).toHaveBeenCalled());
      const checking = u.check();
      if (first === 'launch') {
        found(V2);
        await started;
        fail(new Error('down'));
        await checking;
      } else {
        fail(new Error('down'));
        await checking;
        found(V2);
        await started;
      }
      expect(u.offered, first).toEqual(V2);
      expect(u.note).toBe('down');
    }
  });

  it('gives way to the button that finds no update while both run', async () => {
    let answer!: (v: null) => void;
    const { u } = make('check', { check: () => new Promise((r) => (answer = r)) });
    const checking = u.check();
    await u.start();
    answer(null);
    await checking;
    expect(u.update).toBeNull();
  });
});

describe('once a day while it stays open', () => {
  const HOUR = 60 * 60_000;
  afterEach(() => vi.useRealTimers());

  it('looks again after a day, not before, and offers a version that is newer than the one put off', async () => {
    vi.useFakeTimers();
    const { calls, u } = make('check');
    await u.start();
    u.putOff();
    await vi.advanceTimersByTimeAsync(23.5 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(1);
    vi.mocked(calls.checkAtLaunch).mockResolvedValue(V3);
    await vi.advanceTimersByTimeAsync(0.5 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(2);
    expect(u.offered).toEqual(V3);
    expect(calls.install).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(3);
  });

  it('goes by the clock, so a computer that slept looks soon after it wakes', async () => {
    vi.useFakeTimers();
    const { calls, u } = make('check');
    await u.start();
    vi.setSystemTime(Date.now() + 48 * HOUR);
    await vi.advanceTimersByTimeAsync(0.5 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(2);
  });

  it('reads the setting again first: off, not answered yet or offline, nothing is asked of the server', async () => {
    for (const launch of ['quiet', 'ask'] as const) {
      vi.useFakeTimers();
      const { calls, u } = make('check');
      await u.start();
      vi.mocked(calls.settings).mockResolvedValue(says(launch));
      await vi.advanceTimersByTimeAsync(72 * HOUR);
      expect(calls.checkAtLaunch).toHaveBeenCalledTimes(1);
      vi.mocked(calls.settings).mockResolvedValue(says('check'));
      await vi.advanceTimersByTimeAsync(0.5 * HOUR);
      expect(calls.checkAtLaunch).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    }
  });

  it('looks again when the clock was set back', async () => {
    vi.useFakeTimers();
    const { calls, u } = make('check');
    await u.start();
    vi.setSystemTime(Date.now() - 48 * HOUR);
    await vi.advanceTimersByTimeAsync(0.5 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(2);
  });

  it('says nothing when it fails, and waits a day for the next one', async () => {
    vi.useFakeTimers();
    const { calls, u } = make('check', { checkAtLaunch: vi.fn(async () => Promise.reject(new Error('down'))) });
    await u.start();
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(2);
    expect([u.offered, u.note]).toEqual([null, '']);
    await vi.advanceTimersByTimeAsync(23.5 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(2);
  });

  it('leaves a check that the person started alone', async () => {
    vi.useFakeTimers();
    const { calls, u } = make('check', { check: () => new Promise(() => {}) });
    await u.start();
    void u.check();
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(1);
  });

  it('leaves an install alone', async () => {
    vi.useFakeTimers();
    const { calls, u } = make('check', { install: () => new Promise(() => {}) });
    await u.start();
    void u.install();
    await vi.advanceTimersByTimeAsync(48 * HOUR);
    expect(calls.checkAtLaunch).toHaveBeenCalledTimes(1);
  });
});

describe('the answer', () => {
  it('yes saves it and checks right away', async () => {
    const { calls, u } = make('ask');
    await u.start();
    await u.answer(true);
    expect(calls.set).toHaveBeenCalledWith(true);
    expect(u.asking).toBe(false);
    expect(u.offered).toEqual(V2);
  });

  it('no saves it and checks nothing', async () => {
    const { calls, u } = make('ask');
    await u.start();
    await u.answer(false);
    expect(calls.set).toHaveBeenCalledWith(false);
    expect(calls.checkAtLaunch).not.toHaveBeenCalled();
    expect(u.asking).toBe(false);
  });

  it('that was not saved says why, stays asked and checks nothing', async () => {
    const { calls, u } = make('ask', { set: async () => Promise.reject({ code: 'error', message: 'Your choice could not be saved.' }) });
    await u.start();
    await u.answer(true);
    expect(u.asking).toBe(true);
    expect(u.settingError).toBe('Your choice could not be saved.');
    expect(calls.checkAtLaunch).not.toHaveBeenCalled();
  });

  it('stops asking when offline mode was turned on outside the app', async () => {
    let now = says('ask');
    const { u } = make('ask', { settings: async () => now, set: async () => Promise.reject(new Error('refused')) });
    await u.start();
    now = { on: false, launch: 'quiet', blocked: 'offline' };
    await u.answer(true);
    expect(u.asking).toBe(false);
    expect(u.settingError).toBe('');
  });
});

describe('later', () => {
  it('hides that version until the next launch, changes nothing else, and leaves it in Settings', async () => {
    const { calls, u } = make('check');
    await u.start();
    u.putOff();
    expect(u.offered).toBeNull();
    expect(u.update).toEqual(V2);
    await u.check();
    expect(u.offered).toBeNull();
    expect(calls.set).not.toHaveBeenCalled();
    expect(calls.install).not.toHaveBeenCalled();

    const next = make('check').u;
    await next.start();
    expect(next.offered).toEqual(V2);
  });

  it('does not hide a newer version', async () => {
    const { u } = make('check', { check: async () => V3 });
    await u.start();
    u.putOff();
    await u.check();
    expect(u.offered).toEqual(V3);
  });
});

describe('the button in Settings', () => {
  it('works with the launch check off, and says what it found', async () => {
    const { u } = make('quiet', { check: async () => null });
    await u.start();
    await u.check();
    expect(u.note).toBe('You are on the latest version.');
  });

  it('says why a check failed', async () => {
    const { u } = make('quiet', { check: async () => Promise.reject({ code: 'error', message: 'Could not reach the server.' }) });
    await u.check();
    expect(u.note).toBe('Could not reach the server.');
    expect(u.checking).toBe(false);
  });

  it('keeps an update already found when a later check fails', async () => {
    const { u } = make('check', { check: async () => Promise.reject(new Error('down')) });
    await u.start();
    await u.check();
    expect(u.update).toEqual(V2);
    expect(u.note).toBe('down');
  });
});

describe('installing', () => {
  it('can be tried again after it fails, with no new check', async () => {
    const install = vi.fn().mockRejectedValueOnce({ code: 'error', message: 'Not installed.' }).mockResolvedValueOnce(undefined);
    const { calls, u } = make('check', { install });
    await u.start();
    await u.install();
    expect(u.note).toBe('Not installed.');
    expect(u.offered).toEqual(V2);
    await u.install();
    expect(install).toHaveBeenCalledTimes(2);
    expect(calls.check).not.toHaveBeenCalled();
    expect(u.installing).toBe(true);
    expect(u.note).toContain('restarts by itself');
  });

  it('does nothing without an update, or twice at once', async () => {
    const { calls, u } = make('quiet');
    await u.install();
    expect(calls.install).not.toHaveBeenCalled();
    await u.check();
    await Promise.all([u.install(), u.install()]);
    expect(calls.install).toHaveBeenCalledTimes(1);
  });

  it('waits for a running check, so what installs is what is shown', async () => {
    let answer!: (v: UpdateInfo) => void;
    const { calls, u } = make('check', { check: () => new Promise((r) => (answer = r)) });
    await u.start();
    const checking = u.check();
    await u.install();
    expect(calls.install).not.toHaveBeenCalled();
    answer(V3);
    await checking;
    await u.install();
    expect(calls.install).toHaveBeenCalledTimes(1);
  });

  it('saves the chat first when its newest turn still waits for that, and only then', async () => {
    vi.useFakeTimers();
    const did: string[] = [];
    vi.mocked(invoke).mockImplementation(async (cmd: string) => {
      if (cmd !== 'chat_save') return null;
      await new Promise((r) => setTimeout(r, 50));
      did.push('saved');
      return 'chat-1';
    });
    const { u } = make('check', { install: async () => void did.push('installed') });
    await u.start();
    chat.messages = [{ role: 'user', text: 'Warm this up' }];
    const history = (chat as unknown as { history: { turnEnded(): void } }).history;
    try {
      history.turnEnded();
      let done = u.install(() => chat.saveNow());
      await vi.advanceTimersByTimeAsync(100);
      await done;
      expect(did).toEqual(['saved', 'installed']);
      expect(chat.savedId).toBe('chat-1');
      // Nothing waits any more, so nothing is written again.
      u.installing = false;
      done = u.install(() => chat.saveNow());
      await vi.advanceTimersByTimeAsync(2000);
      await done;
      expect(did).toEqual(['saved', 'installed', 'installed']);
    } finally {
      chat.clear();
      vi.mocked(invoke).mockReset().mockResolvedValue(null);
      vi.useRealTimers();
    }
  });

  it('is not held up by a chat that cannot be saved', async () => {
    vi.useFakeTimers();
    for (const save of [() => new Promise<void>(() => {}), () => Promise.reject(new Error('disk'))]) {
      const { calls, u } = make('check');
      await u.start();
      const done = u.install(save);
      expect(u.installing).toBe(true);
      await vi.advanceTimersByTimeAsync(3000);
      await done;
      expect(calls.install).toHaveBeenCalledTimes(1);
    }
    vi.useRealTimers();
  });

  it('tells the person what happens to their chat', () => {
    expect(restartWarning({ keep: true, savedId: 'a' })).toContain('This chat is saved');
    for (const c of [{ keep: false, savedId: 'a' }, { keep: true, savedId: null }, { keep: false, savedId: null }]) {
      expect(restartWarning(c)).toContain('not saved');
    }
  });
});

describe('an AI app at work here through remote control', () => {
  const NOW = 1_800_000_000_000;
  const step = { app: 'Sample Chat', verb: 'crop', about: '' };
  const status = (over: Partial<RemoteStatus>) =>
    ({ phase: 'on', current: null, activity: [], editor: 'photocraft', allow: { save: true }, ...over }) as RemoteStatus;
  /** A step that took 10 seconds and ended this long ago. */
  const ended = (ms: number) => [{ ...step, at: (NOW - ms) / 1000 - 10, outcome: 'done' as const, ms: 10_000 }];

  it('is named while a step runs, and between two steps', () => {
    expect(workingHere(status({ current: { ...step, since: 0 } }), NOW)).toBe('Sample Chat');
    expect(workingHere(status({ activity: ended(60_000) }), NOW)).toBe('Sample Chat');
    expect(workingHere(status({ phase: 'waiting', activity: ended(60_000) }), NOW)).toBe('Sample Chat');
  });

  it('is not named once its last step is five minutes old', () => {
    expect(workingHere(status({ activity: ended(299_000) }), NOW)).toBe('Sample Chat');
    expect(workingHere(status({ activity: ended(300_000) }), NOW)).toBeNull();
    expect(workingHere(status({ activity: ended(301_000) }), NOW)).toBeNull();
  });

  it('is never the app itself, which copies photos after an AI app saved them', () => {
    const own = { ...ended(1000)[0], app: OWN_NAME, verb: 'send_photo' };
    expect(workingHere(status({ activity: [own, ...ended(60_000)] }), NOW)).toBe('Sample Chat');
    expect(workingHere(status({ activity: [own, ...ended(301_000)] }), NOW)).toBeNull();
    const rust = readFileSync(new URL('../src-tauri/src/remote/mod.rs', import.meta.url), 'utf8');
    expect(rust).toContain(`const OWN_NAME: &str = "${OWN_NAME}";`);
  });

  it('is nobody when remote control is off or not on yet, unused or not there', () => {
    for (const phase of ['off', 'sign_in', 'stopping'] as const) {
      expect(workingHere(status({ phase, activity: ended(1000) }), NOW)).toBeNull();
    }
    expect(workingHere(status({}), NOW)).toBeNull();
    expect(workingHere(null, NOW)).toBeNull();
  });

  it('is asked about before an install, with or without a chat', () => {
    expect(needsConfirm([], 'Sample Chat')).toBe(true);
    const alone = restartWarning(null, 'Sample Chat', status({}));
    expect(alone).toContain('Sample Chat is working on this computer');
    expect(alone).toContain('turns on again');
    expect(alone).not.toContain('chat is saved');
    const both = restartWarning({ keep: false, savedId: null }, 'Sample Chat', status({}));
    expect(both).toContain('Sample Chat is working');
    expect(both).toContain('The conversation is not saved.');
  });

  it('says what really becomes of its photos', () => {
    const says = (over: Partial<RemoteStatus>) => restartWarning(null, 'Sample Chat', status(over));
    expect(says({})).toContain('tries to keep');
    expect(says({ allow: { save: false } as RemoteStatus['allow'] })).toContain('without being kept');
    for (const save of [true, false]) {
      expect(says({ editor: 'photoshop', allow: { save } as RemoteStatus['allow'] })).toContain('stay open in Photoshop');
    }
  });
});

describe('what is shown', () => {
  afterEach(() => {
    updates.settings = null;
    updates.update = null;
    updates.later = null;
    updates.installing = false;
    chat.busy = false;
  });
  const banner = (props = {}) => render(UpdateBanner, { props }).body;

  it('is nothing until there is something to say', () => {
    expect(banner()).not.toContain('data-testid');
    updates.settings = says('quiet');
    expect(banner()).not.toContain('data-testid');
  });

  it('asks with a yes and a no', () => {
    updates.settings = says('ask');
    const body = banner();
    expect(body).toContain('data-testid="update-question-yes"');
    expect(body).toContain('data-testid="update-question-no"');
    expect(body).toContain('no install ID');
  });

  it('offers the version with its notes as text, install and later', () => {
    updates.update = { ...V2, notes: '<img src=x onerror=alert(1)> Faster.' };
    const body = banner();
    expect(body).toContain('0.2.0');
    expect(body).toContain('You have 0.1.0');
    expect(body).not.toMatch(/<img/i);
    expect(body).toContain('data-testid="update-install"');
    expect(body).toContain('data-testid="update-later"');
    expect(banner({ showUpdate: false })).not.toContain('data-testid');
  });

  it('asks before an install that closes a chat, and installs at once without one', () => {
    expect(needsConfirm([])).toBe(false);
    expect(needsConfirm([{ role: 'user' }])).toBe(true);
  });

  it('takes no new message while an update installs', () => {
    expect(chat.blocker).not.toContain('update is installing');
    updates.installing = true;
    expect(chat.blocker).toContain('update is installing');
  });

  it('holds the install while a reply is running', () => {
    updates.update = V2;
    chat.busy = true;
    const { body } = render(InstallUpdate, { props: {} });
    expect(body).toContain('Waiting for the reply');
    expect(body).toMatch(/data-testid="update-install"[^>]*disabled/);
    expect(body).not.toContain('data-testid="update-later"');
  });

  it('words why the switch is locked', () => {
    expect(launchCheckLock(null)).toBe('');
    expect(launchCheckLock('offline')).toContain('offline mode');
    expect(launchCheckLock('unreadable')).toContain("can't be read");
    expect(launchCheckLock('nix')).toContain('Nix');
  });
});

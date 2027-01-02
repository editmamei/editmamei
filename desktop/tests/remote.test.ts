import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
const events = vi.hoisted(() => new Map<string, (e: { payload: unknown }) => void>());
vi.mock('../src/lib/window-events', () => ({
  listenHere: async (event: string, heard: (e: { payload: unknown }) => void) => {
    events.set(event, heard);
    return () => events.delete(event);
  }
}));

import { invoke } from '@tauri-apps/api/core';
import Sidebar from '../src/lib/Sidebar.svelte';
import FromConnect from '../src/screens/FromConnect.svelte';
import PhotoFolderCard from '../src/lib/PhotoFolder.svelte';
import Remote from '../src/screens/Remote.svelte';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { remote, settle, settleOne } from '../src/lib/remote-state.svelte';
import { CODE } from '../src/lib/ChatCode.svelte';
import { allowText, CHAT_ADDRESS, entryText, folderText, foundText, inSteps, LEFT, missing, phaseText, sharedText, sleepText, staysText, SWITCHES, when, type Included, type PhotoFolder, type RemoteStatus } from '../src/lib/remote';

const plan = async (has: Included | null) => {
  vi.mocked(invoke).mockResolvedValueOnce(has);
  await remote.ask();
};

describe('the Remote control page', () => {
  // previews.test.ts has the pages of someone who is not.
  beforeEach(() => {
    link.status = { linked: true, message: null } as never;
  });

  it('says what an AI app did in words', () => {
    expect(entryText({ verb: 'open_photo', about: 'beach.jpg' })).toBe('Open photo: beach.jpg');
    expect(entryText({ verb: 'preview', about: '' })).toBe('Preview');
  });

  it('asks for the folders before it can be turned on', () => {
    const asks = (folders: string[], output: string | null) => missing({ folders, output }).map((m) => m.command);
    expect(asks([], null)).toEqual(['remote_add_folder', 'remote_choose_output']);
    expect(asks(['C:\\Photos'], null)).toEqual(['remote_choose_output']);
    expect(asks([], 'C:\\Done')).toEqual(['remote_add_folder']);
    expect(asks(['C:\\Photos'], 'C:\\Done')).toEqual([]);
  });

  describe('how to set it up and use it', () => {
    const page = (over: Partial<RemoteStatus> = {}) => {
      remote.status = {
        available: true,
        phase: 'off',
        computer: 'STUDIO-PC',
        remote: false,
        folders: [],
        output: null,
        activity: [],
        allow: { preview: true, edit: true, save: true, receive: false, send: false },
        editor: 'photocraft',
        has_photoshop: true,
        at_login: false,
        ...over
      } as unknown as RemoteStatus;
      const { body } = render(Remote);
      remote.status = null;
      return body;
    };
    const inOrder = (body: string, parts: string[]) => {
      const at = parts.map((p) => body.indexOf(p));
      expect(at, parts.join(' < ')).not.toContain(-1);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    };
    const ready = { folders: ['C:\\Photos'], output: 'C:\\Done' };

    it('goes from the folders to the chat, in that order', () => {
      const body = page();
      inOrder(body, ['data-testid="remote-setup"', 'data-testid="remote-add"', 'data-testid="remote-choose"', 'data-testid="remote-on"', 'data-testid="remote-from-away"', 'data-testid="remote-settings-note"']);
      expect(body).not.toContain('(done)');
      expect(body).not.toContain('data-testid="remote-shared"');
      expect(page(ready).match(/\(done\)/g)).toHaveLength(2);
    });

    it('says why the folders cannot be changed while it starts', () => {
      const said = (body: string) => body.match(/Turn off Remote control to change the folders\./g) ?? [];
      for (const phase of ['sign_in', 'starting'] as const) expect(said(page({ ...ready, phase })), phase).toHaveLength(2);
      expect(said(page(ready))).toEqual([]);
      // Once it is on, the line above the settings says it.
      expect(said(page({ ...ready, remote: true, phase: 'on' }))).toEqual([]);
    });

    it('keeps the steps until it is on, though this computer has remote control before that', () => {
      const shown = (turns: [RemoteStatus['phase'], boolean][]) => {
        let before = false;
        return turns.map(([phase, has]) => (before = inSteps(before, phase, has)));
      };
      // The first time, with the browser and without it.
      expect(shown([['off', false], ['starting', false], ['sign_in', false], ['sign_in', true], ['starting', true], ['on', true]])).toEqual([true, true, true, true, true, false]);
      expect(shown([['off', false], ['starting', false], ['starting', true], ['on', true]])).toEqual([true, true, true, false]);
      // It did not come on after all: it is in the account now. Later it turns on without the steps.
      expect(shown([['starting', false], ['starting', true], ['off', true], ['starting', true], ['on', true]])).toEqual([true, true, false, false, false]);
      expect(shown([['on', true], ['waiting', true], ['stopping', true], ['off', true]])).toEqual([false, false, false, false]);
      // Another computer took it over.
      expect(shown([['on', true], ['off', false]])).toEqual([false, true]);
    });

    it('shows the steps for a computer without remote control, and not for one that has it', () => {
      for (const phase of ['off', 'sign_in', 'starting'] as const) expect(page({ ...ready, phase }), phase).toContain('data-testid="remote-setup"');
      for (const over of [{ remote: true }, { phase: 'on' }, { phase: 'waiting' }, { phase: 'stopping' }] as const) {
        expect(page({ ...ready, ...over }), JSON.stringify(over)).not.toContain('data-testid="remote-setup"');
      }
    });

    it('leads with the state and then with the chat once this computer has it', () => {
      const body = page({ ...ready, remote: true, phase: 'on' });
      inOrder(body, ['data-testid="remote-off"', 'Now go to the chat', 'data-testid="remote-from-away"', 'data-testid="remote-shared"', 'data-testid="remote-allow"', 'data-testid="remote-activity"']);
      const shared = (b: string) => /<details[^>]*data-testid="remote-shared"[^>]*>/.exec(b)?.[0] ?? '';
      expect(shared(body)).not.toContain('open');
      // What is missing is not hidden.
      expect(shared(page({ remote: true, output: null, folders: ['C:\\Photos'] }))).toContain('open');
    });

    it('has what must be chosen above the button while it is off, and the other settings right under it', () => {
      const body = page({ ...ready, remote: true });
      inOrder(body, ['data-testid="remote-shared"', 'data-testid="remote-on"', 'data-testid="remote-allow"', 'data-testid="remote-editor"', 'data-testid="remote-from-away"', 'data-testid="remote-activity"']);
      for (const over of [{}, { phase: 'on' as const }]) {
        const b = page({ ...ready, remote: true, ...over });
        for (const id of ['shared', 'allow', 'editor', 'at-login-card', 'activity']) expect(b.match(new RegExp(`data-testid="remote-${id}"`, 'g')), id).toHaveLength(1);
      }
    });

    it('does not disable the button for a missing folder: it names what is missing and asks for it', () => {
      const button = (body: string) => /<button[^>]*data-testid="remote-on"[^>]*>[^]*?<\/button>/.exec(body)?.[0] ?? '';
      const need = (body: string) => /data-testid="remote-need"[^>]*>(.*?)<\/span>/s.exec(body)?.[1];
      for (const has of [false, true]) {
        const none = page({ remote: has });
        expect(button(none)).toContain('Choose folders and turn on');
        expect(button(none)).not.toMatch(/\sdisabled(?!:)/);
        expect(need(none)).toContain('a folder of photos to share and a folder for finished photos');
        const one = page({ remote: has, folders: ['C:\\Photos'] });
        expect(button(one)).toContain('Choose a folder and turn on');
        expect(need(one)).not.toContain('to share');
        const all = page({ ...ready, remote: has });
        expect(button(all)).toMatch(/>\s*Turn on\s*</);
        expect(need(all)).toBeUndefined();
      }
      // What turning it on does is said before the click, also while something is missing.
      expect(page()).toContain('Your browser may open');
    });

    it('says what to do in the chat, with the words that stand there', () => {
      for (const body of [page(), page({ ...ready, remote: true, phase: 'on' })]) {
        inOrder(body, [CHAT_ADDRESS, 'same Editmamei account', 'Start a new chat', 'My computer', 'Connect my computer', 'Working on STUDIO-PC']);
        expect(body).toContain('https://connect.editmamei.com/mcp/desktop');
      }
    });

    /** The text with every closed <details> taken out, as the person sees the page. */
    const visible = (body: string) => body.replace(/<details(?![^>]*\sopen)[^]*?<\/details>/g, '');

    it('never hides that the whole home folder is shared', () => {
      const whole_home = 'C:\\Users\\sample';
      for (const over of [{ ...ready }, { ...ready, remote: true }, { ...ready, remote: true, phase: 'on' as const }]) {
        const body = visible(page({ ...over, whole_home }));
        expect(body.match(/holds your whole home folder/g), JSON.stringify(over)).toHaveLength(1);
      }
    });

    it('never hides what went wrong or what became of open photos', () => {
      const said = { ...ready, message: 'It could not start.', kept: 'One photo was kept.', added: 'An old computer was taken out.', trying: true };
      const steps = [{}, { has_key: true, linked: true }, { phase: 'sign_in' as const }];
      const top = [{ remote: true, has_key: true }, { remote: true, has_key: true, phase: 'on' as const }];
      for (const over of [...steps, ...top]) {
        remote.error = 'The folder could not be added.';
        const body = visible(page({ ...said, current: { app: 'Editmamei Chat', verb: 'crop', about: '', since: 0 }, ...over }));
        remote.error = '';
        for (const id of ['message', 'kept', 'added', 'error', 'trying', 'current']) {
          expect(body.match(new RegExp(`data-testid="remote-${id}"`, 'g')), `${id} ${JSON.stringify(over)}`).toHaveLength(1);
        }
      }
    });

    it('says why it lost remote control before the steps to get it again', () => {
      const body = page({ ...ready, has_key: true, linked: true, message: 'Another computer has it now.' });
      expect(body.indexOf('Another computer has it now.')).toBeLessThan(body.indexOf('data-testid="remote-setup"'));
    });

    it('says when the settings can be changed', () => {
      const note = (over: Partial<RemoteStatus>) => /data-testid="remote-settings-note"[^>]*>(.*?)<\/p>/s.exec(page(over))?.[1];
      expect(note({ ...ready, remote: true })).toContain('works without a change');
      expect(note({ ...ready, remote: true })).toContain('The editor and what AI apps may do can be changed only while');
      expect(note({ ...ready, remote: true, has_photoshop: false })).toContain('What AI apps may do can be changed only while');
      expect(note({ ...ready, remote: true, phase: 'on' })).toContain('the editor');
      expect(note({ ...ready, remote: true, phase: 'on', has_photoshop: false })).not.toContain('the editor');
    });

    it('always says what an AI app sees', () => {
      for (const body of [page(), page({ ...ready, remote: true, phase: 'on' })]) {
        expect(body.match(/The photo files stay on this computer unless you switch on\s+sending them/g)).toHaveLength(1);
      }
    });

    it('has a code of the size its address takes, with the three corners a camera looks for', () => {
      expect(CHAT_ADDRESS).toBe('https://chat.editmamei.com');
      expect(CODE).toHaveLength(25);
      for (const row of CODE) expect(row).toMatch(/^[#.]{25}$/);
      const corner = (x: number, y: number) => CODE.slice(y, y + 7).map((r) => r.slice(x, x + 7));
      const eye = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];
      for (const [x, y] of [[0, 0], [18, 0], [0, 18]]) expect(corner(x, y)).toEqual(eye);
      // This drawing was read back as the address. Read a new one with a camera before its sum goes here.
      expect(createHash('sha256').update(CODE.join('')).digest('hex')).toBe('cdb5eb34b7ebdab160d1ab0ad3451aa2cf6351321841078276753cea10629181');
    });

    it('sums up the folders', () => {
      expect(sharedText({ folders: [], output: null })).toBe('No folder shared, no folder for finished photos');
      expect(sharedText({ folders: ['C:\\Photos'], output: 'C:\\Users\\sample\\Done' })).toBe('1 folder shared, finished photos go to Done');
      expect(sharedText({ folders: ['/a', '/b'], output: '/Users/sample/Done/' })).toBe('2 folders shared, finished photos go to Done');
      expect(sharedText({ folders: ['/a'], output: '/' })).toBe('1 folder shared, finished photos go to /');
    });

    it('sums up what is allowed', () => {
      const none = { preview: false, edit: false, save: false, receive: false, send: false };
      expect(allowText(none)).toBe('Only see names and details');
      expect(allowText({ ...none, edit: true })).toBe('Edit');
      expect(allowText({ ...none, preview: true, edit: true, save: true })).toBe('See previews, edit and save');
    });
  });

  it('has a switch for each thing an AI app may do', () => {
    expect(SWITCHES.map((s) => s.key)).toEqual(['preview', 'edit', 'save', 'receive', 'send']);
  });

  it('says the day of anything before today', () => {
    const now = new Date(2026, 4, 10, 15, 0);
    const at = (d: Date) => Math.floor(d.getTime() / 1000);
    expect(when(at(new Date(2026, 4, 10, 9, 5)), now)).not.toContain('May');
    expect(when(at(new Date(2026, 4, 9, 9, 5)), now)).toContain('9');
    expect(when(at(new Date(2026, 4, 9, 9, 5)), now).length).toBeGreaterThan(when(at(new Date(2026, 4, 10, 9, 5)), now).length);
  });

  const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
  const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';

  it('promises to keep only a Windows computer or a Mac awake', () => {
    for (const kept of [WINDOWS, MAC]) expect(sleepText(kept)).toContain('stays awake');
    for (const other of ['Mozilla/5.0 (X11; Linux x86_64)', '']) expect(sleepText(other)).not.toContain('stays awake');
  });

  it('names the system and the place of the icon as the person knows them', () => {
    expect(staysText(true, MAC)).toContain('its icon in the menu bar');
    expect(staysText(true, MAC)).toContain('turns on again when you sign in to your Mac');
    expect(staysText(true, MAC)).not.toMatch(/Windows|clock/);
    expect(staysText(true, WINDOWS)).toContain('its icon by the clock');
    expect(staysText(true, WINDOWS)).not.toMatch(/Mac|menu bar/);
  });

  it('shows a Mac nothing about Windows on the page', () => {
    vi.stubGlobal('navigator', { userAgent: MAC });
    try {
      remote.status = {
        available: true,
        phase: 'off',
        folders: ['/Users/sample/Pictures'],
        output: '/Users/sample/Done',
        activity: [],
        allow: { preview: true, edit: true, save: true, receive: false, send: false },
        editor: 'photoshop',
        has_photoshop: true,
        linked: true,
        remote: true,
        at_login: true
      } as unknown as RemoteStatus;
      const page = render(Remote).body;
      expect(page).toContain('When you sign in to your Mac');
      expect(page).toContain('An icon in the menu bar shows');
      expect(page).not.toMatch(/Windows|by the clock|File Explorer|Recycle Bin/);
    } finally {
      remote.status = null;
      vi.unstubAllGlobals();
    }
  });

  it('says that it goes on with the window closed, and when it is on again', () => {
    for (const on of [true, false, null]) expect(staysText(on)).toContain('window closed');
    expect(staysText(true)).toContain('turns on again when you sign in to Windows');
    expect(staysText(false)).toContain('it is off when the app opens again');
    expect(staysText(null)).not.toContain('sign in to Windows');
  });

  it('is in the sidebar only for a person who has it', async () => {
    const sidebar = () => render(Sidebar, { props: { current: 'home', onselect: () => {} } }).body;
    expect(sidebar()).not.toContain('nav-remote');
    remote.status = { available: false, phase: 'off' } as RemoteStatus;
    expect(sidebar()).not.toContain('nav-remote');
    remote.status = { available: true, phase: 'off', linked: false } as RemoteStatus;
    expect(sidebar()).not.toContain('nav-remote');
    await plan({ computer: true, storage: true });
    expect(sidebar()).toContain('nav-remote');
    // An account that cannot be asked just now has what it had.
    await plan(null);
    expect(sidebar()).toContain('nav-remote');
    await plan({ computer: false, storage: false });
    expect(sidebar()).not.toContain('nav-remote');
    // A computer that is in the account can always be turned off and taken out.
    remote.status = { available: true, phase: 'off', linked: true } as RemoteStatus;
    expect(sidebar()).toContain('nav-remote');
    remote.status = null;
  });

  it('names the plan of the account for as long as the person is signed in', async () => {
    await plan({ computer: true, storage: true, plan: 'Sample Plan' });
    expect(remote.plan).toBe('Sample Plan');
    // An account that cannot be asked just now has what it had.
    await plan(null);
    expect(remote.plan).toBe('Sample Plan');
    link.status = { linked: false, message: null } as never;
    expect(remote.plan).toBeNull();
    link.status = { linked: true, message: null } as never;
    await plan({ computer: true, storage: true });
    expect(remote.plan).toBeNull();
  });

  it('can be left off while it is about to try again by itself', async () => {
    await plan({ computer: true, storage: true });
    const page = (trying: boolean) => {
      remote.status = {
        available: true,
        phase: 'off',
        trying,
        folders: [],
        activity: [],
        allow: { preview: true, edit: true, save: true, receive: false, send: false }
      } as unknown as RemoteStatus;
      const { body } = render(Remote);
      remote.status = null;
      return body;
    };
    expect(page(true)).toContain('data-testid="remote-leave-off"');
    expect(page(false)).not.toContain('data-testid="remote-leave-off"');
  });

  describe('with several computers in the account', () => {
    const status = (over: Partial<RemoteStatus>) =>
      ({
        available: true,
        phase: 'off',
        linked: true,
        has_key: true,
        remote: false,
        folders: ['C:\\Photos'],
        output: 'C:\\Done',
        activity: [],
        allow: { preview: true, edit: true, save: true, receive: false, send: false },
        at_login: false,
        ...over
      }) as unknown as RemoteStatus;
    /** What each call to turn it on said about taking it over. */
    const on = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([c]) => c === 'remote_turn_on')
        .map(([, args]) => (args as { takeOver: boolean }).takeOver);
    /** The account's answer comes first, then that of turning it on. Null: the account could not be asked. */
    const press = async (has: Included | null) => {
      vi.mocked(invoke).mockClear();
      vi.mocked(invoke).mockResolvedValueOnce(has);
      await remote.turnOn();
    };
    const has = (remote_on?: string | null): Included => ({ computer: true, storage: true, remote_on });
    const question = () => /data-testid="remote-take-over"[^>]*>.*?<p>(.*?)<\/p>/s.exec(render(Remote).body)?.[1];
    beforeEach(() => {
      remote.status = status({});
      vi.mocked(invoke).mockReset();
      vi.mocked(invoke).mockImplementation(async (c) => (c === 'remote_turn_on' ? status({ remote: true }) : null));
      return () => {
        void remote.takeOver(false);
        remote.status = null;
        vi.mocked(invoke).mockReset();
        vi.mocked(invoke).mockImplementation(async () => null);
      };
    });

    it('names the computer that would lose remote control, and does nothing before a yes', async () => {
      await press(has('Sample PC'));
      expect(on()).toEqual([]);
      expect(question()).toContain('"Sample PC" has remote control now');
      await remote.takeOver(false);
      expect(on()).toEqual([]);
      expect(question()).toBeUndefined();
      await press(has('Sample PC'));
      await remote.takeOver(true);
      expect(on()).toEqual([true]);
      expect(question()).toBeUndefined();
    });

    it('asks nothing when no other computer has it, or this one does', async () => {
      await press(has(null));
      expect(on()).toEqual([true]);
      remote.status = status({ remote: true });
      vi.mocked(invoke).mockClear();
      await remote.turnOn();
      expect(vi.mocked(invoke).mock.calls).toEqual([['remote_turn_on', { takeOver: false }]]);
    });

    it('asks as well when the account did not answer, or not about that', async () => {
      // What it said before is no answer now.
      await plan(has(null));
      await press(null);
      expect(on()).toEqual([]);
      expect(question()).toContain('did not say whether another one has it');
      await press(has());
      expect(on()).toEqual([]);
      expect(question()).toContain('did not say whether another one has it');
      await remote.takeOver(true);
      expect(on()).toEqual([true]);
    });

    it('asks when the app knows better than the page that this computer lost it', async () => {
      remote.status = status({ remote: true });
      vi.mocked(invoke).mockImplementation(async (c, args) => {
        if (c === 'remote_status') return status({ remote: false });
        if (c !== 'remote_turn_on') return null;
        if ((args as { takeOver: boolean }).takeOver) return status({ remote: true });
        throw { code: 'take_over', message: 'Another computer may have it.' };
      });
      await remote.turnOn();
      expect(remote.error).toBe('');
      expect(question()).toContain('another one has it');
      await remote.takeOver(true);
      expect(on()).toEqual([false, true]);
    });

    describe('a status that was asked for earlier', () => {
      const before = status({ remote: true, folders: [] });
      const after = status({ remote: true, folders: ['C:\\Photos'] });
      /** Asks for the status, and gives the function that answers it. */
      const ask = () => {
        let answer!: (s: RemoteStatus) => void;
        vi.mocked(invoke).mockImplementationOnce(() => new Promise((r) => (answer = r as typeof answer)));
        const done = remote.refresh();
        return async (s: RemoteStatus) => {
          answer(s);
          await done;
        };
      };

      it('does not take away the folder that was added since', async () => {
        remote.status = before;
        const late = ask();
        vi.mocked(invoke).mockResolvedValueOnce(after);
        await remote.call('remote_add_folder');
        await late(before);
        expect(remote.status?.folders).toEqual(['C:\\Photos']);
      });

      it('does not replace what the app told since, or a later look', async () => {
        vi.mocked(invoke).mockResolvedValue(null);
        const stop = remote.start();
        remote.status = before;
        let late = ask();
        events.get('remote://status')!({ payload: after });
        await late(before);
        expect(remote.status?.folders).toEqual(['C:\\Photos']);
        stop();

        remote.status = before;
        late = ask();
        await ask()(after);
        await late(before);
        expect(remote.status?.folders).toEqual(['C:\\Photos']);
      });

      it('counts when nothing newer came', async () => {
        remote.status = before;
        await ask()(after);
        expect(remote.status?.folders).toEqual(['C:\\Photos']);
      });
    });

    describe('with folders still to choose', () => {
      type Answer = Partial<RemoteStatus> | Included | Error;
      const press = async (start: Partial<RemoteStatus>, answers: Record<string, Answer>) => {
        remote.status = status({ remote: true, folders: [], output: null, whole_home: null, ...start });
        vi.mocked(invoke).mockClear();
        vi.mocked(invoke).mockImplementation(async (c) => {
          const a = answers[c as string];
          if (a instanceof Error) throw a;
          return a ? { ...remote.status, ...a } : null;
        });
        await remote.chooseAndTurnOn();
        return vi.mocked(invoke).mock.calls.map((c) => c[0]);
      };
      const folder = { remote_add_folder: { folders: ['C:\\Photos'] } };
      const output = { remote_choose_output: { output: 'C:\\Done' } };
      const on = { remote_turn_on: { phase: 'on' as const } };

      it('asks for each and then turns it on, in one go', async () => {
        expect(await press({}, { ...folder, ...output, ...on })).toEqual(['remote_add_folder', 'remote_choose_output', 'remote_turn_on']);
        expect(await press({ folders: ['C:\\Photos'] }, { ...output, ...on })).toEqual(['remote_choose_output', 'remote_turn_on']);
        expect(await press({ folders: ['C:\\Photos'], output: 'C:\\Done' }, on)).toEqual(['remote_turn_on']);
        expect(vi.mocked(invoke).mock.calls).toEqual([['remote_turn_on', { takeOver: false }]]);
      });

      it('takes it from no other computer without asking, also the first time', async () => {
        const elsewhere = { remote_included: { computer: true, storage: true, remote_on: 'Sample PC' } };
        expect(await press({ remote: false }, { ...folder, ...output, ...on, ...elsewhere })).toEqual(['remote_add_folder', 'remote_choose_output', 'remote_included']);
        expect(remote.takesOver?.from).toBe('Sample PC');
        expect(remote.status?.phase).toBe('off');
        await remote.takeOver(true);
        expect(vi.mocked(invoke).mock.calls.at(-1)).toEqual(['remote_turn_on', { takeOver: true }]);
      });

      it('stays off when a window is closed or a folder is refused', async () => {
        expect(await press({}, { remote_add_folder: {}, ...output, ...on })).toEqual(['remote_add_folder']);
        expect(remote.error).toBe('');
        expect(await press({}, { ...folder, remote_choose_output: {}, ...on })).toEqual(['remote_add_folder', 'remote_choose_output']);
        expect(await press({}, { ...folder, remote_choose_output: new Error('Choose another place.'), ...on })).toEqual(['remote_add_folder', 'remote_choose_output']);
        expect(remote.error).toContain('Choose another place.');
        remote.error = '';
      });

      it('lets the person read about a whole home folder first, once', async () => {
        const whole_home = 'C:\\Users\\sample';
        expect(await press({}, { remote_add_folder: { folders: [whole_home], whole_home }, ...output, ...on })).toEqual(['remote_add_folder', 'remote_choose_output']);
        expect(remote.error).toContain('whole home folder');
        // Finished photos in it share it as well.
        expect(await press({ folders: ['C:\\Photos'] }, { remote_choose_output: { output: whole_home, whole_home }, ...on })).toEqual(['remote_choose_output']);
        expect(remote.error).toContain('whole home folder');
        // It was shared before, so the note was on the page.
        expect(await press({ folders: [whole_home], whole_home }, { ...output, ...on })).toEqual(['remote_choose_output', 'remote_turn_on']);
        expect(await press({ folders: [whole_home], output: 'C:\\Done', whole_home }, on)).toEqual(['remote_turn_on']);
        expect(remote.error).toBe('');
      });
    });

    it('drops the question when the person signs out', async () => {
      await press(has('Sample PC'));
      link.status = { linked: false, message: null } as never;
      expect(remote.takesOver).toBeNull();
      await remote.takeOver(true);
      expect(on()).toEqual([]);
    });

    it('says that a computer of the same name may be this one', async () => {
      remote.status = status({ computer: 'STUDIO-PC' });
      await press(has('STUDIO-PC'));
      expect(question()).toContain('It may be this one');
    });

    it('lets the person delete the key of a computer that was taken out of the account', async () => {
      const page = () => render(Remote).body;
      await plan(has(null));
      remote.status = status({ linked: false, has_key: true });
      expect(remote.toForget).toBe(true);
      expect(page()).toContain('Its key is still kept here');
      expect(page()).toContain('data-testid="remote-forget"');
      // Also where the page itself is not shown.
      await plan({ computer: false, storage: false });
      expect(remote.shown).toBe(false);
      expect(page()).toContain('data-testid="remote-forget"');
      remote.error = 'The key could not be removed.';
      expect(page()).toContain('The key could not be removed.');
      remote.error = '';
      remote.status = status({ linked: false, has_key: false });
      expect(remote.toForget).toBe(false);
      expect(page()).not.toContain('data-testid="remote-forget"');
    });

    it('shows what adding this computer did, on both pages', () => {
      remote.status = status({ added: '"Old PC" was taken out of it.' });
      for (const page of [Remote, FromConnect]) expect(render(page).body).toContain('Old PC');
    });

    it('says beforehand what may happen when the account did not say who has it', async () => {
      const says = () => render(Remote).body.includes('it ends there');
      await plan({ computer: true, storage: true });
      expect(says()).toBe(true);
      await plan({ computer: true, storage: true, remote_on: null });
      expect(says()).toBe(false);
      await plan({ computer: true, storage: true, remote_on: 'Sample PC' });
      expect(says()).toBe(false);
      expect(render(Remote).body).toContain('"Sample PC" has Remote control now');
      await plan({ computer: true, storage: true });
      remote.status = status({ remote: true });
      expect(says()).toBe(false);
    });

    it('does not offer to start with the computer where it has no remote control', () => {
      const box = () => /<input[^>]*data-testid="remote-at-login"[^>]*>/.exec(render(Remote).body)?.[0] ?? '';
      expect(box()).toContain('disabled');
      expect(render(Remote).body).toContain('for your photos, without Remote control');
      remote.status = status({ remote: true });
      expect(box()).not.toContain('disabled');
    });
  });

  it('warns about a shared home folder, and only then', async () => {
    await plan({ computer: true, storage: true });
    const page = (whole_home: string | null) => {
      remote.status = {
        available: true,
        phase: 'off',
        message: null,
        trying: false,
        kept: null,
        added: null,
        computer: 'STUDIO-PC',
        linked: false,
        has_key: false,
        remote: false,
        folders: ['C:\\Users\\sample'],
        output: null,
        whole_home,
        allow: { preview: true, edit: true, save: true, receive: false, send: false },
        editor: 'photocraft',
        open_too: true,
        has_photoshop: true,
        at_login: null,
        current: null,
        activity: [],
        photo_folder: null
      };
      const { body } = render(Remote);
      remote.status = null;
      return body;
    };
    expect(page(null)).not.toContain('remote-whole-home');
    const warned = page('C:\\Users\\sample');
    expect(warned).toContain('remote-whole-home');
    expect(warned).toContain('C:\\Users\\sample holds your whole home folder');
  });

  it('lets the person choose what does the edits, and what is open in Photoshop only there', async () => {
    await plan({ computer: true, storage: true });
    const page = (over: Partial<RemoteStatus>) => {
      remote.status = {
        available: true,
        phase: 'off',
        folders: [],
        activity: [],
        allow: { preview: true, edit: true, save: true, receive: false, send: false },
        editor: 'photocraft',
        open_too: true,
        has_photoshop: true,
        at_login: null,
        ...over
      } as RemoteStatus;
      const { body } = render(Remote);
      remote.status = null;
      return body;
    };
    const input = (body: string, id: string) => new RegExp(`<input[^>]*data-testid="${id}"[^>]*>`).exec(body)?.[0] ?? '';
    const craft = page({});
    // The setting is where an editor is named, not the description.
    const intro = (body: string) => /<p[^>]*>([^<]*)<\/p>/.exec(body.slice(body.indexOf('</h1>')))?.[1];
    expect(intro(craft)).toContain('the software on this computer does the editing');
    expect(input(craft, 'remote-editor-photocraft')).toContain('checked');
    expect(input(craft, 'remote-editor-photoshop')).not.toContain('checked');
    expect(craft).not.toContain('remote-open-too');
    const shop = page({ editor: 'photoshop' });
    expect(intro(shop)).toBe(intro(craft));
    expect(input(shop, 'remote-open-too')).toContain('checked');
    expect(input(page({ editor: 'photoshop', open_too: false }), 'remote-open-too')).not.toContain('checked');
    // Only while it is off, and only where there is a Photoshop.
    for (const id of ['remote-editor-photoshop', 'remote-open-too']) {
      expect(input(shop, id)).not.toContain('disabled');
      expect(input(page({ editor: 'photoshop', phase: 'on' }), id)).toContain('disabled');
    }
    expect(page({ has_photoshop: false })).not.toContain('remote-editor');
    expect(page({ editor: 'photoshop', phase: 'stopping' })).toContain('stay open on this computer');
  });

  it('never calls a lost connection "On"', () => {
    expect(phaseText('waiting')).toBe('Reconnecting');
  });

  const folder = (over: Partial<PhotoFolder>): PhotoFolder => ({
    stage: 'on',
    folder: 'C:\\Users\\sample\\Editmamei Photos',
    message: null,
    photos: 12,
    question: null,
    found: null,
    left: [],
    left_count: 0,
    rev: 1,
    at_login: false,
    ...over
  });
  /** The Cloud photos page, or only the card of the folder on it. */
  const folderCard = (over: Partial<PhotoFolder> | null, linked = true, page: typeof FromConnect | typeof PhotoFolderCard = PhotoFolderCard) => {
    remote.status = {
      available: true,
      phase: 'off',
      message: null,
      trying: false,
      kept: null,
      computer: 'STUDIO-PC',
      added: null,
      linked,
      has_key: linked,
      remote: linked,
      folders: [],
      output: null,
      whole_home: null,
      allow: { preview: true, edit: true, save: true, receive: false, send: false },
      editor: 'photocraft',
      open_too: true,
      has_photoshop: true,
      at_login: false,
      current: null,
      activity: [],
      photo_folder: over && folder(over)
    };
    const { body } = render(page as typeof FromConnect);
    remote.status = null;
    return body;
  };
  const button = (body: string, id: string) => new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`).exec(body)?.[0] ?? '';

  const photosPage = (over: Partial<PhotoFolder> | null, linked = true) => folderCard(over, linked, FromConnect);
  const tabOf = (body: string, id: string) => button(body, `photo-tab-${id}`);

  it('shows the photos of the account on every computer, also one that is not in the account', async () => {
    await plan({ computer: true, storage: true });
    for (const body of [photosPage(null), photosPage(null, false), photosPage({ stage: 'off' }, false)]) {
      expect(body).toContain('data-testid="photos-frame"');
      expect(tabOf(body, 'photos')).toContain('aria-pressed="true"');
      expect(tabOf(body, 'exports')).not.toBe('');
    }
    expect(tabOf(photosPage(null), 'folder')).toBe('');
    expect(tabOf(photosPage({ stage: 'off' }), 'folder')).not.toBe('');
  });

  it('says on the first part of the page that the folder waits for an answer', async () => {
    await plan({ computer: true, storage: true });
    expect(photosPage({})).not.toContain('photo-folder-waits');
    expect(photosPage({ message: 'The disk is full.' })).toContain('The disk is full.');
    expect(photosPage({ left_count: 1 })).toContain('photo-folder-waits');
  });

  it('is turned on in one step, also by someone who never used remote control', async () => {
    await plan({ computer: true, storage: true });
    const card = folderCard({ stage: 'off' }, false);
    expect(button(card, 'photo-folder-on')).not.toContain('disabled=""');
    expect(card).toContain('Your browser may open');
    const waiting = folderCard({ stage: 'sign_in' }, false);
    expect(waiting).toContain('photo-folder-cancel');
    expect(waiting).toContain('Finish signing in in your browser');
  });

  it('adds the computer again from the folder, without turning it off', async () => {
    await plan({ computer: true, storage: true });
    const message = 'This computer is not in your account any more.';
    const out = folderCard({ stage: 'waiting', message }, false);
    expect(button(out, 'photo-folder-add-again')).not.toBe('');
    expect(button(out, 'photo-folder-again')).toBe('');
    expect(button(out, 'photo-folder-add-cancel')).toBe('');
    remote.busy = 'remote_folder_sign_in';
    expect(button(folderCard({ stage: 'waiting', message }, false), 'photo-folder-add-cancel')).not.toBe('');
    remote.busy = '';
    const slow = folderCard({ stage: 'waiting', message: 'Editmamei Connect could not be reached.' });
    expect(button(slow, 'photo-folder-add-again')).toBe('');
    expect(button(slow, 'photo-folder-again')).not.toBe('');
  });

  it('says when the plan has no storage, and is not there at all without the plan', async () => {
    await plan({ computer: true, storage: false });
    expect(button(folderCard({ stage: 'off' }), 'photo-folder-on')).toContain('disabled=""');
    expect(folderCard({ stage: 'off' })).toContain('does not include photo storage');
    await plan({ computer: false, storage: false });
    expect(photosPage({ stage: 'off' }, false)).not.toMatch(/photo-(folder|tab-folder)/);
    // One that is on stays, so that it can be turned off.
    expect(tabOf(photosPage({}), 'folder')).not.toBe('');
    await plan({ computer: true, storage: true });
  });

  it('keeps what went wrong with the folder off the page of remote control', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('The folder could not be made.'));
    await remote.call('remote_folder_on');
    expect(remote.error).toBe('');
    expect(folderCard({ stage: 'off' })).toContain('The folder could not be made.');
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await remote.call('remote_folder_on');
    expect(remote.folderError).toBe('');
  });

  it('unticks a switch that was refused, and leaves one that was taken', async () => {
    const status = (over: Partial<PhotoFolder>) => ({ available: true, at_login: false, photo_folder: folder(over) }) as unknown as RemoteStatus;
    remote.status = status({});
    const box = { checked: true };
    const change = () => settle(box, remote.setFolderAtLogin(box.checked), () => remote.status?.photo_folder?.at_login);
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Windows did not save that choice.'));
    await change();
    expect(box.checked).toBe(false);
    expect(remote.folderError).toContain('did not save');

    box.checked = true;
    vi.mocked(invoke).mockResolvedValueOnce(status({ at_login: true }));
    await change();
    expect(box.checked).toBe(true);

    // Switching it off can be refused too.
    box.checked = false;
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Windows did not save that choice.'));
    await change();
    expect(box.checked).toBe(true);
    remote.status = null;
    remote.folderError = '';
  });

  it('marks the editor in force again when another was refused', async () => {
    const status = (editor: string) => ({ available: true, editor }) as unknown as RemoteStatus;
    remote.status = status('photoshop');
    const boxes = [
      { value: 'photoshop', checked: false },
      { value: 'photocraft', checked: true }
    ];
    const marked = () => boxes.filter((b) => b.checked).map((b) => b.value);
    const change = () => settleOne(boxes, remote.setEditor('photocraft', true), () => remote.status?.editor);
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Your choices could not be saved.'));
    await change();
    expect(marked()).toEqual(['photoshop']);

    vi.mocked(invoke).mockResolvedValueOnce(status('photocraft'));
    await change();
    expect(marked()).toEqual(['photocraft']);
    remote.status = null;
    remote.error = '';
  });

  it('settles every switch that can be refused', () => {
    for (const page of ['screens/Remote.svelte', 'lib/PhotoFolder.svelte']) {
      const source = readFileSync(new URL(`../src/${page}`, import.meta.url), 'utf8');
      const boxes = source.split('<input').slice(1).filter((i) => i.includes('type="checkbox"'));
      expect(boxes.length, page).toBeGreaterThan(0);
      for (const box of boxes) expect(box.slice(0, box.indexOf('/>')), page).toContain('settle(e.currentTarget, ');
    }
  });

  it('asks before many photos go, and says which side they are gone from', () => {
    expect(folderCard({})).not.toContain('photo-folder-question');
    const trash = folderCard({ question: { kind: 'trash', count: 24, of: 7 } });
    expect(trash).toContain('24 photos are gone from the folder');
    expect(trash).toContain('Bring them back');
    const remove = folderCard({ question: { kind: 'remove', count: 24, of: 7 } });
    expect(remove).toContain('24 photos are gone from your account');
    expect(remove).toContain('Keep what is here');
    expect(remove).toContain('Downloaded ones go to the Recycle Bin, or stay if Windows cannot put them there');
    // Fewer can be left of a question that has no answer yet.
    const one = folderCard({ question: { kind: 'remove', count: 1, of: 7 } });
    expect(one).toContain('1 photo is gone from your account. Remove it from this computer too?');
    expect(one).toContain('Remove it here');
    const back = folderCard({ question: { kind: 'trash', count: 1, of: 7 } });
    expect(back).toContain('1 photo is gone from the folder. Move it to the trash of your account too?');
    expect(back).toContain('Bring it back');
  });

  it('answers the question that was on the page', async () => {
    const q = { kind: 'trash', count: 24, of: 7 } as const;
    await remote.answerFolder(false, q);
    expect(invoke).toHaveBeenLastCalledWith('remote_folder_answer', { yes: false, question: q });
  });

  it('asks what to do with photos that are in the folder already', async () => {
    const found = { photos: 240, bytes: 3_100_000_000, of: 7 };
    const card = folderCard({ stage: 'off', found });
    expect(card).toContain('This folder has 240 photos (3.1 GB)');
    expect(card).toContain('a photo you delete in one is deleted in the other');
    expect(card).toContain('Here it goes to the Recycle Bin, or stays if Windows cannot put it there. In your account it goes to the trash');
    expect(button(card, 'photo-folder-on')).toContain('disabled=""');
    for (const what of ['add', 'inside', 'no'] as const) {
      expect(button(card, `photo-folder-found-${what}`)).not.toBe('');
      await remote.mergeFolder(what, found);
      expect(invoke).toHaveBeenLastCalledWith('remote_folder_merge', { what, of: 7 });
    }
    // Each button does what it says, and for the photos that the page showed.
    const source = readFileSync(new URL('../src/lib/PhotoFolder.svelte', import.meta.url), 'utf8');
    const buttons = [...source.matchAll(/<button\b[^]*?<\/button>/g)].map(([b]) => b).filter((b) => b.includes('photo-folder-found-'));
    const does = buttons.map((b) => [/data-testid="photo-folder-found-(\w+)"/.exec(b)?.[1], /onclick=\{\(\) => void remote\.mergeFolder\('(\w+)', found\)\}/.exec(b)?.[1]]);
    expect(does).toEqual([['add', 'add'], ['inside', 'inside'], ['no', 'no']]);
    ['Add them', 'Use a new folder inside it', 'Cancel'].forEach((text, i) => expect(buttons[i]).toContain(text));
    expect(folderCard({ stage: 'off' })).not.toContain('photo-folder-found');
    expect(foundText({ photos: 1, bytes: 20, of: 1 })).toContain('1 photo (1 MB). Add it');
    expect(foundText({ photos: 2, bytes: 999_900_000, of: 1 })).toContain('(1 GB)');
  });

  it('names the files that are only here, with the reason, and counts the others', () => {
    const body = folderCard({ left: [{ file: 'Trip\\notes.txt', why: 'kind' }], left_count: 3 });
    expect(body).toContain('notes.txt');
    expect(body).toContain(LEFT.kind);
    expect(body).toContain('And 2 more');
    expect(folderCard({ left: [{ file: 'a.jpg', why: 'no_bin' }], left_count: 1 })).toContain('cannot move it to the Recycle Bin');
    expect(folderCard({ left: [{ file: 'a.jpg', why: 'in_use' }], left_count: 1 })).toContain('It is in use here, so it stays for now');
  });

  it('never calls a folder that waits on', () => {
    expect(folderText({ stage: 'waiting', photos: 3 })).toBe('Waiting');
    expect(folderText({ stage: 'on', photos: 1 })).toBe('On, 1 photo');
  });
});

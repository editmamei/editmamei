import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pingFromStatus } from '../src/lib/tool-names';
import type { ClientReport } from '../src/lib/cli';
import { describeCall, baseName } from '../src/lib/chat/describe';
import {
  activationFailure,
  activationSentence,
  editorConnected,
  engineErrorSentence,
  formatDate,
  gettingStarted,
  isLinux,
  keychainName,
  licenseNote,
  licenseReasonSentence,
  NO_EDITOR_LINE,
  NO_EDITOR_LINE_LINUX,
  noEditorIn,
  proUnlocked,
  thinkingText,
  visibleClients,
  type StartInput
} from '../src/lib/guidance';

const client = (id: ClientReport['id'], over: Partial<ClientReport> = {}): ClientReport => ({
  id,
  name: id === 'claude_desktop' ? 'Claude Desktop' : 'Cursor',
  detected: true,
  registered: true,
  entry: 'npx',
  ...over
});

const base = (over: Partial<StartInput> = {}): StartInput => ({
  engine: { status: 'ready', error: '' },
  editor: 'Photoshop',
  ping: { isError: false },
  clients: [client('claude_desktop', { entry: 'desktop-launcher' })],
  clientIsCurrent: (c) => c.entry === 'desktop-launcher',
  chat: { provider: 'ollama', loaded: true, blocker: '' },
  ...over
});

describe('engineErrorSentence', () => {
  it('turns an SDK timeout into a sentence with the action', () => {
    const s = engineErrorSentence('MCP error -32001: Request timed out');
    expect(s).toContain('did not answer in time');
    expect(s).toContain('Restart engine');
  });
  it('turns a closed connection or an exit into a sentence', () => {
    expect(engineErrorSentence('MCP error -32000: Connection closed')).toContain('stopped');
    expect(engineErrorSentence('The engine process exited.')).toContain('stopped');
  });
  it('keeps an unknown reason but still names the action', () => {
    const s = engineErrorSentence('spawn failed.');
    expect(s).toContain('(spawn failed)');
    expect(s).toContain('Restart engine');
  });
  it('has a sentence for no text at all', () => {
    expect(engineErrorSentence('')).toContain('Restart engine');
  });
});

describe('activationSentence (F02)', () => {
  it("keeps the engine's sentence and drops its log lines", () => {
    const out =
      "Activation failed: That isn't an Editmamei license key. Keys look like EDIT-XXXX; copy yours again.\n" +
      '[2026-12-05T12:28:02.438Z] [ERROR] [CLI] activate failed: invalid_license\n';
    expect(activationSentence(out)).toBe("That isn't an Editmamei license key. Keys look like EDIT-XXXX; copy yours again.");
  });
  it('is null when only log lines or nothing came back', () => {
    expect(activationSentence('[2026-12-05T12:28:02.438Z] [ERROR] [CLI] activate failed: x\r\n')).toBeNull();
    expect(activationSentence('')).toBeNull();
    expect(activationSentence('Activation failed:')).toBeNull();
  });
});

describe('gettingStarted', () => {
  it('is all done when everything is set up', () => {
    const steps = gettingStarted(base());
    expect(steps.map((s) => s.state)).toEqual(['done', 'done', 'done']);
    expect(steps.map((s) => s.action.label)).toEqual(['Restart engine', 'Check again', 'Go to AI providers']);
  });
  it('shows the engine problem in plain words and waits on the editor', () => {
    const steps = gettingStarted(base({ engine: { status: 'error', error: 'The engine process exited.' }, ping: null }));
    expect(steps[0].state).toBe('problem');
    expect(steps[0].detail).toContain('Restart engine');
    expect(steps[1].state).toBe('todo');
  });
  it('says Restarting while a restart runs, even if the engine still reports ready (F09)', () => {
    const steps = gettingStarted(base({ engine: { status: 'ready', error: '', restarting: true } }));
    expect(steps[0]).toMatchObject({ state: 'checking', detail: 'Restarting the editing engine...' });
    expect(steps[0].action.label).toBe('Restarting...');
    expect(steps[1]).toMatchObject({ state: 'checking', detail: 'Waiting for the editing engine.' });
  });
  it('reads connected:false from a ping that did not fail (the editor closed or not installed)', () => {
    const closed = gettingStarted(base({ ping: { isError: false, data: { connected: false } } }))[1];
    expect(closed.state).toBe('problem');
    expect(closed.detail).toContain('not open');
    expect(gettingStarted(base({ ping: { isError: false, data: { connected: true, version: '28.0.0' } } }))[1].state).toBe('done');
    expect(editorConnected({ isError: false, data: { connected: false } })).toBe(false);
    expect(editorConnected({ isError: false, data: null })).toBe(true);
    expect(editorConnected({ isError: true, data: { connected: true } })).toBe(false);
  });
  it('says the editor is not open when the ping fails, with the editor named', () => {
    const ps = gettingStarted(base({ ping: { isError: true } }))[1];
    expect(ps.state).toBe('problem');
    expect(ps.title).toBe('Photoshop open');
    const gimp = gettingStarted(base({ editor: 'GIMP', ping: { isError: true } }))[1];
    expect(gimp.title).toBe('GIMP open');
    expect(gimp.detail).toContain('GIMP');
    expect(gimp.detail).not.toContain('Photoshop');
  });
  it('says that an editor is still starting, and not that it is closed', () => {
    const status = (note: string) => pingFromStatus({ isError: false, text: '', data: { editors: [{ editor: 'gimp', loaded: true }], unreachable: [note] } }, 'GIMP');
    // What `status` says of an editor that takes longer than it waits, and GIMP's own words when it answers sooner.
    const src = (file: string) => readFileSync(resolve(__dirname, '../../src', file), 'utf8');
    const words = {
      'did not answer in time (it may still be starting, or be busy or have a dialog open)': 'verbs/module.ts',
      'GIMP is still starting.': 'backends/gimp/session.ts',
      'GIMP is restarting after stopping unexpectedly.': 'backends/gimp/session.ts'
    };
    for (const [said, file] of Object.entries(words)) {
      expect(src(file)).toContain(said);
      const step = gettingStarted(base({ editor: 'GIMP', ping: status(`GIMP: ${said}`) }))[1];
      expect(step.state).toBe('checking');
      expect(step.detail).toContain('GIMP has not answered yet');
    }
    expect(gettingStarted(base({ editor: 'GIMP', ping: status('GIMP: no answer') }))[1].state).toBe('problem');
  });
  /** The ways to an AI, each by itself. */
  const ways = (i: StartInput) => gettingStarted(i)[2].ways!;
  it('checks while the status loads and is done only when an app uses this one', () => {
    expect(ways(base({ clients: null })).apps).toMatchObject({ state: 'checking', detail: 'Checking your AI apps...' });
    const none = ways(base({ clients: [client('cursor')] })).apps;
    expect(none.state).toBe('todo');
    expect(none.detail).toContain('Settings, then AI apps');
    const two = ways(
      base({ clients: [client('claude_desktop', { entry: 'desktop-launcher' }), client('cursor', { entry: 'desktop-launcher' })] })
    ).apps;
    expect(two.detail).toBe('Claude Desktop and Cursor use Editmamei Desktop.');
  });
  it('ignores an app that is set up but not found on this computer', () => {
    expect(ways(base({ clients: [client('cursor', { entry: 'desktop-launcher', detected: false })] })).apps.state).toBe('todo');
  });
  it('needs one AI, an app or the chat, and says which there is', () => {
    const chatOff = { provider: 'editmamei', loaded: true, blocker: 'Sign in to use Editmamei AI.', signIn: true } as const;
    const ai = (over: Partial<StartInput>) => {
      const steps = gettingStarted(base(over));
      expect(steps.map((s) => s.id)).toEqual(['engine', 'editor', 'ai']);
      return steps[2];
    };
    const [app, otherApp] = [[client('claude_desktop', { entry: 'desktop-launcher' })], [client('cursor')]];
    const APP = 'Claude Desktop uses Editmamei Desktop.';
    const CHAT = 'Chat is ready, using Ollama on this computer.';
    expect(ai({ clients: app, chat: chatOff })).toMatchObject({ state: 'done', detail: APP });
    for (const clients of [otherApp, [], null]) expect(ai({ clients })).toMatchObject({ state: 'done', detail: CHAT });
    expect(ai({ clients: app })).toMatchObject({ state: 'done', detail: `${APP} ${CHAT}` });

    const neither = ai({ clients: otherApp, chat: chatOff });
    expect(neither).toMatchObject({ state: 'todo', action: { id: 'signin' }, secondary: { id: 'setup' } });
    expect(neither.detail).toMatch(/AI apps.*Or use the chat here\. Sign in to use Editmamei AI\./);

    // No app to set up: signing in to the chat comes first, and nothing leads to the list of apps.
    const noApp = ai({ clients: [], chat: chatOff });
    expect(noApp).toMatchObject({ state: 'todo', action: { id: 'signin' }, secondary: { id: 'models' } });
    expect(noApp.detail).toBe('Sign in to use Editmamei AI. No supported AI app was found on this computer.');

    expect(ai({ clients: null, chat: chatOff }).state).toBe('checking');
    expect(ai({ clients: [], chat: { ...chatOff, loaded: false } }).state).toBe('checking');
  });
  it('reads the chat step from the provider and the blocker', () => {
    expect(ways(base({ chat: { provider: 'ollama', loaded: false, blocker: 'Looking for Ollama...' } })).chat.state).toBe('checking');
    const blocked = ways(base({ chat: { provider: 'ollama', loaded: true, blocker: 'Ollama is not running.' } })).chat;
    expect(blocked.state).toBe('todo');
    expect(blocked.detail).toBe('Ollama is not running.');
    expect(ways(base({ chat: { provider: 'anthropic', loaded: false, blocker: '' } })).chat.state).toBe('done');
  });
  it('does not ask anyone to sign in while the saved keys are still being read', () => {
    for (const provider of ['anthropic', 'openai-compatible'] as const) {
      const step = ways(base({ chat: { provider, loaded: false, blocker: 'Sign in to use Editmamei AI.' } })).chat;
      expect(step.state).toBe('checking');
      expect(step.detail).not.toContain('Sign in');
    }
  });
  it('names Editmamei AI rather than calling it your own provider', () => {
    const account = ways(base({ chat: { provider: 'editmamei', loaded: true, blocker: '' } })).chat;
    expect(account).toMatchObject({ state: 'done', detail: 'Chat is ready, using Editmamei AI with your credits.' });
    const out = ways(base({ chat: { provider: 'editmamei', loaded: true, blocker: 'Sign in.', signIn: true } })).chat;
    expect(out).toMatchObject({ state: 'todo', action: { id: 'signin' }, secondary: { id: 'models' } });
    expect(ways(base({ chat: { provider: 'editmamei', loaded: false, blocker: 'x' } })).chat.detail).toBe('Checking Editmamei AI...');
    const ai = ways(base({ chat: { provider: 'openai-compatible', loaded: true, blocker: '', editmameiAi: true } })).chat;
    expect(ai.detail).toBe('Chat is ready, using Editmamei AI.');
    const own = ways(base({ chat: { provider: 'openai-compatible', loaded: true, blocker: '' } })).chat;
    expect(own.detail).toBe('Chat is set to use your own provider.');
  });
});

describe('a key that is no longer accepted', () => {
  const out = 'Activation failed: This license key is no longer active. More.\n[2030-01-01T00:00:00.000Z] [ERROR] [CLI] activate failed: license_inactive\n';
  const away = { signedIn: false, proOn: false, fromAccount: false };
  const here = { signedIn: true, proOn: false, fromAccount: false };

  it('leads to the sign-in, or to the button of somebody who is signed in, after pasting it', () => {
    expect(activationFailure(out, away)).toMatch(/no longer active.*sign in with the email/);
    expect(activationFailure(out, here)).toMatch(/no longer active.*the Pro of your account above/);
    // With Pro on there is no such button.
    for (const signedIn of [true, false]) expect(activationFailure(out, { signedIn, proOn: true, fromAccount: false })).not.toMatch(/sign in|turn on/);
  });
  it('leaves every other refusal to the engine', () => {
    const other = 'Activation failed: This license is on two devices.\n[2030-01-01T00:00:00.000Z] [ERROR] [CLI] activate failed: seat_limit_reached\n';
    expect(activationFailure(other, away)).toBe('This license is on two devices.');
    expect(activationFailure('', away)).toContain('was not accepted');
  });
  it('is not called a missing connection once it has ended', () => {
    const ended = { entitled: false, reason: 'grace-expired' };
    expect(licenseNote({ ...ended, refused: true }, away)).toMatch(/no longer active.*sign in/);
    expect(licenseNote({ ...ended, refused: false }, away)).toContain('could not reach the license server');
    expect(licenseNote(ended, away)).toContain('could not reach the license server');
  });
  it('leaves a reason that says more as it is', () => {
    for (const [reason, says] of [['expired', 'Renew it'], ['disabled', 'Contact support']] as const)
      expect(licenseNote({ entitled: false, reason, refused: true }, away)).toContain(says);
  });
  it('is said also while Pro still works, and a good license says nothing', () => {
    const works = { entitled: true, reason: 'granted' };
    const note = (signedIn: boolean, fromAccount: boolean) => licenseNote({ ...works, refused: true }, { signedIn, proOn: true, fromAccount });
    expect(note(true, true)).toMatch(/within 7 days.*from your account at its next start/);
    // The account may not have it: the key was pasted, or nobody is signed in.
    for (const [signedIn, fromAccount] of [[true, false], [false, true], [false, false]] as const)
      expect(note(signedIn, fromAccount)).toMatch(/within 7 days.*newest purchase email/);
    expect(licenseNote({ ...works, refused: false }, away)).toBeNull();
    expect(licenseNote(works, away)).toBeNull();
  });
});

describe('license wording', () => {
  it('turns every known reason into a sentence', () => {
    for (const r of ['no-license', 'revoked', 'disabled', 'expired', 'activation-removed', 'grace-expired']) {
      expect(licenseReasonSentence(r)).toMatch(/\.$/);
      expect(licenseReasonSentence(r)).not.toMatch(/[a-z]-[a-z]/);
    }
    expect(licenseReasonSentence('something-new')).toContain('something-new');
  });
  it('says what unlocked, or that nothing did', () => {
    expect(proUnlocked((t) => t === 'ps_my_mindset' || t === 'mark_up')).toContain('mindsets');
    expect(proUnlocked((t) => t === 'ps_my_mindset' || t === 'mark_up')).toContain('mark-up');
    expect(proUnlocked((t) => t === 'gimp_my_mindset')).not.toContain('mark-up');
    expect(proUnlocked((t) => t === 'my_mindset' || t === 'make_sound')).toContain('mindsets');
    expect(proUnlocked((t) => t === 'my_mindset' || t === 'plan_edit')).toContain('No Pro tools');
    expect(proUnlocked(() => false)).toContain('No Pro tools');
  });
  it('names layouts and video under their editor-neutral names', () => {
    expect(proUnlocked((t) => t === 'make_graphic' || t === 'make_video')).toBe(
      'Unlocked: layouts (compose a page or a post) and video (make a short video or a GIF).'
    );
  });
  it('names fonts when the font tool is there', () => {
    expect(proUnlocked((t) => t === 'make_font')).toBe('Unlocked: fonts (make one from your words or your handwriting).');
  });
  it('names sound when the sound tool is there', () => {
    expect(proUnlocked((t) => t === 'make_video' || t === 'make_sound')).toBe(
      'Unlocked: video (make a short video or a GIF) and sound (make music or sound effects).'
    );
  });
  it('names video when the video tool is there', () => {
    expect(proUnlocked((t) => t === 'make_video')).toBe('Unlocked: video (make a short video or a GIF).');
  });
  it('formats a date for the viewer and leaves other text alone', () => {
    expect(formatDate('2026-11-30T10:00:00Z')).toBe(new Date('2026-11-30T10:00:00Z').toLocaleDateString());
    expect(formatDate('not a date')).toBe('not a date');
    expect(formatDate(null)).toBe('');
  });
});

describe('small helpers', () => {
  it('shows seconds after ten', () => {
    expect(thinkingText(3)).toBe('Thinking...');
    expect(thinkingText(42.6)).toBe('Thinking... 42 s');
  });
  it('names the keychain for the platform', () => {
    expect(keychainName('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('Windows Credential Manager');
    expect(keychainName('Mozilla/5.0 (Macintosh; Intel Mac OS X)')).toBe('your system keychain');
    expect(keychainName('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15')).toBe('your keyring or a private file on this computer');
  });
});

describe('Linux', () => {
  it('recognizes the Linux window but not Android', () => {
    expect(isLinux('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15')).toBe(true);
    expect(isLinux('Mozilla/5.0 (Linux; Android 14)')).toBe(false);
    expect(isLinux('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(false);
  });
  it('leaves Claude Desktop out only on Linux', () => {
    const all = [client('claude_desktop'), client('cursor')];
    expect(visibleClients(all, true).map((c) => c.id)).toEqual(['cursor']);
    expect(visibleClients(all, false)).toHaveLength(2);
  });
  it('tells a Linux user without an editor how to get GIMP 3', () => {
    const ping = { isError: false, data: { connected: false } };
    const steps = gettingStarted({ ...base(), noEditorFound: true, linux: true, ping });
    const editor = steps.find((s) => s.id === 'editor')!;
    expect(editor.state).toBe('problem');
    expect(editor.detail).toBe(NO_EDITOR_LINE_LINUX);
    expect(NO_EDITOR_LINE_LINUX).not.toContain('Photoshop');
    expect(NO_EDITOR_LINE_LINUX).toContain('flatpak install flathub org.gimp.GIMP');
    expect(editor.secondary).toEqual({ id: 'gimp', label: 'Get GIMP' });
    expect(editor.action.id).toBe('recheck');
  });
});

describe('no photo editor (Windows and macOS)', () => {
  it('offers GIMP when no editor is installed, and keeps Check again', () => {
    const notConnected = { isError: false, data: { connected: false } };
    for (const ping of [null, notConnected]) {
      const steps = gettingStarted({ ...base(), noEditorFound: true, ping, engine: { status: 'ready', error: '' } });
      expect(steps.find((s) => s.id === 'editor')!.detail).toBe(NO_EDITOR_LINE);
    }
    const steps = gettingStarted({ ...base(), noEditorFound: true, ping: notConnected, engine: { status: 'ready', error: '' } });
    const editor = steps.find((s) => s.id === 'editor')!;
    expect(editor.state).toBe('problem');
    expect(editor.detail).toBe(NO_EDITOR_LINE);
    expect(NO_EDITOR_LINE).toMatch(/Photoshop, or with GIMP 3 or PhotoCraft/);
    expect(editor.secondary).toEqual({ id: 'gimp', label: 'Get GIMP' });
    expect(editor.action).toEqual({ id: 'recheck', label: 'Check again' });
  });
  it('offers nothing extra while the engine starts or when an editor is installed', () => {
    const starting = gettingStarted({ ...base(), noEditorFound: true, engine: { status: 'starting', error: '' } });
    expect(starting.find((s) => s.id === 'editor')!.secondary).toBeUndefined();
    for (const noEditorFound of [false, null, undefined]) {
      const steps = gettingStarted({ ...base(), noEditorFound, engine: { status: 'ready', error: '' } });
      expect(steps.find((s) => s.id === 'editor')!.secondary).toBeUndefined();
    }
  });
  it('trusts an editor that answers over a status report that missed it', () => {
    const steps = gettingStarted({
      ...base(),
      noEditorFound: true,
      engine: { status: 'ready', error: '' },
      ping: { isError: false, data: { connected: true } }
    });
    const editor = steps.find((s) => s.id === 'editor')!;
    expect(editor.state).toBe('done');
    expect(editor.secondary).toBeUndefined();
  });
});

describe('an editor the engine has only after a restart', () => {
  const row = (over: Partial<StartInput>) => gettingStarted(base({ awaitingRestart: 'GIMP', ...over })).find((s) => s.id === 'editor')!;
  it('offers the restart and says to save first, beside an editor that works', () => {
    const r = row({ editor: 'PhotoCraft' });
    expect(r.state).toBe('done');
    expect(r.detail).toMatch(/^PhotoCraft is connected\. GIMP is installed, .* save your open photos, then restart/);
    expect(r.secondary).toEqual({ id: 'restart', label: 'Restart engine' });
    expect(r.action.id).toBe('recheck');
  });
  it('takes the place of a complaint about the editor that is not there', () => {
    const r = row({ ping: { isError: false, data: { connected: false } } });
    expect(r.state).toBe('problem');
    expect(r.title).toBe('Photo editor');
    expect(r.detail).toMatch(/^GIMP is installed/);
  });
  it('is not mentioned while the engine restarts', () => {
    const r = row({ engine: { status: 'ready', error: '', restarting: true } });
    expect(r.detail).toBe('Waiting for the editing engine.');
    expect(r.secondary).toBeUndefined();
  });
});

describe('PhotoCraft as the editor', () => {
  const none = { photoshop: { found: false }, gimp: { found: false } };
  it('counts as a photo editor, and an older report that leaves it out counts it as not found', () => {
    expect(noEditorIn({ ...none, photocraft: { found: true } })).toBe(false);
    expect(noEditorIn({ ...none, photocraft: { found: false } })).toBe(true);
    expect(noEditorIn(none)).toBe(true);
    expect(noEditorIn({ ...none, gimp: { found: true } })).toBe(false);
  });
  it('is not asked to be open: it works with its window closed', () => {
    const row = (connected: boolean) =>
      gettingStarted(base({ editor: 'PhotoCraft', ping: { isError: false, data: { connected } } })).find((s) => s.id === 'editor')!;
    expect(row(true)).toMatchObject({ state: 'done', title: 'PhotoCraft ready', detail: 'PhotoCraft is connected.' });
    expect(row(false).state).toBe('problem');
    expect(row(false).detail).not.toMatch(/Open PhotoCraft/);
  });
});

describe('describeCall', () => {
  it('describes the common tools in plain words', () => {
    expect(describeCall('ps_add_adjustment_layer', { type: 'brightness_contrast' }, { doc: 'markup-test.png' })).toBe(
      'Add a Brightness/Contrast adjustment layer to markup-test.png'
    );
    expect(describeCall('ps_plan_edit', { op: 'find', request: 'moody' })).toBe('Look for a mindset that fits your request');
    expect(describeCall('ps_plan_edit', { op: 'review' }, { doc: 'a.jpg' })).toBe('Review the edit on a.jpg');
    expect(describeCall('ps_plan_edit', { op: 'review', ids: [1, 2] })).toBe('Compare the edits on 2 photos side by side');
    expect(describeCall('ps_plan_edit', { mindset: 'documentarian' }, { doc: 'a.jpg' })).toBe('Plan an edit for a.jpg with the documentarian mindset');
    expect(describeCall('ps_plan_edit', { op: 'plan', my_mindset: 'street-light' }, { doc: 'a.jpg' })).toBe(
      'Plan an edit for a.jpg with your mindset street-light'
    );
    expect(describeCall('ps_document', { op: 'list' })).toBe('List the open documents');
    expect(describeCall('ps_open_document', { file_path: 'C:\\photos\\a.jpg' })).toBe('Open C:\\photos\\a.jpg');
    expect(describeCall('ps_undo', {})).toBe('Undo the last step');
    expect(describeCall('ps_undo', { steps: 3 })).toBe('Undo the last 3 steps');
    expect(describeCall('ps_export', { format: 'jpeg', output_path: 'D:\\out.jpg' }, { doc: 'a.jpg' })).toBe('Export a.jpg as JPEG to D:\\out.jpg');
  });
  it('falls back to the open photo, names the editor, and says nothing for an unknown tool', () => {
    expect(describeCall('ps_get_preview', {})).toBe('Take a look at the open photo');
    expect(describeCall('ps_ping', {}, { editor: 'GIMP' })).toBe('Check that GIMP is connected');
    expect(describeCall('gimp_ping', {}, { editor: 'GIMP' })).toBe('Check that GIMP is connected');
    expect(describeCall('ps_something_new', {})).toBeNull();
  });
  it('warns when a mask would be baked in', () => {
    expect(describeCall('ps_layer_mask', { op: 'apply' })).toContain('discards');
  });
  it('takes the file name from a path', () => {
    expect(baseName('C:\\a\\b\\photo.png')).toBe('photo.png');
    expect(baseName('/home/x/y.jpg')).toBe('y.jpg');
  });
});

describe('canvas transform wording', () => {
  it('describes a rotate and a flip in plain words', () => {
    expect(describeCall('ps_transform_canvas', { op: 'rotate', degrees: 5 })).toBe('Rotate the image 5° clockwise');
    expect(describeCall('ps_transform_canvas', { op: 'rotate', degrees: -2.5 })).toBe('Rotate the image 2.5° counterclockwise');
    expect(describeCall('gimp_transform_canvas', { op: 'flip', orientation: 'horizontal' })).toBe('Flip the image horizontally');
    expect(describeCall('ps_transform_canvas', { op: 'flip', orientation: 'vertical' })).toBe('Flip the image vertically');
  });
});

describe('panelSummary', () => {
  it('shows the first line and keeps the rest for Details', async () => {
    const { panelSummary } = await import('../src/lib/guidance');
    expect(panelSummary('Saved your mindset "x".\nIt looks first at: light.\nNever call it a persona.')).toEqual({
      first: 'Saved your mindset "x".',
      rest: 'It looks first at: light.\nNever call it a persona.'
    });
    expect(panelSummary('One line only')).toEqual({ first: 'One line only', rest: '' });
  });
});

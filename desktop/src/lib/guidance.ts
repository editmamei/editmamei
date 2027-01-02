// Plain-words guidance for the first-run screens: pure, so it is unit tested.
import type { ClientReport, LicenseReport } from './cli';
import type { ProviderKind } from './chat/settings.svelte';
import { RECOMMENDED_MODEL, lengthStopSentence } from './chat/local-model';
import { panelSummary } from './chat/markdown';
import { hasMindsets, type EditorName } from './tool-names';

/** The engine's own error text as a sentence with a next step. */
export function engineErrorSentence(raw: string): string {
  const t = raw.trim();
  if (!t) return 'The editing engine is not running. Click Restart engine to start it.';
  if (/-32001|timed out|timeout/i.test(t)) {
    return 'The editing engine did not answer in time. Click Restart engine. If it keeps happening, make sure your editor is not waiting on a dialog.';
  }
  if (/-32000|connection closed|exited|process (ended|stopped)/i.test(t)) {
    return 'The editing engine stopped. Click Restart engine to start it again.';
  }
  if (/not running/i.test(t)) return 'The editing engine is not running. Click Restart engine to start it.';
  return `The editing engine could not start (${t.replace(/[.\s]+$/, '')}). Click Restart engine to try again.`;
}

export type StepState = 'done' | 'todo' | 'checking' | 'problem';
export type StepActionId = 'restart' | 'recheck' | 'setup' | 'models' | 'gimp' | 'signin' | 'editors';

/** How one thing stands, and what takes care of it. */
interface Check {
  state: StepState;
  detail: string;
  action: { id: StepActionId; label: string };
  /** A second button, shown before the main one. */
  secondary?: { id: StepActionId; label: string };
}

export interface Step extends Check {
  id: 'engine' | 'editor' | 'ai';
  title: string;
  /** The two ways to an AI, each by itself. */
  ways?: { apps: Check; chat: Check };
}

export interface StartInput {
  /** `restarting`: the user asked for a restart that has not finished, whatever the status still says. */
  engine: { status: 'idle' | 'starting' | 'ready' | 'error'; error: string; restarting?: boolean };
  editor: EditorName;
  /** null: not checked yet. `data` is the ping tool's structured result; its `connected` says whether the editor answered. */
  ping: { isError: boolean; data?: unknown } | null;
  /** null: the status has not loaded. */
  clients: ClientReport[] | null;
  /** True when no editor was found (`noEditorIn`); false or null otherwise. */
  noEditorFound?: boolean | null;
  /** The `editor` setting allows only an editor that is not here (`missingEditor`). */
  leftOut?: boolean;
  /** An installed editor that the engine has only after a restart. */
  awaitingRestart?: EditorName | null;
  /** Linux has no Photoshop, and gets GIMP with a command. */
  linux?: boolean;
  /** True when a client entry points at this app's launcher. */
  clientIsCurrent: (c: ClientReport) => boolean;
  /** `signIn`: signing in to the Editmamei account is what the chat needs. */
  chat: { provider: ProviderKind; loaded: boolean; blocker: string; editmameiAi?: boolean; signIn?: boolean };
}

/**
 * Whether the editor answered the ping. The ping tool reports a closed or missing editor as a normal result with
 * `connected: false`, not as an error, so the flag decides; an error, or a result without the flag, counts as not
 * connected only when it is an error.
 */
export function editorConnected(ping: { isError: boolean; data?: unknown }): boolean {
  if (ping.isError) return false;
  const d = ping.data;
  if (d && typeof d === 'object' && typeof (d as { connected?: unknown }).connected === 'boolean') {
    return (d as { connected: boolean }).connected;
  }
  return true;
}

/** An editor that did not answer in time: most often one that is still starting. */
export const editorStarting = (ping: { data?: unknown } | null): boolean =>
  (ping?.data as { starting?: unknown } | null | undefined)?.starting === true;

/** The three setup steps: on Home until this install is set up, and always in Settings, "Setup and repair". */
export function gettingStarted(i: StartInput): Step[] {
  const restarting = i.engine.restarting === true;
  const ready = i.engine.status === 'ready' && !restarting;
  const engine: Step = restarting
    ? { id: 'engine', title: 'Editing engine', state: 'checking', detail: 'Restarting the editing engine...', action: { id: 'restart', label: 'Restarting...' } }
    : i.engine.status === 'ready'
      ? { id: 'engine', title: 'Editing engine', state: 'done', detail: 'The editing engine is running.', action: { id: 'restart', label: 'Restart engine' } }
      : i.engine.status === 'starting'
        ? { id: 'engine', title: 'Editing engine', state: 'checking', detail: 'Starting the editing engine...', action: { id: 'restart', label: 'Restart engine' } }
        : i.engine.status === 'error'
          ? { id: 'engine', title: 'Editing engine', state: 'problem', detail: engineErrorSentence(i.engine.error), action: { id: 'restart', label: 'Restart engine' } }
          : { id: 'engine', title: 'Editing engine', state: 'todo', detail: 'The editing engine is not running. Click Restart engine to start it.', action: { id: 'restart', label: 'Restart engine' } };

  // PhotoCraft works with its window closed too, so it need not be open.
  const craft = i.editor === 'PhotoCraft';
  const editorTitle = craft ? 'PhotoCraft ready' : `${i.editor} open`;
  const editor: Step = {
    id: 'editor',
    title: editorTitle,
    state: 'todo',
    detail: '',
    action: { id: 'recheck', label: 'Check again' }
  };
  if (!ready) {
    editor.state = i.engine.status === 'starting' || restarting ? 'checking' : 'todo';
    editor.detail = 'Waiting for the editing engine.';
  } else if (i.noEditorFound === true && !(i.ping && editorConnected(i.ping))) {
    // An editor that answers wins over a status report that missed it.
    editor.state = 'problem';
    editor.title = 'Photo editor';
    editor.detail = i.linux ? NO_EDITOR_LINE_LINUX : NO_EDITOR_LINE;
    editor.secondary = GET_GIMP;
  } else if (i.leftOut) {
    editor.state = 'problem';
    editor.title = 'Photo editor';
    editor.detail = missingEditorText('left-out', null);
    editor.secondary = CHOOSE_EDITORS;
  } else if (!i.ping) {
    editor.state = 'checking';
    editor.detail = craft ? 'Checking PhotoCraft...' : `Checking whether ${i.editor} is open...`;
  } else if (editorStarting(i.ping)) {
    editor.state = 'checking';
    editor.detail = `${i.editor} has not answered yet. It may still be starting, which can take a few minutes the first time. If a dialog is open in it, close it.`;
  } else if (!editorConnected(i.ping)) {
    editor.state = 'problem';
    editor.detail = craft
      ? 'PhotoCraft is not answering. If a dialog is open in it, close it, then click Check again.'
      : `${i.editor} is not open or is not answering. Open ${i.editor}, then click Check again.`;
  } else {
    editor.state = 'done';
    editor.detail = craft ? 'PhotoCraft is connected.' : `${i.editor} is open and connected.`;
  }
  if (ready && i.awaitingRestart) {
    const added = `${i.awaitingRestart} is installed, but the editing engine does not have it yet. To use it, save your open photos, then restart the engine.`;
    if (editor.state === 'done') editor.detail = `${editor.detail} ${added}`;
    else {
      editor.title = 'Photo editor';
      editor.detail = added;
    }
    editor.secondary = { id: 'restart', label: 'Restart engine' };
  }

  return [engine, editor, aiStep(i)];
}

/** An AI to ask: an AI app, or the chat here. One of them is enough. */
function aiStep(i: StartInput): Step {
  const apps: Check = { state: 'todo', detail: '', action: { id: 'setup', label: 'Go to AI apps' } };
  // An app that is here can be switched over; without one the list of them helps nobody.
  const noApp = !!i.clients && !i.clients.some((c) => c.detected);
  if (!i.clients) {
    apps.state = 'checking';
    apps.detail = 'Checking your AI apps...';
  } else {
    const current = i.clients.filter((c) => c.detected && i.clientIsCurrent(c));
    if (current.length) {
      apps.state = 'done';
      apps.detail = `${list(current.map((c) => c.name))} ${current.length === 1 ? 'uses' : 'use'} Editmamei Desktop.`;
    } else if (!noApp) {
      apps.detail = 'No AI app uses Editmamei Desktop yet. Open Settings, then AI apps, to switch one over.';
    } else {
      apps.detail = 'No supported AI app was found on this computer.';
    }
  }

  const chat: Check = { state: 'todo', detail: '', action: { id: 'models', label: 'Go to AI providers' } };
  if (!i.chat.loaded && (i.chat.blocker || i.chat.provider === 'ollama' || i.chat.provider === 'editmamei')) {
    chat.state = 'checking';
    chat.detail = i.chat.provider === 'editmamei' ? 'Checking Editmamei AI...' : 'Looking for your AI...';
  } else if (!i.chat.blocker) {
    chat.state = 'done';
    chat.detail = i.chat.provider === 'anthropic'
        ? 'Chat is set to use your Anthropic key.'
        : i.chat.provider === 'openai-compatible'
          ? i.chat.editmameiAi
            ? 'Chat is ready, using Editmamei AI.'
            : 'Chat is set to use your own provider.'
          : i.chat.provider === 'editmamei'
            ? 'Chat is ready, using Editmamei AI with your credits.'
            : 'Chat is ready, using Ollama on this computer.';
  } else {
    chat.detail = i.chat.blocker;
    if (i.chat.signIn) {
      chat.action = { id: 'signin', label: 'Sign in' };
      chat.secondary = { id: 'models', label: 'Use your own AI' };
    }
  }

  const both = [apps, chat];
  const ready = both.filter((w) => w.state === 'done');
  const checking = [chat, apps].find((w) => w.state === 'checking');
  const state = ready.length ? 'done' : checking ? 'checking' : 'todo';
  const say = (ways: Check[]) => ways.map((w) => w.detail).join(' ');
  const detail = ready.length ? say(ready) : checking ? checking.detail : noApp ? say([chat, apps]) : `${apps.detail} Or use the chat here. ${chat.detail}`;
  const secondary = noApp && !ready.length ? chat.secondary : apps.action;
  return { id: 'ai', title: 'An AI to work with', state, detail, action: chat.action, ...(secondary ? { secondary } : {}), ways: { apps, chat } };
}

/**
 * Whether this install has what it needs: an editor on the computer, and an AI to ask, in the chat here or in an AI app.
 * An editor that is closed, or an engine that stopped, is something that is wrong now, not a setup that is not done. Null
 * until it is known.
 */
export function isSetUp(i: StartInput): boolean | null {
  const ai = aiStep(i).state;
  const editor = i.ping && editorConnected(i.ping) ? true : i.noEditorFound == null ? null : !i.noEditorFound;
  if (editor === false || ai === 'todo') return false;
  return editor && (ai === 'done' || null);
}

/** The line on top of Home. */
export interface ReadyLine {
  state: 'ready' | 'checking' | 'attention';
  title: string;
  detail: string;
  /** What fixes it, or what is still worth doing. */
  actions: { id: StepActionId; label: string }[];
}

/** The setup steps in one line: that everything is ready, or the first thing that is wrong and what fixes it. */
export function readyLine([engine, editor, ai]: Step[], statusError = ''): ReadyLine {
  const { apps, chat } = ai.ways!;
  // An engine that has not started is about to: a restart stops it first.
  if (engine.state === 'todo') return { state: 'checking', title: 'Getting ready.', detail: editor.detail, actions: [engine.action] };
  const wrong = [engine, editor].find((s) => s.state === 'problem' || s.state === 'todo');
  if (wrong) {
    return { state: 'attention', title: 'Something needs your attention.', detail: wrong.detail, actions: [...(wrong.secondary ? [wrong.secondary] : []), wrong.action] };
  }
  if (engine.state === 'checking') return { state: 'checking', title: 'Getting ready.', detail: engine.detail, actions: [] };
  // An editor that does not answer can hold this up, so it can be asked again.
  if (editor.state === 'checking') return { state: 'checking', title: 'Getting ready.', detail: editor.detail, actions: [editor.action] };
  if (apps.state !== 'done' && chat.state !== 'done') {
    if (chat.state === 'checking') return { state: 'checking', title: 'Getting ready.', detail: chat.detail, actions: [] };
    if (statusError) {
      return { state: 'attention', title: 'Something needs your attention.', detail: `Could not read the setup details: ${statusError}`, actions: [editor.action] };
    }
    if (apps.state === 'checking') return { state: 'checking', title: 'Getting ready.', detail: apps.detail, actions: [] };
    return { state: 'attention', title: 'Your team needs an AI to work with.', detail: `${chat.detail} Or use it from an AI app.`, actions: [chat.action, apps.action] };
  }
  // An installed editor that waits for a restart is in the editor's own words.
  const restart = editor.secondary ? [editor.secondary] : [];
  if (chat.state === 'todo' || chat.state === 'problem') {
    return { state: 'ready', title: 'Ready to edit.', detail: `${editor.detail} ${apps.detail} The chat here is not ready: ${chat.detail}`, actions: [...restart, chat.action] };
  }
  return { state: 'ready', title: restart.length || chat.state !== 'done' ? 'Ready to edit.' : 'Everything is ready.', detail: editor.detail, actions: restart };
}

function list(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/** What Pro tools the engine has after a restart, as one sentence. */
export function proUnlocked(has: (tool: string) => boolean): string {
  const unlocked: string[] = [];
  if (hasMindsets(has)) unlocked.push('mindsets (your own editing styles)');
  if (has('mark_up')) unlocked.push('mark-up (draw on a photo to point at a change)');
  if (has('make_graphic')) unlocked.push('layouts (compose a page or a post)');
  if (has('make_font')) unlocked.push('fonts (make one from your words or your handwriting)');
  if (has('make_video')) unlocked.push('video (make a short video or a GIF)');
  if (has('make_sound')) unlocked.push('sound (make music or sound effects)');
  if (unlocked.length > 0) return `Unlocked: ${list(unlocked)}.`;
  return 'No Pro tools showed up yet. Restart the engine in Settings, under Setup and repair, or try again in a minute.';
}

/**
 * The engine's own plain sentence from a failed `activate` (its first line, without the "Activation failed:" lead-in),
 * leaving out its log lines ("[2026-12-05T12:28:02Z] [ERROR] ..."). Null when there is no such sentence.
 */
export function activationSentence(output: string): string | null {
  const line = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l !== '' && !/^\[\d{4}-\d\d-\d\dT[^\]]*\]/.test(l));
  if (!line) return null;
  const s = line.replace(/^activation failed:\s*/i, '').trim();
  return s === '' ? null : s;
}

/** The person as the license page finds them. The button that turns on the Pro of the account is there only while Pro is off. */
export interface LicensePerson {
  signedIn: boolean;
  proOn: boolean;
  /** The license here came with the sign-in, so the account has the next one too. */
  fromAccount: boolean;
}

const KEY_IN_EMAIL = 'If your plan changed, use the key from your newest purchase email.';

/** Where the key that works now is, for somebody whose key is no longer accepted. */
function newerKey(who: LicensePerson): string {
  if (who.proOn) return KEY_IN_EMAIL;
  return who.signedIn
    ? 'If your plan changed, turn on the Pro of your account above, or paste the key from your newest purchase email.'
    : 'If your plan changed, sign in with the email you bought it with, or paste the key from your newest purchase email.';
}

/**
 * What a failed `activate` says to the person. The engine logs its reason code beside the sentence, and `license_inactive` is a key
 * that worked once.
 */
export function activationFailure(output: string, who: LicensePerson): string {
  if (/activate failed: license_inactive\b/.test(output)) return `This license key is no longer active. ${newerKey(who)}`;
  return activationSentence(output) ?? 'The key was not accepted. Check that you pasted all of it, then try again.';
}

/** What to say about the license on this computer, or null when there is nothing to say. */
export function licenseNote(license: Pick<LicenseReport, 'entitled' | 'reason' | 'refused'>, who: LicensePerson): string | null {
  if (license.entitled) {
    if (!license.refused) return null;
    const next = who.signedIn && who.fromAccount ? 'If your plan changed, Editmamei gets the current key from your account at its next start after that.' : KEY_IN_EMAIL;
    return `The license server no longer accepts this key, so it stops working here within 7 days. ${next}`;
  }
  // The other reasons say more than a refused key does.
  const deadKey = license.reason === 'revoked' || (license.refused && ['grace-expired', 'activation-removed'].includes(license.reason));
  if (deadKey) return `This license key is no longer active. ${newerKey(who)}`;
  return licenseReasonSentence(license.reason);
}

/** The license check's reason code as a sentence. */
export function licenseReasonSentence(reason: string | undefined): string {
  switch (reason) {
    case 'granted':
      return 'Pro is unlocked.';
    case 'no-license':
      return 'No license is active on this computer.';
    case 'revoked':
      return 'This license key is no longer active. If your plan changed, use the key from your newest purchase email.';
    case 'disabled':
      return 'This license is turned off. Contact support to turn it back on.';
    case 'expired':
      return 'This license has expired. Renew it, then activate again.';
    case 'activation-removed':
      return 'This computer was removed from your license. Activate again to use it here.';
    case 'grace-expired':
      return 'Editmamei could not reach the license server for too long. Connect to the internet, then reopen this screen.';
    default:
      return reason ? `Not unlocked (${reason}). Try activating again.` : 'Not unlocked. Try activating again.';
  }
}

/** A date string from the license record, in the viewer's own format; the original text when it is not a date. */
export function formatDate(s: string | null | undefined): string {
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString();
}

/** The chat's waiting line: plain "Thinking..." at first, with the seconds once it has been a while. */
export function thinkingText(seconds: number): string {
  return seconds >= 10 ? `Thinking... ${Math.floor(seconds)} s` : 'Thinking...';
}

export const LOCAL_MODEL_WAIT_NOTE = 'Local models can take a few minutes, especially the first reply.';

/** Shown in the chat header when the selected Ollama model thinks before it answers. */
export const THINKING_MODEL_HINT = `This model thinks before it answers, which is slow on most computers and can use up its memory. A model without thinking, such as ${RECOMMENDED_MODEL}, answers faster.`;

/** Kept with the chat's shared core (the tool loop says the sentence). */
export { RECOMMENDED_MODEL, lengthStopSentence };

/** True in the Linux app's window (WebKitGTK reports Linux; Android does not run this app). */
export function isLinux(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /linux/i.test(userAgent) && !/android/i.test(userAgent);
}

/** Whether the status report found no editor at all. An older engine's report does not mention PhotoCraft. */
export function noEditorIn(editors: {
  photoshop: { found: boolean };
  gimp: { found: boolean };
  photocraft?: { found: boolean };
}): boolean {
  return !editors.photoshop.found && !editors.gimp.found && editors.photocraft?.found !== true;
}

/** Linux, when no editor is installed: GIMP 3 is needed, and the distro packages are still GIMP 2.10. */
export const NO_EDITOR_LINE_LINUX =
  'No photo editor found. Editmamei works with PhotoCraft or GIMP 3, which are both free. To get GIMP 3: flatpak install flathub org.gimp.GIMP';

/** Windows and macOS, when no editor is installed. */
export const NO_EDITOR_LINE =
  'No photo editor found. Editmamei works with Photoshop, or with GIMP 3 or PhotoCraft, which are both free. If you use Photoshop, open it, then click Check again.';

/**
 * What keeps the chat from editing: no editor on this computer, one that the engine has only after a restart, or a
 * setting that allows only an editor that is not here.
 */
export type MissingEditor = 'none' | 'restart' | 'left-out';

/** Why the chat does not send while there is no editor to work in. */
export function missingEditorText(missing: MissingEditor, awaiting: EditorName | null, linux = isLinux()): string {
  if (missing === 'left-out') return 'Settings lets Editmamei use only one photo editor, and that one was not found. If it is on this computer now, open it, then click Check again. Or choose which editors to use in Settings → General.';
  if (missing === 'restart') return `${awaiting ?? 'A photo editor'} is installed, but the editing engine does not have it yet. Restart the engine to use it.`;
  return linux ? NO_EDITOR_LINE_LINUX : NO_EDITOR_LINE;
}

/** The other way on without an editor: the web chat, which edits on Editmamei's servers. */
export const WEB_CHAT_LINE = 'Or use Editmamei Chat on the web. It edits in the cloud, so it needs no photo editor on this computer. Editing there uses credits.';

/** Opens Settings at the editors to use. */
export const CHOOSE_EDITORS = { id: 'editors', label: 'Choose editors' } as const;

/** Opens GIMP's download page (Flathub on Linux). */
export const GET_GIMP = { id: 'gimp', label: 'Get GIMP' } as const;

/** The AI apps this computer can use: Claude Desktop has no Linux build, so it is left out there. */
export function visibleClients(clients: ClientReport[], linux: boolean): ClientReport[] {
  return linux ? clients.filter((c) => c.id !== 'claude_desktop') : clients;
}

/** Where the app keeps secrets, in the person's own platform's words. */
export function keychainName(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  if (/windows/i.test(userAgent)) return 'Windows Credential Manager';
  // Linux uses the keyring when one is unlocked, else a file only this user can read.
  if (isLinux(userAgent)) return 'your keyring or a private file on this computer';
  return 'your system keychain';
}

/** Short labels for a mindset's spec keys. */
export const SPEC_LABELS: Record<string, string> = {
  creed: 'Belief',
  looks_for: 'Looks for',
  never: 'Never',
  finished_when: 'Done when',
  voice: 'Voice'
};

/** A panel's message split for display: its first line, and the rest (written for the model) for a Details toggle. */
export { panelSummary };

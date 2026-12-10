// Plain-words guidance for the first-run screens: pure, so it is unit tested.
import type { ClientReport } from './cli';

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
export type StepActionId = 'restart' | 'recheck' | 'setup' | 'models' | 'gimp';

export interface Step {
  id: 'engine' | 'editor' | 'apps' | 'chat';
  title: string;
  state: StepState;
  detail: string;
  action: { id: StepActionId; label: string };
  /** A second button, shown before the main one. */
  secondary?: { id: StepActionId; label: string };
}

export interface StartInput {
  /** `restarting`: the user asked for a restart that has not finished, whatever the status still says. */
  engine: { status: 'idle' | 'starting' | 'ready' | 'error'; error: string; restarting?: boolean };
  editor: 'Photoshop' | 'GIMP';
  /** null: not checked yet. `data` is the ping tool's structured result; its `connected` says whether the editor answered. */
  ping: { isError: boolean; data?: unknown } | null;
  /** null: the status has not loaded. */
  clients: ClientReport[] | null;
  /** Linux only: false when no GIMP was found, true or null otherwise. Linux has no Photoshop, so GIMP is the editor. */
  linuxGimpFound?: boolean | null;
  /** Windows and macOS: true when neither Photoshop nor GIMP 3 was found; false or null otherwise. */
  noEditorFound?: boolean | null;
  /** True when a client entry points at this app's launcher. */
  clientIsCurrent: (c: ClientReport) => boolean;
  chat: { provider: 'ollama' | 'anthropic' | 'openai-compatible'; loaded: boolean; blocker: string; editmameiAi?: boolean };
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

/** The four rows of the Home screen's "Getting started" list. */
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

  const editorTitle = `${i.editor} open`;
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
  } else if (i.linuxGimpFound === false) {
    editor.state = 'problem';
    editor.detail = GIMP_MISSING_LINE;
    editor.secondary = GET_GIMP;
  } else if (i.noEditorFound === true && !(i.ping && editorConnected(i.ping))) {
    // An editor that answers wins over a status report that missed it.
    editor.state = 'problem';
    editor.title = 'Photo editor';
    editor.detail = NO_EDITOR_LINE;
    editor.secondary = GET_GIMP;
  } else if (!i.ping) {
    editor.state = 'checking';
    editor.detail = `Checking whether ${i.editor} is open...`;
  } else if (!editorConnected(i.ping)) {
    editor.state = 'problem';
    editor.detail = `${i.editor} is not open or is not answering. Open ${i.editor}, then click Check again.`;
  } else {
    editor.state = 'done';
    editor.detail = `${i.editor} is open and connected.`;
  }

  const apps: Step = { id: 'apps', title: 'AI apps set up', state: 'todo', detail: '', action: { id: 'setup', label: 'Go to AI apps' } };
  if (!i.clients) {
    apps.state = 'checking';
    apps.detail = 'Checking your AI apps...';
  } else {
    const current = i.clients.filter((c) => c.detected && i.clientIsCurrent(c));
    if (current.length) {
      apps.state = 'done';
      apps.detail = `${list(current.map((c) => c.name))} ${current.length === 1 ? 'uses' : 'use'} Editmamei Desktop.`;
    } else if (i.clients.some((c) => c.detected)) {
      apps.detail = 'No AI app uses Editmamei Desktop yet. Open Settings, then AI apps, to switch one over.';
    } else {
      apps.detail = 'No supported AI app was found on this computer. Open Settings, then AI apps, to see which ones Editmamei Desktop works with.';
    }
  }

  const chat: Step = { id: 'chat', title: 'Chat model ready', state: 'todo', detail: '', action: { id: 'models', label: 'Go to AI providers' } };
  if (i.chat.provider === 'ollama' && !i.chat.loaded) {
    chat.state = 'checking';
    chat.detail = 'Looking for Ollama...';
  } else if (!i.chat.blocker) {
    chat.state = 'done';
    chat.detail = i.chat.provider === 'anthropic'
        ? 'Chat is set to use your Anthropic key.'
        : i.chat.provider === 'openai-compatible'
          ? i.chat.editmameiAi
            ? 'Chat is ready, using Editmamei AI.'
            : 'Chat is set to use your own provider.'
          : 'Chat is ready, using Ollama on this computer.';
  } else {
    chat.detail = i.chat.blocker;
  }

  return [engine, editor, apps, chat];
}

function list(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
}

/** What Pro tools the engine has after a restart, as one sentence. */
export function proUnlocked(has: (tool: string) => boolean): string {
  const unlocked: string[] = [];
  if (has('my_mindset') || has('ps_my_mindset') || has('gimp_my_mindset')) unlocked.push('mindsets (your own editing styles)');
  if (has('mark_up') || has('ps_mark_up') || has('gimp_mark_up')) unlocked.push('mark-up (draw on a photo to point at a change)');
  if (has('make_graphic') || has('ps_compose') || has('gimp_compose')) unlocked.push('layouts (compose a page or a post)');
  if (has('make_video') || has('ps_make_video')) unlocked.push('video (make a short video or a GIF)');
  if (has('make_sound')) unlocked.push('sound (make music or sound effects)');
  if (unlocked.length > 0) return `Unlocked: ${list(unlocked)}.`;
  return 'No Pro tools showed up yet. Click Restart engine on the Home screen, or try again in a minute.';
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

/** The license check's reason code as a sentence. */
export function licenseReasonSentence(reason: string | undefined): string {
  switch (reason) {
    case 'granted':
      return 'Pro is unlocked.';
    case 'no-license':
      return 'No license is active on this computer.';
    case 'revoked':
      return 'This license was revoked. Contact support if you think that is a mistake.';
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

/** The model Ollama is suggested to pull: vision and tools, no thinking. */
export const RECOMMENDED_MODEL = 'qwen3-vl:4b-instruct';

/** Shown in the chat header when the selected Ollama model thinks before it answers. */
export const THINKING_MODEL_HINT = `This model thinks before it answers, which is slow on most computers and can use up its memory. A model without thinking, such as ${RECOMMENDED_MODEL}, answers faster.`;

/** The error for a reply that stopped at the model's limit. A thinking model also gets the alternative named. */
export function lengthStopSentence(thinkingModel: boolean): string {
  const base =
    'The model ran out of room before it answered (its hidden thinking can use a lot of it). Start a new chat, or raise the context size in Settings → AI providers (Ollama).';
  return thinkingModel ? `${base} A model without thinking, such as ${RECOMMENDED_MODEL}, answers faster.` : base;
}

/** True in the Linux app's window (WebKitGTK reports Linux; Android does not run this app). */
export function isLinux(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): boolean {
  return /linux/i.test(userAgent) && !/android/i.test(userAgent);
}

/** Shown on Linux where GIMP is not found: GIMP 3 is needed, and the distro packages are still GIMP 2.10. */
export const GIMP_MISSING_LINE = 'GIMP 3 was not found. Install it with: flatpak install flathub org.gimp.GIMP';

/** Windows and macOS, when neither editor is installed. */
export const NO_EDITOR_LINE =
  'No photo editor found. Editmamei works with Photoshop or GIMP 3 (free). If you use Photoshop, open it, then click Check again.';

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
export function panelSummary(text: string): { first: string; rest: string } {
  const lines = text.trim().split(/\r?\n/);
  return { first: lines[0] ?? '', rest: lines.slice(1).join('\n').trim() };
}

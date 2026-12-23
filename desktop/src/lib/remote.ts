// Remote control (src-tauri/src/remote/): an AI app edits photos on this computer. Rust decides everything; the window
// shows what it says and passes on the person's choices. It holds no key and no token.
import { invoke } from '@tauri-apps/api/core';

export type RemotePhase = 'off' | 'sign_in' | 'starting' | 'on' | 'waiting' | 'stopping';

export interface RemoteEntry {
  /** Seconds since the Unix epoch. */
  at: number;
  app: string;
  verb: string;
  about: string;
  outcome: 'done' | 'refused' | 'failed' | 'stopped';
  ms: number;
}

/** What an AI app may do here. Finding and opening photos in the shared folders is always part of it. */
export interface RemoteAllow {
  preview: boolean;
  edit: boolean;
  save: boolean;
  /** Photos added in the person's account are copied here. */
  receive: boolean;
  /** Finished photos are copied to the person's account. */
  send: boolean;
}

export interface RemoteStatus {
  /** False in every version without the feature: the page is not shown. */
  available: boolean;
  phase: RemotePhase;
  message: string | null;
  /** What became of the photos that were open when it was last turned off. */
  kept: string | null;
  computer: string;
  linked: boolean;
  folders: string[];
  output: string | null;
  /** A chosen folder that is the person's whole home folder, or holds it. */
  whole_home: string | null;
  allow: RemoteAllow;
  /** It turns on when the person signs in to the computer. Null where the app cannot do that. */
  at_login: boolean | null;
  current: { app: string; verb: string; about: string; since: number } | null;
  activity: RemoteEntry[];
}

export type RemoteCommand =
  | 'remote_status'
  | 'remote_add_folder'
  | 'remote_choose_output'
  | 'remote_turn_on'
  | 'remote_turn_off'
  | 'remote_cancel'
  | 'remote_clear_activity'
  | 'remote_forget';

export const remoteCall = (command: RemoteCommand) => invoke<RemoteStatus>(command);
export const remoteRemoveFolder = (path: string) => invoke<RemoteStatus>('remote_remove_folder', { path });

export const remoteSetAllow = (allow: RemoteAllow) => invoke<RemoteStatus>('remote_set_allow', { allow });

export const remoteSetAtLogin = (on: boolean) => invoke<RemoteStatus>('remote_set_at_login', { on });

export const SWITCHES: { key: keyof RemoteAllow; label: string; hint: string }[] = [
  { key: 'preview', label: 'See previews', hint: 'Small copies of the photos it opens are sent to the AI app. Off: it works from text and numbers alone.' },
  { key: 'edit', label: 'Edit', hint: 'Change photos that are open for it. Off: it can only look.' },
  { key: 'save', label: 'Save', hint: 'Make new files in the folder you choose below.' },
  { key: 'receive', label: 'Get photos you add', hint: 'A photo you add in the AI app, from your phone for example, is copied to the folder below so it can be edited here.' },
  { key: 'send', label: 'Send finished photos', hint: 'A photo that you added in the AI app goes back to your Editmamei account when it is saved. Others go only when you ask.' }
];

/** When something was done: the time alone today, with the day before that. */
export function when(at: number, now = new Date()): string {
  const d = new Date(at * 1000);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** "open_photo" as a person reads it, with what it was about: "Open photo: beach.jpg". */
export function entryText(e: Pick<RemoteEntry, 'verb' | 'about'>): string {
  const words = e.verb.replaceAll('_', ' ');
  const name = words.charAt(0).toUpperCase() + words.slice(1);
  return e.about ? `${name}: ${e.about.replaceAll('_', ' ')}` : name;
}

const PHASES: Record<RemotePhase, string> = {
  off: 'Off',
  sign_in: 'Waiting for your browser',
  starting: 'Starting',
  on: 'On',
  waiting: 'Reconnecting',
  stopping: 'Turning off'
};
export const phaseText = (p: RemotePhase): string => PHASES[p];

export const OUTCOMES: Record<RemoteEntry['outcome'], string> = {
  done: 'Done',
  refused: 'Not allowed',
  failed: 'Did not work',
  stopped: 'Stopped'
};

/** When the computer may go to sleep. Only Windows is kept awake during an edit (session.rs). */
export function sleepText(userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string {
  return /windows/i.test(userAgent)
    ? 'The computer stays awake while an edit runs, but it can go to sleep between edits.'
    : 'Nothing can be edited while the computer sleeps, so keep it awake for as long as you need it.';
}

/** What becomes of it when the window is closed or the app is opened again. */
export function staysText(atLogin: boolean | null): string {
  const next = atLogin ? 'it turns on again when you sign in to Windows.' : 'it is off when the app opens again.';
  return `It stays on with this window closed, until you turn it off or quit the app from its icon by the clock. After that, ${next}`;
}

/** For someone who shares far more than photos. */
export const homeText = (folder: string): string =>
  `${folder} holds your whole home folder. AI apps can see the names of all the files in it, and open any photo there. It is safer to choose only the folders your photos are in.`;

/** What is still to choose before it can be turned on; empty when nothing is. */
export function missing(s: Pick<RemoteStatus, 'folders' | 'output'>): string {
  if (!s.folders.length) return 'Share a folder of photos first.';
  if (!s.output) return 'Choose where finished photos are saved first.';
  return '';
}

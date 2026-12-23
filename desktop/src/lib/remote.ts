// Remote control (src-tauri/src/remote/): an AI app edits photos on this computer. Rust decides everything; the window
// shows what it says and passes on the person's choices. It holds no key and no token.
import { invoke } from '@tauri-apps/api/core';

export type RemotePhase = 'off' | 'sign_in' | 'starting' | 'on' | 'waiting';

export interface RemoteEntry {
  /** Seconds since the Unix epoch. */
  at: number;
  app: string;
  verb: string;
  about: string;
  outcome: 'done' | 'refused' | 'failed' | 'stopped';
  ms: number;
}

export interface RemoteStatus {
  /** False in every version without the feature: the page is not shown. */
  available: boolean;
  phase: RemotePhase;
  message: string | null;
  computer: string;
  linked: boolean;
  folders: string[];
  output: string | null;
  in_window: boolean;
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
  | 'remote_forget';

export const remoteCall = (command: RemoteCommand) => invoke<RemoteStatus>(command);
export const remoteRemoveFolder = (path: string) => invoke<RemoteStatus>('remote_remove_folder', { path });
export const remoteSetWindow = (on: boolean) => invoke<RemoteStatus>('remote_set_window', { on });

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
  waiting: 'Reconnecting'
};
export const phaseText = (p: RemotePhase): string => PHASES[p];

export const OUTCOMES: Record<RemoteEntry['outcome'], string> = {
  done: 'Done',
  refused: 'Not allowed',
  failed: 'Did not work',
  stopped: 'Stopped'
};

/** What is still to choose before it can be turned on; empty when nothing is. */
export function missing(s: Pick<RemoteStatus, 'folders' | 'output'>): string {
  if (!s.folders.length) return 'Share a folder of photos first.';
  if (!s.output) return 'Choose where finished photos are saved first.';
  return '';
}

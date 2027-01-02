// Remote control (src-tauri/src/remote/): an AI app edits photos on this computer. Rust decides everything; the window
// shows what it says and passes on the person's choices. It holds no key and no token.
import { invoke } from '@tauri-apps/api/core';

export type RemotePhase = 'off' | 'sign_in' | 'starting' | 'on' | 'waiting' | 'stopping';

/** Who did what the app itself did, on the list. */
export const OWN_NAME = 'Editmamei Desktop';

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

/** What does the edits: the Photoshop that the person has open, or a PhotoCraft of its own, out of sight. */
export type RemoteEditor = 'photoshop' | 'photocraft';

/** The person's photo storage as a folder on this computer (src-tauri/src/remote/folder/). */
export interface PhotoFolder {
  stage: 'off' | 'sign_in' | 'starting' | 'on' | 'waiting';
  folder: string;
  message: string | null;
  photos: number;
  question: FolderQuestion | null;
  /** Photos that are in the folder already, before it is on: they go to the account only with a yes. */
  found: FoundPhotos | null;
  /** Files that did not go to the account: some of them by name, and how many there are. */
  left: { file: string; why: keyof typeof LEFT }[];
  left_count: number;
  /** Another number whenever the photos in the account are not what they were. */
  rev: number | null;
  at_login: boolean;
}

/** Said to someone whose account has no Pro. The account knows Pro by the email it was bought with. */
export const NEEDS_PRO = 'Remote control comes with Editmamei Pro. If you have Pro, sign in with the email you bought it with. Your account shows your plan.';

/** Whether someone whose plan lacks a feature sees a preview of it. */
export const PLAN_PREVIEWS = false;

/** What the person's plan has. */
export interface Included {
  computer: boolean;
  storage: boolean;
  /** What the account calls the plan, when it has a name of its own. */
  plan?: string | null;
  /** The computer that has remote control, by its name. Null: none has it. Missing: the account did not say. */
  remote_on?: string | null;
}

/** `trash`: photos are gone from the folder. `remove`: photos are gone from the account. */
export interface FolderQuestion {
  kind: 'trash' | 'remove';
  count: number;
  /** Which photos, as a number to give back with the answer. */
  of: number;
}

export interface FoundPhotos {
  photos: number;
  bytes: number;
  /** Which folder and photos, as a number to give back with the answer. */
  of: number;
}

/** `add`: they go to the account. `inside`: they stay as they are, and a new folder beside them is used. */
export type FolderMerge = 'add' | 'inside' | 'no';

export interface RemoteStatus {
  /** False in every version without the feature. */
  available: boolean;
  phase: RemotePhase;
  message: string | null;
  /** It is off, and tries to turn itself on again in a moment. */
  trying: boolean;
  /** What became of the photos that were open when it was last turned off. */
  kept: string | null;
  /** What else came of adding this computer to the account. */
  added: string | null;
  computer: string;
  /** This computer is in an account. */
  linked: boolean;
  /** Its key for an account is still kept here, also when it is not in that account any more. */
  has_key: boolean;
  /** It is the one that has remote control there. */
  remote: boolean;
  folders: string[];
  output: string | null;
  /** A chosen folder that is the person's whole home folder, or holds it. */
  whole_home: string | null;
  allow: RemoteAllow;
  editor: RemoteEditor;
  /** Photoshop: AI apps see and edit the photos that are open there already. */
  open_too: boolean;
  /** Whether there is a Photoshop for this kind of computer. */
  has_photoshop: boolean;
  /** It turns on when the person signs in to the computer. Null where the app cannot do that. */
  at_login: boolean | null;
  current: { app: string; verb: string; about: string; since: number } | null;
  activity: RemoteEntry[];
  /** Null where the app cannot do that. */
  photo_folder: PhotoFolder | null;
}

export type RemoteCommand =
  | 'remote_status'
  | 'remote_add_folder'
  | 'remote_choose_output'
  | 'remote_turn_off'
  | 'remote_cancel'
  | 'remote_clear_activity'
  | 'remote_forget'
  | 'remote_folder_on'
  | 'remote_folder_sign_in'
  | 'remote_folder_sign_in_cancel'
  | 'remote_folder_off'
  | 'remote_folder_choose'
  | 'remote_folder_again'
  | 'remote_folder_open';

export const remoteCall = (command: RemoteCommand) => invoke<RemoteStatus>(command);
/** `takeOver`: the person knows that this may end remote control on another computer. Without it, that is an error with the code
 * `take_over`. */
export const remoteTurnOn = (takeOver: boolean) => invoke<RemoteStatus>('remote_turn_on', { takeOver });
/** Null when the account could not be asked. */
export const remoteIncluded = () => invoke<Included | null>('remote_included');
export const remoteRemoveFolder = (path: string) => invoke<RemoteStatus>('remote_remove_folder', { path });

export const remoteSetAllow = (allow: RemoteAllow) => invoke<RemoteStatus>('remote_set_allow', { allow });

export const remoteSetEditor = (editor: RemoteEditor, openToo: boolean) =>
  invoke<RemoteStatus>('remote_set_editor', { editor, openToo });

export const remoteSetAtLogin = (on: boolean) => invoke<RemoteStatus>('remote_set_at_login', { on });

export const folderAnswer = (yes: boolean, question: FolderQuestion) =>
  invoke<RemoteStatus>('remote_folder_answer', { yes, question });

export const folderMerge = (what: FolderMerge, found: FoundPhotos) =>
  invoke<RemoteStatus>('remote_folder_merge', { what, of: found.of });

export const folderAtLogin = (on: boolean) => invoke<RemoteStatus>('remote_folder_at_login', { on });

/** `other`: the computer that has remote control. Null: the account did not say whether one does. */
export function takeOverText(other: string | null, here: string): string {
  if (other === null) {
    return 'Only one computer can have remote control, and your account did not say whether another one has it now. Use this one? If another one has it, remote control ends there, and your AI apps sign in again. Cloud photos go on there.';
  }
  const ends = 'Remote control ends there, and your AI apps sign in again. Cloud photos go on there.';
  return other === here
    ? `A computer with the same name as this one, "${other}", has remote control now. It may be this one, from before it was added again. Only one can have it. Use this one? ${ends}`
    : `"${other}" has remote control now, and only one computer can have it. Use this one instead? ${ends}`;
}

/** A computer that the person took out of the account somewhere else. */
export const KEY_LEFT = 'This computer is not in your account any more. Its key is still kept here.';

/** Why a file is not in the account. */
export const LEFT = {
  kind: 'Not a photo of a kind that can be kept',
  too_large: 'Larger than 100 MB',
  too_deep: 'In a folder inside a folder. Move it up one level',
  no_room: 'Your storage is full',
  no_album: 'Its folder could not become an album. Give the folder another name',
  refused: 'Your account did not take it',
  no_bin: 'Deleted in your account. Windows cannot move it to the Recycle Bin, so it stays here',
  in_use: 'Deleted in your account. It is in use here, so it stays for now'
} as const;

const photos = (n: number) => (n === 1 ? '1 photo' : `${n.toLocaleString()} photos`);

export function folderText(f: Pick<PhotoFolder, 'stage' | 'photos'>): string {
  if (f.stage === 'off') return 'Off';
  if (f.stage === 'sign_in') return 'Waiting for your browser';
  if (f.stage === 'starting') return 'Starting';
  return f.stage === 'waiting' ? 'Waiting' : `On, ${photos(f.photos)}`;
}

const size = (bytes: number) =>
  bytes < 999.5e6 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toLocaleString([], { maximumFractionDigits: 1 })} GB`;

export function foundText(f: FoundPhotos): string {
  const them = f.photos === 1 ? 'it' : 'them';
  return `This folder has ${photos(f.photos)} (${size(f.bytes)}). Add ${them} to your Editmamei account? From then on the folder and your account are the same: a photo you delete in one is deleted in the other. Here it goes to the Recycle Bin, or stays if Windows cannot put it there. In your account it goes to the trash for 30 days. A folder in it becomes an album, and other files stay only on this computer.`;
}

export function folderQuestion(q: FolderQuestion): { ask: string; yes: string; no: string } {
  const one = q.count === 1;
  const gone = `${photos(q.count)} ${one ? 'is' : 'are'} gone`;
  return q.kind === 'trash'
    ? {
        ask: one
          ? `${gone} from the folder. Move it to the trash of your account too? It stays in the trash for 30 days.`
          : `${gone} from the folder. Move them to the trash of your account too? They stay in the trash for 30 days.`,
        yes: 'Move to trash',
        no: one ? 'Bring it back' : 'Bring them back'
      }
    : {
        ask: one
          ? `${gone} from your account. Remove it from this computer too? If it is downloaded, it goes to the Recycle Bin, or stays if Windows cannot put it there.`
          : `${gone} from your account. Remove them from this computer too? Downloaded ones go to the Recycle Bin, or stay if Windows cannot put them there.`,
        yes: one ? 'Remove it here' : 'Remove them here',
        no: 'Keep what is here'
      };
}

export const EDITORS: { key: RemoteEditor; label: string; hint: string }[] = [
  { key: 'photoshop', label: 'Photoshop', hint: 'The Photoshop you have open, so you can go on with the same photos and layers there. It starts by itself when it is closed.' },
  { key: 'photocraft', label: 'PhotoCraft', hint: 'A PhotoCraft of its own, out of sight. It never touches what you have open.' }
];

export const OPEN_TOO = {
  label: 'Photos that are already open in Photoshop',
  hint: 'AI apps can see and edit these too. They never close them or save over them, and a checkpoint is set before the first edit of each. Off: AI apps reach only the photos they open themselves.'
};

export const SWITCHES: { key: keyof RemoteAllow; label: string; hint: string }[] = [
  { key: 'preview', label: 'See previews', hint: 'Small copies of the photos it opens or looks through are sent to the AI app. Off: it works from text and numbers alone.' },
  { key: 'edit', label: 'Edit', hint: 'Change photos that are open for it. Off: it can only look.' },
  { key: 'save', label: 'Save', hint: 'Make new files in your folder for finished photos.' },
  { key: 'receive', label: 'Get photos you add', hint: 'A photo you add in the AI app, from your phone for example, is copied to that folder so it can be edited here.' },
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

const thisBrowser = (): string => (typeof navigator === 'undefined' ? '' : navigator.userAgent);
const isMac = (userAgent: string): boolean => /macintosh/i.test(userAgent);

/** What the person signs in to, and where the app's icon is. */
export function placeNames(userAgent: string = thisBrowser()): { system: string; icon: string } {
  return isMac(userAgent) ? { system: 'your Mac', icon: 'in the menu bar' } : { system: 'Windows', icon: 'by the clock' };
}

/** When the computer may go to sleep. Windows and macOS are kept awake during an edit (awake.rs). */
export function sleepText(userAgent: string = thisBrowser()): string {
  return /windows/i.test(userAgent) || isMac(userAgent)
    ? 'The computer stays awake while an edit runs, but it can go to sleep between edits.'
    : 'Nothing can be edited while the computer sleeps, so keep it awake for as long as you need it.';
}

/** What becomes of it when the window is closed or the app is opened again. */
export function staysText(atLogin: boolean | null, userAgent: string = thisBrowser()): string {
  const { system, icon } = placeNames(userAgent);
  const next = atLogin ? `it turns on again when you sign in to ${system}.` : 'it is off when the app opens again.';
  return `It stays on with this window closed, until you turn it off or quit the app from its icon ${icon}. After that, ${next}`;
}

/** Editmamei Chat on the web, where a person asks for edits on this computer from anywhere. */
export const CHAT_ADDRESS = 'https://chat.editmamei.com';
/** What another AI app adds as a connector, to work on this computer. */
export const APP_ADDRESS = 'https://connect.editmamei.com/mcp/desktop';

/** What an AI app may do here, in a few words. */
export function allowText(a: RemoteAllow): string {
  const may = [a.preview && 'see previews', a.edit && 'edit', a.save && 'save', a.receive && 'get photos you add', a.send && 'send finished photos'].filter((w) => w !== false);
  if (!may.length) return 'Only see names and details';
  const all = may.length > 1 ? `${may.slice(0, -1).join(', ')} and ${may.at(-1)}` : may[0];
  return all.charAt(0).toUpperCase() + all.slice(1);
}

/** The folders in one line. */
export function sharedText(s: Pick<RemoteStatus, 'folders' | 'output'>): string {
  const n = s.folders.length;
  const shared = n ? `${n} ${n === 1 ? 'folder' : 'folders'} shared` : 'No folder shared';
  // The folder's own name; the whole path is inside.
  return s.output ? `${shared}, finished photos go to ${s.output.split(/[\\/]/).filter(Boolean).at(-1) ?? s.output}` : `${shared}, no folder for finished photos`;
}

/**
 * Whether the page goes through the setup steps. Turning it on the first time gives this computer remote control while it is
 * still starting, and the steps stay until that has ended: `before` is what the page showed last.
 */
export function inSteps(before: boolean, phase: RemotePhase, has: boolean): boolean {
  if (phase === 'off') return !has;
  if (phase === 'sign_in' || phase === 'starting') return before || !has;
  return false;
}

/** For someone who shares far more than photos. */
export const homeText = (folder: string): string =>
  `${folder} holds your whole home folder. AI apps can see the names of all the files in it, and open any photo there. It is safer to choose only the folders your photos are in.`;

/** What is still to choose before it can be on, with the call that asks the person for it. */
export function missing(s: Pick<RemoteStatus, 'folders' | 'output'>): { command: 'remote_add_folder' | 'remote_choose_output'; what: string }[] {
  return [
    ...(s.folders.length ? [] : [{ command: 'remote_add_folder' as const, what: 'a folder of photos to share' }]),
    ...(s.output ? [] : [{ command: 'remote_choose_output' as const, what: 'a folder for finished photos' }])
  ];
}

import { errorCode, errorText } from './errors';
import { listenHere } from './window-events';
import {
  folderAnswer,
  folderAtLogin,
  folderMerge,
  remoteCall,
  remoteIncluded,
  remoteRemoveFolder,
  remoteSetAllow,
  remoteSetAtLogin,
  remoteSetEditor,
  type FolderMerge,
  type FolderQuestion,
  type FoundPhotos,
  type Included,
  type RemoteAllow,
  type RemoteCommand,
  type RemoteEditor,
  type RemoteStatus
} from './remote';

/** Remote control, shared by its page and the sidebar. Rust sends the whole status at every change. */
class Remote {
  status = $state<RemoteStatus | null>(null);
  /** What went wrong last on the page of remote control, and with the photo folder. */
  error = $state('');
  folderError = $state('');
  /** The command in progress. */
  busy = $state<string>('');

  /** What the plan has, as last heard. */
  private included = $state<Included | null>(null);

  /** Whether the person sees any of it: their plan has it, or this computer is in their account already, so that it can always
   * be turned off. */
  get shown(): boolean {
    return !!this.status?.available && (this.status.linked || !!this.included?.computer);
  }

  /** Only a clear no is one: an account that could not be asked may well have it. */
  get hasStorage(): boolean {
    return this.included?.storage !== false;
  }

  /** Asks the account what the plan has. An answer that did not come leaves the last one. */
  async ask(): Promise<void> {
    const now = await remoteIncluded().catch(() => null);
    if (now) this.included = now;
  }

  /** Reads the status once and follows it. Returns how to stop. */
  start(): () => void {
    const off = listenHere<RemoteStatus>('remote://status', (e) => (this.status = e.payload));
    void this.refresh();
    return () => void off.then((f) => f());
  }

  /** What the person changed in the system's own settings is not told to the app. */
  async refresh(): Promise<void> {
    const now = await remoteCall('remote_status').catch(() => null);
    if (now) this.status = now;
  }

  private async run(name: string, f: () => Promise<RemoteStatus>): Promise<void> {
    const folder = name.startsWith('remote_folder');
    if (folder) this.folderError = '';
    else this.error = '';
    this.busy = name;
    try {
      this.status = await f();
    } catch (e) {
      // Turned off while it was starting: that is what the person asked for.
      if (errorCode(e) === 'cancelled') return;
      if (folder) this.folderError = errorText(e);
      else this.error = errorText(e);
    } finally {
      if (this.busy === name) this.busy = '';
    }
  }

  call = (command: RemoteCommand) => this.run(command, () => remoteCall(command));
  removeFolder = (path: string) => this.run('remote_remove_folder', () => remoteRemoveFolder(path));
  setAllow = (allow: RemoteAllow) => this.run('remote_set_allow', () => remoteSetAllow(allow));
  setEditor = (editor: RemoteEditor, openToo: boolean) => this.run('remote_set_editor', () => remoteSetEditor(editor, openToo));
  setAtLogin = (on: boolean) => this.run('remote_set_at_login', () => remoteSetAtLogin(on));
  answerFolder = (yes: boolean, q: FolderQuestion) => this.run('remote_folder_answer', () => folderAnswer(yes, q));
  mergeFolder = (what: FolderMerge, found: FoundPhotos) => this.run('remote_folder_merge', () => folderMerge(what, found));
  setFolderAtLogin = (on: boolean) => this.run('remote_folder_at_login', () => folderAtLogin(on));
}

export const remote = new Remote();

/** A box that the person changed, once the answer is there. It may have been refused: then it goes back to what is so. */
export async function settle(box: { checked: boolean }, answered: Promise<void>, now: () => boolean | null | undefined): Promise<void> {
  await answered;
  box.checked = now() ?? false;
}

/** The same for a choice of one: the box that was left has to be marked again, too. */
export async function settleOne(boxes: Iterable<{ checked: boolean; value: string }>, answered: Promise<void>, now: () => string | undefined): Promise<void> {
  await answered;
  for (const box of boxes) box.checked = box.value === now();
}

import { connectLinkState as link } from './connect-state.svelte';
import { errorCode, errorText } from './errors';
import { listenHere } from './window-events';
import {
  folderAnswer,
  folderAtLogin,
  folderMerge,
  PLAN_PREVIEWS,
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

const USED = 'editmamei.remote.used.v1';

function usedHere(): boolean {
  try {
    return localStorage.getItem(USED) === 'true';
  } catch {
    return false;
  }
}

/** Remote control, shared by its page and the sidebar. Rust sends the whole status at every change. */
class Remote {
  status = $state<RemoteStatus | null>(null);
  /** What went wrong last on the page of remote control, and with the photo folder. */
  error = $state('');
  folderError = $state('');
  /** The command in progress. */
  busy = $state<string>('');

  /** What the plan has, as last heard, and whether someone was signed in then. */
  private included = $state<(Included & { signedIn: boolean }) | null>(null);
  private asked = 0;
  /** The question that `included` answers. */
  private heard = 0;

  /** The page was here for someone on this computer before. */
  private used = $state(usedHere());
  planPreviews = $state(PLAN_PREVIEWS);

  /** An answer from before a sign-in or a sign-out says nothing about now. */
  private get has(): Included | null {
    return this.included?.signedIn === link.linked ? this.included : null;
  }

  /** This computer is in an account, or on its way into one. */
  get inAccount(): boolean {
    const s = this.status;
    return !!s?.available && (s.linked || s.phase !== 'off' || this.folderGoing);
  }

  private get folderGoing(): boolean {
    return !!this.status?.photo_folder && this.status.photo_folder.stage !== 'off';
  }

  /** Whether the person sees the real page: their plan has it, or this computer is in an account already, so that it can always
   * be turned off. Until the account has answered, someone who is signed in keeps the page that was here. */
  get shown(): boolean {
    if (!this.status?.available) return false;
    return this.inAccount || (this.has ? this.has.computer : link.linked && this.used);
  }

  /** What stands in the place of the page: a preview that asks to sign in, or one that leads to the plans. */
  get preview(): 'sign_in' | 'plan' | null {
    if (!this.status?.available || this.shown || !link.status) return null;
    if (!link.linked) return this.used || this.planPreviews ? 'sign_in' : null;
    return this.planPreviews && this.has?.computer === false ? 'plan' : null;
  }

  /** What the account calls its plan, to be shown. It opens nothing. */
  get plan(): string | null {
    return (link.linked && this.has?.plan) || null;
  }

  /** The account said that the plan lacks it. */
  get notInPlan(): boolean {
    return link.linked && !this.shown && this.has?.computer === false;
  }

  get storagePreview(): boolean {
    return this.planPreviews && !!this.status?.available && link.linked && this.has?.storage === false;
  }

  /** Only a clear no is one: an account that could not be asked may well have it, and so may someone who is signed out. */
  get hasStorage(): boolean {
    return !link.linked || this.has?.storage !== false;
  }

  /** Keeps the tab here, as a preview, once the person is signed out. */
  private remember(): void {
    if (this.used || !this.shown) return;
    this.used = true;
    try {
      localStorage.setItem(USED, 'true');
    } catch {
      // Storage is not available: it lasts until the app closes.
    }
  }

  /** Asks the account what the plan has. An answer that did not come leaves the last one. */
  async ask(): Promise<void> {
    const ask = ++this.asked;
    const signedIn = link.linked;
    const now = await remoteIncluded().catch(() => null);
    if (!now || ask < this.heard) return;
    this.heard = ask;
    this.included = { ...now, signedIn };
    this.remember();
  }

  /** Takes this computer out of the account, which turns off all of it. Says why when that did not work, or ''. */
  async leave(): Promise<string> {
    this.error = '';
    this.busy = 'remote_forget';
    try {
      // Only this ends a sign-in for the folder that waits for the browser, and the computer cannot leave before that ends.
      if (this.folderGoing) this.status = await remoteCall('remote_folder_off');
      this.status = await remoteCall('remote_forget');
      // The browser may have been faster.
      if (this.folderGoing) this.status = await remoteCall('remote_folder_off');
      return this.status?.linked ? 'Try again in a moment.' : '';
    } catch (e) {
      return errorText(e);
    } finally {
      if (this.busy === 'remote_forget') this.busy = '';
    }
  }

  /** Reads the status once and follows it. Returns how to stop. */
  start(): () => void {
    const off = listenHere<RemoteStatus>('remote://status', (e) => {
      this.status = e.payload;
      this.remember();
    });
    void this.refresh();
    return () => void off.then((f) => f());
  }

  /** What the person changed in the system's own settings is not told to the app. */
  async refresh(): Promise<void> {
    const now = await remoteCall('remote_status').catch(() => null);
    if (!now) return;
    this.status = now;
    this.remember();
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

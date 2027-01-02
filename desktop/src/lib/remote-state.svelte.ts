import { connectLinkState as link } from './connect-state.svelte';
import { errorCode, errorText } from './errors';
import { listenHere } from './window-events';
import {
  folderAnswer,
  folderAtLogin,
  folderMerge,
  missing,
  PLAN_PREVIEWS,
  remoteCall,
  remoteIncluded,
  remoteRemoveFolder,
  remoteSetAllow,
  remoteSetAtLogin,
  remoteSetEditor,
  remoteTurnOn,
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
  /** Photos that could not be added after the person left the page, and the sign-in (`account.era`) they were added with. */
  notAdded = $state.raw<{ era: number; sentence: string } | null>(null);
  /** The command in progress. */
  busy = $state<string>('');

  /** The person is asked whether another computer may lose remote control to this one. */
  private question = $state<{ from: string | null; signedIn: boolean } | null>(null);

  /** What the plan has, as last heard, and whether someone was signed in then. */
  private included = $state<(Included & { signedIn: boolean }) | null>(null);
  /** Counts what came in about the status: a look that began before the newest of it says nothing new. */
  private news = 0;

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

  /** There is something of an account here to take away: also the key of a computer that is not in it any more. */
  get toForget(): boolean {
    return this.inAccount || !!this.status?.has_key;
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

  /** The other computer that has remote control, by its name. */
  get elsewhere(): string | null {
    return (!this.status?.remote && this.has?.remote_on) || null;
  }

  /** What the person is asked before it is turned on: which computer loses it, by its name, or null where that is not known. */
  get takesOver(): { from: string | null } | null {
    return this.question?.signedIn === link.linked ? this.question : null;
  }

  /** Turning it on here may end it on another computer, and the account did not say whether there is one. */
  get mayTakeOver(): boolean {
    return !this.status?.remote && this.has?.remote_on === undefined;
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

  /** Asks the account what the plan has. An answer that did not come leaves the last one. Whether one came. */
  async ask(): Promise<boolean> {
    const ask = ++this.asked;
    const signedIn = link.linked;
    const now = await remoteIncluded().catch(() => null);
    if (!now) return false;
    if (ask < this.heard) return true;
    this.heard = ask;
    this.included = { ...now, signedIn };
    this.remember();
    return true;
  }

  private take(s: RemoteStatus): void {
    this.news++;
    this.status = s;
  }

  /**
   * Takes this computer out of the account, which turns off all of it. Null when that worked, or why it did not. `out`: the
   * account does not have it any more, and only its key is still here.
   */
  async leave(): Promise<{ why: string; out: boolean } | null> {
    this.error = '';
    this.busy = 'remote_forget';
    try {
      // Only this ends a sign-in for the folder that waits for the browser, and the computer cannot leave before that ends.
      if (this.folderGoing) this.take(await remoteCall('remote_folder_off'));
      this.take(await remoteCall('remote_forget'));
      // The browser may have been faster.
      if (this.folderGoing) this.take(await remoteCall('remote_folder_off'));
      return this.status?.has_key ? { why: 'Try again in a moment.', out: false } : null;
    } catch (e) {
      return { why: errorText(e), out: errorCode(e) === 'key_left' };
    } finally {
      if (this.busy === 'remote_forget') this.busy = '';
    }
  }

  /** Reads the status once and follows it. Returns how to stop. */
  start(): () => void {
    const off = listenHere<RemoteStatus>('remote://status', (e) => {
      const lost = !!this.status?.remote && !e.payload.remote && e.payload.has_key;
      this.take(e.payload);
      this.remember();
      // The page names the computer that has it now.
      if (lost) void this.ask();
    });
    void this.refresh();
    return () => void off.then((f) => f());
  }

  /** What the person changed in the system's own settings is not told to the app. */
  async refresh(): Promise<void> {
    const news = this.news;
    const now = await remoteCall('remote_status').catch(() => null);
    if (!now || news !== this.news) return;
    this.take(now);
    this.remember();
  }

  private async run(name: string, f: () => Promise<RemoteStatus>): Promise<void> {
    const folder = name.startsWith('remote_folder');
    if (folder) this.folderError = '';
    else this.error = '';
    this.busy = name;
    try {
      this.take(await f());
    } catch (e) {
      // Turned off while it was starting: that is what the person asked for.
      if (errorCode(e) === 'cancelled') return;
      if (folder) this.folderError = errorText(e);
      else this.error = errorText(e);
    } finally {
      if (this.busy === name) this.busy = '';
    }
  }

  /**
   * Turns it on, and asks for the folders that are missing on the way. It stays off when the person closes one of those windows,
   * when a folder is refused, and when they chose their whole home folder: they read what that shows first.
   */
  async chooseAndTurnOn(): Promise<void> {
    const whole = this.status?.whole_home;
    for (const { command } of this.status ? missing(this.status) : []) {
      await this.call(command);
      if (this.error || !this.status || missing(this.status).some((m) => m.command === command)) return;
    }
    if (this.status?.whole_home && this.status.whole_home !== whole) {
      this.error = 'It is still off, because you chose your whole home folder. Read the note at the folders, then turn it on or choose another folder.';
      return;
    }
    await this.turnOn();
  }

  /** Turns it on. The person is asked first, unless this computer has it or the account says just now that none does. */
  async turnOn(): Promise<void> {
    this.question = null;
    if (this.status?.remote) return this.begin(false);
    this.error = '';
    this.busy = 'remote_turn_on';
    const fresh = await this.ask();
    if (this.busy === 'remote_turn_on') this.busy = '';
    const has = fresh ? this.has?.remote_on : undefined;
    if (has === null) return this.begin(true);
    this.question = { from: has || null, signedIn: link.linked };
  }

  /** The person's answer to `takesOver`. */
  async takeOver(yes: boolean): Promise<void> {
    const asked = this.takesOver;
    this.question = null;
    if (yes && asked) await this.begin(true);
  }

  private begin(takeOver: boolean): Promise<void> {
    return this.run('remote_turn_on', async () => {
      try {
        return await remoteTurnOn(takeOver);
      } catch (e) {
        if (errorCode(e) !== 'take_over') throw e;
        // The page did not know yet that this computer has lost it.
        this.question = { from: null, signedIn: link.linked };
        return remoteCall('remote_status');
      }
    });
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

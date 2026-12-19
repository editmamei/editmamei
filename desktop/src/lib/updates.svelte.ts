// New versions of the app: the check when it opens, the question to an earlier install, and the install itself.
// One state for the banner and Settings, Updates and about, so both show the same update and the same progress.
import { updateCheck, updateCheckAtLaunch, updateInstall, updateSettings, updateSettingsSet } from './cli';
import type { UpdateInfo, UpdateSettings } from './cli';
import { errorText } from './errors';

export interface UpdateCalls {
  settings: () => Promise<UpdateSettings>;
  set: (on: boolean) => Promise<UpdateSettings>;
  check: () => Promise<UpdateInfo | null>;
  checkAtLaunch: () => Promise<UpdateInfo | null>;
  install: () => Promise<void>;
}

const app: UpdateCalls = {
  settings: updateSettings,
  set: updateSettingsSet,
  check: updateCheck,
  checkAtLaunch: updateCheckAtLaunch,
  install: updateInstall
};

export class Updates {
  settings = $state<UpdateSettings | null>(null);
  update = $state<UpdateInfo | null>(null);
  checking = $state(false);
  installing = $state(false);
  saving = $state(false);
  /** What the last check or install said. */
  note = $state('');
  /** Why the answer to the question, or the setting, was not saved. */
  settingError = $state('');
  /** The version "Later" was chosen for. Kept in memory only, so the next launch offers it again. */
  later = $state<string | null>(null);

  #calls: UpdateCalls;
  #started = false;
  /** Counts the button's checks: a launch check that ends after one is out of date. */
  #asked = 0;

  constructor(calls: UpdateCalls = app) {
    this.#calls = calls;
  }

  /** The question to an install from before the check existed. */
  get asking(): boolean {
    return this.settings?.launch === 'ask';
  }

  /** The update the banner offers: none once it was put off, until it is being installed from Settings. */
  get offered(): UpdateInfo | null {
    return this.update && (this.installing || this.later !== this.update.version) ? this.update : null;
  }

  /** When the app opens, once. Never throws: a launch check that fails says nothing. */
  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    await this.refresh();
    if (this.settings?.launch === 'check') await this.#checkQuietly();
  }

  /** Reads the setting again, after offline mode changed or the settings file was reset. */
  async refresh(): Promise<void> {
    const blocked = this.settings?.blocked;
    try {
      this.settings = await this.#calls.settings();
    } catch {
      // Not known: nothing is asked and nothing is checked.
      this.settings = null;
    }
    // An error from before offline mode changed no longer says anything true.
    if (this.settings?.blocked !== blocked) this.settingError = '';
  }

  async #checkQuietly(): Promise<void> {
    const asked = this.#asked;
    try {
      const found = await this.#calls.checkAtLaunch();
      if (found && asked === this.#asked) this.update = found;
    } catch {
      // silent
    }
  }

  /** Saves the choice. False when it was not saved. */
  async choose(on: boolean): Promise<boolean> {
    if (this.saving) return false;
    this.saving = true;
    this.settingError = '';
    try {
      this.settings = await this.#calls.set(on);
      return true;
    } catch (e) {
      this.settingError = errorText(e);
      // Offline mode may have been turned on outside the app.
      await this.refresh();
      return false;
    } finally {
      this.saving = false;
    }
  }

  /** The answer to the question. A yes checks right away. */
  async answer(on: boolean): Promise<void> {
    if ((await this.choose(on)) && this.settings?.launch === 'check') await this.#checkQuietly();
  }

  putOff(): void {
    this.later = this.update?.version ?? null;
    this.note = '';
  }

  /** The button in Settings: it says what it found, and why it failed. */
  async check(): Promise<void> {
    if (this.checking || this.installing) return;
    this.checking = true;
    this.#asked++;
    this.note = '';
    try {
      this.update = await this.#calls.check();
      if (!this.update) this.note = 'You are on the latest version.';
    } catch (e) {
      this.note = errorText(e);
    }
    this.checking = false;
  }

  async install(): Promise<void> {
    if (this.installing || this.checking || !this.update) return;
    this.installing = true;
    this.note = 'Downloading and installing. The app restarts by itself when it is done, so wait before you start an edit.';
    try {
      await this.#calls.install();
    } catch (e) {
      this.note = errorText(e);
      this.installing = false;
    }
  }
}

export const updates = new Updates();

/** Whether an install has to ask first: it closes a chat with messages in it. */
export const needsConfirm = (messages: readonly unknown[]): boolean => messages.length > 0;

/** What the person is told before an install closes a chat with messages in it. */
export function restartWarning(chat: { keep: boolean; savedId: string | null }): string {
  if (chat.keep && chat.savedId) {
    return 'The app will restart. This chat is saved, so you can open it again afterwards. Install and restart?';
  }
  return 'This closes your chat. The conversation is not saved. Install and restart anyway?';
}

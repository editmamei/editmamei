// New versions of the app: the check when it opens and once a day after that, the question to an earlier install, and
// the install itself.
// One state for the banner and Settings, Updates and about, so both show the same update and the same progress.
import { updateCheck, updateCheckAtLaunch, updateInstall, updateSettings, updateSettingsSet } from './cli';
import type { UpdateInfo, UpdateSettings } from './cli';
import { errorText } from './errors';
import { OWN_NAME, type RemoteStatus } from './remote';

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

const DAY = 24 * 60 * 60_000;
/** How often the app looks whether a day has passed. A timer of a whole day would stand still while the computer sleeps. */
const LOOK_AT_THE_CLOCK = 30 * 60_000;
/** How long an install waits for the chat to be saved. */
const SAVING_CHAT = 3000;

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
  /** When the last check that nobody asked for began. */
  #looked = 0;
  /** Counts the answers to the button: a launch check that began before one is out of date. A check that failed is no answer. */
  #answered = 0;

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
    setInterval(() => void this.daily(), LOOK_AT_THE_CLOCK);
    await this.refresh();
    if (this.settings?.launch === 'check') await this.#checkQuietly();
  }

  /** Once a day while the app stays open. The setting is read again first: offline mode may be on by now. */
  async daily(): Promise<void> {
    if (Math.abs(Date.now() - this.#looked) < DAY || this.checking || this.installing) return;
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
    const answered = this.#answered;
    this.#looked = Date.now();
    try {
      const found = await this.#calls.checkAtLaunch();
      if (found && answered === this.#answered) this.update = found;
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
    this.note = '';
    try {
      this.update = await this.#calls.check();
      this.#answered++;
      if (!this.update) this.note = 'You are on the latest version.';
    } catch (e) {
      this.note = errorText(e);
    }
    this.checking = false;
  }

  /** `save`: what has to be on disk before the app closes. One that fails or hangs does not stop the install. */
  async install(save: () => Promise<void> = async () => {}): Promise<void> {
    if (this.installing || this.checking || !this.update) return;
    this.installing = true;
    this.note = 'Downloading and installing. The app restarts by itself when it is done, so wait before you start an edit.';
    await Promise.race([save().catch(() => {}), new Promise((r) => setTimeout(r, SAVING_CHAT))]);
    try {
      await this.#calls.install();
    } catch (e) {
      this.note = errorText(e);
      this.installing = false;
    }
  }
}

export const updates = new Updates();

/** An edit is many steps, and the AI app thinks between them. In milliseconds. */
const BETWEEN_STEPS = 5 * 60_000;

/** The AI app that works on this computer through remote control, now or a moment ago. */
export function workingHere(remote: RemoteStatus | null, now = Date.now()): string | null {
  // Only while it is on: that is what an update stops, and what it brings back.
  if (!remote || !['starting', 'on', 'waiting'].includes(remote.phase)) return null;
  if (remote.current) return remote.current.app;
  // The app itself copies photos after an AI app has saved them.
  const last = remote.activity.find((e) => e.app !== OWN_NAME);
  return last && now - (last.at * 1000 + last.ms) < BETWEEN_STEPS ? last.app : null;
}

/** Whether an install has to ask first: it closes a chat with messages in it, or stops an AI app at work. */
export const needsConfirm = (messages: readonly unknown[], working: string | null = null): boolean =>
  messages.length > 0 || working !== null;

/** What becomes of the work of an AI app that an install stops. */
function remoteWarning(app: string, remote: Pick<RemoteStatus, 'editor' | 'allow'>): string {
  const photos =
    remote.editor === 'photoshop'
      ? 'Its photos stay open in Photoshop.'
      : remote.allow.save
        ? 'The app tries to keep the photos that are still open, with their layers.'
        : 'Photos that are still open are closed without being kept, because Save is switched off.';
  return `${app} is working on this computer through Remote control, and this stops it. ${photos} Remote control turns on again after the restart.`;
}

/** What the person is told before an install closes a chat with messages in it, or stops an AI app at work. */
export function restartWarning(
  chat: { keep: boolean; savedId: string | null } | null,
  working: string | null = null,
  remote: Pick<RemoteStatus, 'editor' | 'allow'> | null = null
): string {
  const say: string[] = [];
  if (working && remote) say.push(remoteWarning(working, remote));
  const saved = !chat || (chat.keep && chat.savedId);
  if (chat) {
    say.push(
      saved
        ? 'The app will restart. This chat is saved, so you can open it again afterwards.'
        : 'This closes your chat. The conversation is not saved.'
    );
  }
  say.push(saved ? 'Install and restart?' : 'Install and restart anyway?');
  return say.join(' ');
}

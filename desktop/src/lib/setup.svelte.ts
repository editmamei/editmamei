import { chat } from './chat/chat.svelte';
import { aiSettings } from './chat/settings.svelte';
import { getStatus, isCurrentClient, launcherPath, openGimpDownload, type StatusReport } from './cli';
import { engine } from './engine.svelte';
import { errorText } from './errors';
import { gettingStarted, isLinux, isSetUp, noEditorIn, readyLine, visibleClients, type StartInput, type StepActionId } from './guidance';
import { nav, openSettings } from './nav.svelte';
import { signIn } from './sign-in';

const DONE = 'editmamei.setup.done.v1';

function doneHere(): boolean {
  try {
    return localStorage.getItem(DONE) === 'true';
  } catch {
    return false;
  }
}

/** The checks behind Home's line and its setup steps, shared with Settings, "Setup and repair". */
export class SetupChecks {
  status = $state<StatusReport | null>(null);
  statusError = $state('');
  restarting = $state(false);
  rechecking = $state(false);
  gimpError = $state('');
  private launcher = $state('');
  /** This install had everything it needs once: from then on Home shows the team, and only says what is wrong. */
  private done = $state(doneHere());

  private get input(): StartInput {
    const linux = isLinux();
    return {
      engine: { status: engine.status, error: engine.error, restarting: this.restarting },
      editor: engine.editor,
      ping: engine.ping,
      clients: this.status ? visibleClients(this.status.clients, linux) : null,
      noEditorFound: this.status ? noEditorIn(this.status.editors) : null,
      leftOut: engine.missingEditor === 'left-out',
      awaitingRestart: engine.awaitingRestart,
      linux,
      clientIsCurrent: (c) => isCurrentClient(c, this.launcher),
      chat: {
        provider: aiSettings.provider,
        loaded: !chat.checking,
        blocker: chat.aiBlocker,
        editmameiAi: chat.usingEditmameiKey,
        signIn: chat.needsSignIn
      }
    };
  }

  get steps() {
    return gettingStarted(this.input);
  }

  get line() {
    return readyLine(this.steps, this.statusError);
  }

  /** Home shows the steps: something this install never had is missing. */
  get firstTime(): boolean {
    return !this.done && isSetUp(this.input) === false;
  }

  /** No editor on this computer, as far as is known. */
  get noEditor(): boolean {
    const i = this.input;
    return i.noEditorFound === true && this.steps[1].state !== 'done';
  }

  /** Keeps that this install is set up, once it is. */
  remember(): void {
    if (this.done || isSetUp(this.input) !== true) return;
    this.done = true;
    try {
      localStorage.setItem(DONE, 'true');
    } catch {
      // Storage is not available: it lasts until the app closes.
    }
  }

  load = async (): Promise<void> => {
    try {
      this.launcher = await launcherPath();
      this.status = await getStatus();
      this.statusError = '';
    } catch (e) {
      this.statusError = errorText(e);
    }
  };

  /** Runs every check. The first one after the app opens starts the engine. */
  async start(): Promise<void> {
    void this.load();
    void chat.refresh();
    // Another screen may be starting it already: the editor is asked once it runs.
    await engine.ready().catch(() => {});
    await engine.runPing();
  }

  async restart(): Promise<void> {
    this.restarting = true;
    void this.load();
    try {
      await engine.restart();
    } finally {
      this.restarting = false;
    }
  }

  private async recheck(): Promise<void> {
    if (this.rechecking) return;
    this.rechecking = true;
    try {
      await engine.lookAgain();
    } finally {
      this.rechecking = false;
    }
  }

  /** The button of a step has nothing to do now. */
  busy(id: StepActionId): boolean {
    const starting = this.restarting || engine.status === 'starting';
    return (id === 'restart' && starting) || (id === 'recheck' && (starting || this.rechecking));
  }

  act = (id: StepActionId): void => {
    if (id === 'restart') void this.restart();
    else if (id === 'recheck') {
      // A new install shows up only in a fresh status report.
      void this.load();
      void this.recheck();
    } else if (id === 'gimp') {
      this.gimpError = '';
      openGimpDownload().catch((e) => (this.gimpError = errorText(e)));
    } else if (id === 'setup') openSettings('apps');
    else if (id === 'editors') openSettings('general');
    else if (id === 'signin') {
      // The Account page shows how the sign-in goes, and has its Cancel.
      nav.current = 'account';
      void signIn();
    } else openSettings('models');
  };
}

export const setup = new SetupChecks();

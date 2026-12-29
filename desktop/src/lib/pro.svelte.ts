// Pro that comes with the sign-in. Rust asks the account, activates the license and keeps the key (pro.rs); the window hears
// one word and starts the engine again, since the engine loads the Pro tools only when it starts.
import { invoke } from '@tauri-apps/api/core';
import { chat } from './chat/chat.svelte';
import { connectLinkState as link } from './connect-state.svelte';
import { edition } from './edition.svelte';
import { engine } from './engine.svelte';
import { proUnlocked } from './guidance';
import { heardFound, leftSentence, type ProFound, type ProLeft } from './pro-words';
import { proToolsLocked } from './tool-names';

/** How long after "Upgrade to Pro" a return to the window counts as coming back from buying it. */
const BUYING_MS = 60 * 60_000;
/** The least time between two questions that a return to the window asks. */
const AGAIN_MS = 15_000;

class AccountPro {
  asking = $state(false);
  /** How the last question ended; null before one, and after a sign-out. */
  found = $state<ProFound | null>(null);
  /** Pro on this computer came with the sign-in, so signing out turns it off. */
  fromAccount = $state(false);
  /** What just changed, in a sentence, until the person closes it. */
  notice = $state('');
  restarting = $state(false);
  /** The engine start that Pro came on or went off under, while the person has not restarted it. */
  private due = $state<{ start: number; pro: 'on' | 'off' } | null>(null);
  /** Counts the person's own steps (`forget`): what was asked or started before one has nothing to say after it. */
  private era = 0;
  private buyingUntil = 0;
  private askedAt = 0;
  /** An answer that came while the person was signing out. It counts only when that sign-out fails. */
  private held: ProFound | null = null;
  /** The last question was the app's own, at its start: how it ended is told on the plan's own pages only. */
  quiet = $state(false);
  /** Someone signed in while a question was open. */
  private again = false;

  /** Pro came on or went off, and the engine has to start again to follow. The person says when: it was in use. */
  get restartDue(): 'on' | 'off' | null {
    return this.due?.start === engine.starts ? this.due.pro : null;
  }

  /** The license works, and the running engine started without the Pro tools. */
  get waiting(): boolean {
    return engine.status === 'ready' && edition.license?.entitled === true && !edition.toolsLoaded;
  }

  async refresh(): Promise<void> {
    this.fromAccount = (await invoke<boolean>('pro_from_account').catch(() => false)) === true;
  }

  /**
   * The app has started. Someone who is signed in gets the Pro they have, once the engine is up: it knows whether Pro is on.
   * Rust leaves Pro off where the person turned it off.
   */
  async start(): Promise<void> {
    if (!link.linked) return;
    const era = this.era;
    await engine.ready().catch(() => {});
    // The person was faster, or there is nothing to turn on.
    if (era !== this.era || this.askedAt || edition.isPro) return;
    await this.ask(true);
  }

  /**
   * Turns Pro on when the account has it. The account asks the payment service about the person's email; at a start only when
   * that service has them as a customer already.
   */
  async ask(atStart = false): Promise<void> {
    if (!link.linked) return;
    if (this.asking) {
      this.again = true;
      return;
    }
    const era = this.era;
    this.asking = true;
    this.again = false;
    this.quiet = atStart;
    this.found = null;
    this.notice = '';
    this.askedAt = Date.now();
    const found = await invoke('pro_turn_on', { atStart }).then(heardFound, () => 'unchecked' as const);
    if (era !== this.era) return;
    this.asking = false;
    if (link.unlinking) this.held = found;
    else await this.arrived(found);
  }

  private async arrived(found: ProFound): Promise<void> {
    const era = this.era;
    const atStart = this.quiet;
    // Nobody asked, so "no Pro" and "could not check" are not news.
    this.found = atStart && (found === 'none' || found === 'unchecked') ? null : found;
    if (found === 'signed_out') {
      await link.refresh();
      // The question was the ended sign-in's; the person has signed in again since.
      if (this.again) await this.ask();
      return;
    }
    // Only an answer from before any activation is asked for again without the person: each activation can take a place.
    if (found !== 'none' && found !== 'unchecked' && found !== 'stopped' && found !== 'waits') this.buyingUntil = 0;
    await this.refresh();
    if (found !== 'on' && found !== 'already') return;
    await edition.refresh();
    await engine.ready().catch(() => {});
    if (era !== this.era) return;
    // Turned on by another app since the engine started, or not at all new.
    if (found === 'already' && edition.toolsLoaded) return;
    // Nobody asked, and only locked tools are sure to need a restart. An engine without any may be downloading them, which a
    // restart would break off.
    if (found === 'already' && atStart && !proToolsLocked(engine.tools)) return;
    // A restart ends the chat's turn and closes photos that are open in an editor without a window.
    if (chat.busy || engine.used) this.due = { start: engine.starts, pro: 'on' };
    else await this.restart();
  }

  /** Starts the engine again, with the Pro tools or without them. */
  async restart(): Promise<void> {
    const era = this.era;
    const off = this.restartDue === 'off';
    this.restarting = true;
    try {
      await engine.restart();
      // After a sign-out or a deactivation in the meantime Pro is not on any more.
      if (era === this.era && !off)
        this.notice =
          engine.status === 'ready'
            ? `Editmamei Pro is on. ${proUnlocked((t) => engine.hasTool(t))}`
            : "Editmamei Pro is on, but the engine didn't restart. Restart it in Settings, under Setup and repair.";
    } finally {
      this.restarting = false;
    }
    await edition.refresh();
  }

  later(): void {
    this.due = null;
  }

  /** The person signed out, activated a key or deactivated this computer: nothing from before that holds any more. */
  forget(): void {
    this.era++;
    this.asking = false;
    this.again = false;
    this.held = null;
    this.buyingUntil = 0;
    this.found = null;
    this.due = null;
    this.notice = '';
  }

  /** The pricing page was opened. */
  buying(): void {
    this.buyingUntil = Date.now() + BUYING_MS;
    this.askedAt = 0;
  }

  /** The window is in front again: someone back from buying Pro has it a moment later. */
  back(): void {
    const now = Date.now();
    if (now < this.buyingUntil && now - this.askedAt >= AGAIN_MS && !edition.isPro) void this.ask();
  }

  /**
   * After a sign-out. `left`: what it did to Pro that came with the sign-in. `warned`: the person agreed to the restart that
   * takes the Pro tools away.
   */
  async signedOut(left: ProLeft | null | undefined, warned = false): Promise<void> {
    this.forget();
    if (left) this.notice = leftSentence(left);
    await this.refresh();
    if (!left || left === 'still_on') return;
    await engine.settled();
    if (engine.status === 'starting') await engine.ready().catch(() => {});
    await edition.refresh();
    // The engine keeps the tools it started with. One that has no Pro tools has nothing to lose.
    if (!edition.toolsLoaded) return;
    if (!warned && (chat.busy || engine.used)) {
      this.due = { start: engine.starts, pro: 'off' };
      return;
    }
    await engine.restart();
    await edition.refresh();
  }

  /** A sign-out did not work: the person is still signed in. */
  async stayed(): Promise<void> {
    const held = this.held;
    this.held = null;
    if (held) await this.arrived(held);
  }
}

export const pro = new AccountPro();

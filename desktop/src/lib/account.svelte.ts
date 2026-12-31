// The person's Editmamei account as the window shows it: the credits left and what the month took. The sign-in itself is
// connect-state's, and its tokens never leave Rust.
import { invoke } from '@tauri-apps/api/core';
import type { AccountAnswer, AccountIO } from './chat/account-ai';
import { readCredits, type Credits } from './chat/credits';
import { errorCode, errorText } from './errors';
import { connectLinkState as link } from './connect-state.svelte';

/** Opens a page of the account on the web. Rust holds the addresses; the window only names the page. */
export const openAccountPage = (page: 'credits' | 'settings' | 'photo-links') => invoke<void>('open_account_page', { page });

/** For one chat turn, made as it begins: every step goes with the sign-in there is then, and fails once that is over. */
export const tauriAccountIO = (): AccountIO => {
  // Asked now and not at each step: someone else may be signed in by then, before this window has heard of it.
  const asked = invoke<number>('library_era');
  asked.catch(() => undefined);
  return {
    chat: async (id, model, body) => invoke<AccountAnswer>('account_chat', { id, api: model.api, model: model.id, body, era: await asked }),
    cancel: (id) => void invoke('ai_cancel', { id }),
    wait: (ms, signal) =>
      new Promise((resolve, reject) => {
        const stop = () => {
          clearTimeout(timer);
          reject(signal.reason as Error);
        };
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', stop);
          resolve();
        }, ms);
        if (signal.aborted) return stop();
        signal.addEventListener('abort', stop, { once: true });
      })
  };
};

class Account {
  /** The credits left, as last heard; null before the first word. */
  left = $state<number | null>(null);
  /** What the account shows beside them; null while the service has not said. */
  credits = $state.raw<Credits | null>(null);
  /** Why the credits could not be read, in a sentence. */
  error = $state('');
  loading = $state(false);
  /** Counts sign-ins and sign-outs: an answer that was asked for before one is nobody's. */
  era = $state(0);
  /** The newest read of the credits; an older one that ends later is dropped. */
  private reading = 0;

  /** Reads the credits. Does nothing when nobody is signed in. */
  async refresh(): Promise<void> {
    if (!link.linked) return;
    const reading = ++this.reading;
    this.loading = true;
    try {
      const a = await invoke<AccountAnswer>('account_credits');
      if (reading !== this.reading) return;
      const body = (a.body ?? {}) as { credits_left?: unknown; credits?: unknown };
      if (a.status === 200 && typeof body.credits_left === 'number' && Number.isFinite(body.credits_left)) {
        this.left = body.credits_left;
        this.credits = readCredits(body.credits);
        this.error = '';
      } else {
        this.error = 'Your credits could not be read just now. Try again in a minute.';
      }
    } catch (e) {
      if (reading !== this.reading) return;
      this.error = errorText(e);
      if (errorCode(e) === 'signed_out') await link.refresh();
    } finally {
      if (reading === this.reading) this.loading = false;
    }
  }

  /** Takes the credits left from the answers of one chat turn, for as long as the same person is signed in. */
  listen(): (left: number) => void {
    const era = this.era;
    return (left) => {
      if (era === this.era) this.left = left;
    };
  }

  /** Forgets what was shown: another person may sign in next. */
  clear(): void {
    this.era++;
    this.reading++;
    this.left = null;
    this.credits = null;
    this.error = '';
    this.loading = false;
  }
}

export const account = new Account();

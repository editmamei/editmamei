// The models of Editmamei AI the chat offers a signed-in person. The app asks for them once it knows of the sign-in, when someone signs
// in and when the chat opens, and keeps the last list for when the service can't be reached.
import { invoke } from '@tauri-apps/api/core';
import type { AccountAnswer } from './chat/account-ai';
import { readMenu, type AccountMenu, type AccountModel } from './chat/account-models';
import { connectLinkState as link } from './connect-state.svelte';
import { errorCode } from './errors';

const KEY = 'editmamei.ai.models.v1';
/** A list this fresh is not asked for again. */
const FRESH_MS = 60_000;
/** How soon a list that could not be read is asked for again, while the app has none at all. */
const AGAIN_MS = 30_000;

/** The list as the service gave it last. Read like a new answer, so a damaged one is no list. */
function kept(): AccountMenu | null {
  try {
    return readMenu(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return null;
  }
}

class AccountModels {
  /** The last list; null when this app never had one. */
  menu = $state.raw<AccountMenu | null>(kept());
  /** The last try got no list. */
  failed = $state(false);
  private read = 0;
  private asked: Promise<void> | null = null;
  /** The newest request; the answer of an older one is dropped. */
  private asking = 0;
  /** What waits for a list with a model to start on. */
  private waiting: (() => void) | null = null;
  private again: ReturnType<typeof setTimeout> | undefined;

  get models(): readonly AccountModel[] {
    return this.menu?.models ?? [];
  }

  find(id: string): AccountModel | undefined {
    return this.models.find((m) => m.id === id);
  }

  /** Asks for the list when nobody did in the last minute (`now`: in any case). Without an answer the last one stays. */
  refresh(now = false): Promise<void> {
    if (!link.linked) return Promise.resolve();
    if (this.asked && !now) return this.asked;
    const age = Date.now() - this.read;
    if (!now && this.menu && age >= 0 && age < FRESH_MS) return Promise.resolve();
    const n = ++this.asking;
    return (this.asked = this.ask(n).finally(() => {
      if (n === this.asking) this.asked = null;
    }));
  }

  /** Runs `then` when the first list with a model to start on comes, if the same person is still signed in. */
  whenFirst(then: () => void): void {
    this.waiting = then;
  }

  /** Someone signed in or out: what was asked for before is nobody's. The last list stays. */
  clear(): void {
    this.asking++;
    this.asked = null;
    this.waiting = null;
    this.failed = false;
    this.read = 0;
    clearTimeout(this.again);
  }

  private async ask(n: number): Promise<void> {
    clearTimeout(this.again);
    let got = false;
    try {
      const a = await invoke<AccountAnswer | null>('account_models');
      if (n !== this.asking) return;
      const menu = a?.status === 200 ? readMenu(a.body) : null;
      if (menu) {
        got = true;
        this.menu = menu;
        this.read = Date.now();
        try {
          localStorage.setItem(KEY, JSON.stringify(a!.body));
        } catch {
          // storage is not available; the list lasts until the app closes
        }
      }
    } catch (e) {
      // The last list stays.
      if (n !== this.asking) return;
      if (errorCode(e) === 'signed_out') void link.refresh();
    }
    this.failed = !got;
    if (this.menu?.start) {
      const then = this.waiting;
      this.waiting = null;
      then?.();
    }
    if (!this.menu) this.again = setTimeout(() => void this.refresh(), AGAIN_MS);
  }
}

export const accountModels = new AccountModels();

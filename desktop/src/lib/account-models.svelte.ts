// The models of Editmamei AI the chat offers a signed-in person. The app asks for them when it opens, when someone signs in and when
// the chat opens, and keeps the last list for when the service can't be reached.
import { invoke } from '@tauri-apps/api/core';
import type { AccountAnswer } from './chat/account-ai';
import { readMenu, type AccountMenu, type AccountModel } from './chat/account-models';
import { connectLinkState as link } from './connect-state.svelte';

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
    if (this.asked) return this.asked;
    if (!now && this.menu && Date.now() - this.read < FRESH_MS) return Promise.resolve();
    return (this.asked = this.ask().finally(() => (this.asked = null)));
  }

  private async ask(): Promise<void> {
    clearTimeout(this.again);
    let got = false;
    try {
      const a = await invoke<AccountAnswer | null>('account_models');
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
    } catch {
      // the last list stays
    }
    this.failed = !got;
    if (!this.menu) this.again = setTimeout(() => void this.refresh(), AGAIN_MS);
  }
}

export const accountModels = new AccountModels();

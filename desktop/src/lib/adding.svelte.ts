// Photos on their way from this computer into the account, one at a time.
import { invoke } from '@tauri-apps/api/core';
import { smallPicture } from './chat/attachments';
import { errorText } from './errors';
import { stored } from './stored.svelte';

/** The system's file picker: the paths the person chose. */
export const pickPhotos = () => invoke<string[]>('remote_stored_pick');

const nameOf = (path: string): string => path.split(/[\\/]/).pop() || path;

export class Adding {
  /** The photo that is going now, or ''. */
  name = $state('');
  /** How many there are in this round, and how many of them were dealt with. */
  total = $state(0);
  done = $state(0);
  added = $state(0);
  failed = $state<{ name: string; why: string }[]>([]);
  private waiting: string[] = [];
  /** Counts the rounds that were ended, so that nothing of an earlier account goes on. */
  private round = 0;

  get busy(): boolean {
    return this.name !== '';
  }

  /** Adds these photos, after the ones that are on their way. */
  async add(paths: string[]): Promise<void> {
    if (!paths.length) return;
    this.waiting.push(...paths);
    if (this.busy) {
      this.total += paths.length;
      return;
    }
    this.total = paths.length;
    this.done = 0;
    this.added = 0;
    this.failed = [];
    const round = this.round;
    for (let path = this.waiting.shift(); path !== undefined; path = this.waiting.shift()) {
      this.name = nameOf(path);
      try {
        const id = await invoke<string>('remote_stored_add', { path });
        if (round !== this.round) return;
        this.added++;
        const picture = await smallPicture(path);
        if (round !== this.round) return;
        if (picture) stored.draw(id, picture);
      } catch (e) {
        if (round !== this.round) return;
        this.failed.push({ name: this.name, why: errorText(e) });
      }
      this.done++;
    }
    this.name = '';
    // Also when none was: one may have arrived though its answer did not.
    await stored.load();
  }

  /** The photo that is going still goes; none after it does. */
  stop(): void {
    this.total -= this.waiting.length;
    this.waiting = [];
  }

  /** Forgets all of it: this computer may be in another account next. */
  clear(): void {
    this.round++;
    this.waiting = [];
    this.name = '';
    this.total = this.done = this.added = 0;
    this.failed = [];
  }
}

export const adding = new Adding();

/** Someone signs out or in, or this computer leaves the account: nothing of the account before goes on or stays to be seen. */
export function forgetStored(): void {
  adding.clear();
  stored.clear();
}

/** Whether photos can be dropped on the page: there is storage, and no question or form lies over it. */
export const takesDrops = (): boolean => stored.storage === true && !document.querySelector('dialog[open]');

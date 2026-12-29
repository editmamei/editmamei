import { leaving, nav } from '../nav.svelte';

let waiting = '';

/** Opens the chat with these words in its box. Nothing is sent: the person reads them, changes them and sends them. */
export function askInChat(text: string): void {
  // A page with unsaved work may keep the person there: then nothing waits.
  leaving(() => {
    waiting = text;
    nav.expert = null;
    nav.current = 'chat';
  });
}

/** The words the chat was opened with, once. */
export function takeAsk(): string {
  const text = waiting;
  waiting = '';
  return text;
}

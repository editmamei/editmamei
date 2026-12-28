// Signing in and out from any screen. One sign-in covers the cloud photos, Editmamei AI and the person's Pro plan.
import { account } from './account.svelte';
import { chat } from './chat/chat.svelte';
import { connectLinkState as link } from './connect-state.svelte';
import { pro } from './pro.svelte';
import { remote } from './remote-state.svelte';

/** Opens the sign-in in the browser. After it the chat has a model to use, unless it already had one: that one stays. */
export async function signIn(): Promise<void> {
  if (!(await link.link())) return;
  // It may be another person than before, and a turn still under way was the one before's.
  chat.stopAccountTurn();
  account.clear();
  void account.refresh();
  void pro.ask();
  await chat.chooseIfNone('editmamei:inkling');
}

/**
 * `warned`: the person agreed that the engine restarts, which closes photos that are open in it. `computerToo`: this computer
 * leaves the account first, which turns off remote control and the photo folder. When that does not work, nobody is signed out.
 */
export async function signOut(warned = false, computerToo = false): Promise<void> {
  // Before the sign-in goes: the turn's next step would be asked for as whoever signs in next.
  chat.stopAccountTurn();
  let note = '';
  if (computerToo) {
    link.error = '';
    link.unlinking = true;
    if (!(await remote.leave())) {
      link.unlinking = false;
      link.error = `You are still signed in, because this computer could not be taken out of your account. ${remote.error || 'Try again in a moment.'}`;
      return pro.stayed();
    }
    note = remote.status?.message ?? '';
  }
  await link.unlink();
  if (link.linked) return pro.stayed();
  account.clear();
  const left = pro.signedOut(link.status?.pro, warned);
  // The page that would say it is a preview now.
  if (note) pro.notice = [pro.notice, note].filter(Boolean).join(' ');
  await left;
}

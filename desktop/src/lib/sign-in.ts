// Signing in and out from any screen. One sign-in covers the cloud photos, Editmamei AI and the person's Pro plan.
import { account } from './account.svelte';
import { accountModels } from './account-models.svelte';
import { forgetStored } from './adding.svelte';
import { chat } from './chat/chat.svelte';
import { connectLinkState as link } from './connect-state.svelte';
import { pro } from './pro.svelte';
import { remote } from './remote-state.svelte';

/** Opens the sign-in in the browser. After it the chat has a model to use, unless it already had one: that one stays. */
export async function signIn(): Promise<void> {
  if (!(await link.link())) return;
  // It may be another person than before, and a question or a turn still under way was the one before's.
  void remote.takeOver(false);
  chat.stopAccountTurn();
  forgetStored();
  account.clear();
  void account.refresh();
  void pro.ask();
  await accountModels.refresh(true);
  // Without the list the person picks once it is there.
  if (accountModels.menu?.start) await chat.chooseIfNone(`editmamei:${accountModels.menu.start}`);
}

/**
 * Signs out, and says why when that did not work, or ''. `warned`: the person agreed that the engine restarts, which closes
 * photos that are open in it. `computerToo`: this computer leaves the account first, which turns off remote control and the
 * photo folder. When that does not work, the sign-in stays.
 */
export async function signOut(warned = false, computerToo = false): Promise<string> {
  // Before the sign-in goes: the turn's next step would be asked for as whoever signs in next.
  chat.stopAccountTurn();
  forgetStored();
  let note = '';
  if (computerToo) {
    const wasOn = remote.status?.phase !== 'off';
    link.error = '';
    link.unlinking = true;
    const why = await remote.leave();
    if (why) {
      link.unlinking = false;
      await pro.stayed();
      return `This computer could not be taken out of the account, so you were not signed out. Remote control and the photo folder may be off already. ${why}`;
    }
    // The page that says these is a preview after this.
    note = [wasOn && remote.status?.kept, remote.status?.message].filter(Boolean).join(' ');
    // Leaving can take a while, and the chat went on meanwhile.
    chat.stopAccountTurn();
  }
  const before = link.linked;
  await link.unlink();
  const why = link.error;
  if (link.linked || (why && !before)) {
    await pro.stayed();
    if (!computerToo) return '';
    link.error = '';
    return ['This computer is out of the account, but signing out did not work.', why, note].filter(Boolean).join(' ');
  }
  account.clear();
  const left = pro.signedOut(link.status?.pro, warned);
  if (note) pro.notice = [note, pro.notice].filter(Boolean).join(' ');
  await left;
  return '';
}

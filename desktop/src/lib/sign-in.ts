// Signing in and out from any screen. One sign-in covers the cloud photos and Editmamei AI.
import { account } from './account.svelte';
import { chat } from './chat/chat.svelte';
import { connectLinkState as link } from './connect-state.svelte';

/** Opens the sign-in in the browser. After it the chat has a model to use, unless it already had one: that one stays. */
export async function signIn(): Promise<void> {
  if (!(await link.link())) return;
  // It may be another person than before.
  account.clear();
  void account.refresh();
  await chat.chooseIfNone('editmamei:inkling');
}

export async function signOut(): Promise<void> {
  await link.unlink();
  if (!link.linked) account.clear();
}

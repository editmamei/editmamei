<script lang="ts">
  // The install button, shared by the banner and Settings. It waits for a chat reply to finish, and asks first when a
  // chat would be closed or an AI app is at work here.
  import { chat } from './chat/chat.svelte';
  import { historyPrefs } from './chat/history.svelte';
  import { remote } from './remote-state.svelte';
  import { needsConfirm, restartWarning, updates, workingHere } from './updates.svelte';

  let { onlater }: { onlater?: () => void } = $props();
  let confirming = $state(false);
  /** When the question was asked: whoever worked here a moment before is named until it is answered. */
  let asked = $state(Date.now());
  const warning = $derived(
    restartWarning(
      chat.messages.length ? { keep: historyPrefs.keep, savedId: chat.historyError ? null : chat.savedId } : null,
      workingHere(remote.status, asked),
      remote.status
    )
  );

  function ask() {
    asked = Date.now();
    // The warning says whether the chat is saved, and changes when this save is done.
    void chat.saveNow();
    if (needsConfirm(chat.messages, workingHere(remote.status, asked))) confirming = true;
    else install();
  }

  function confirm() {
    confirming = false;
    if (!chat.busy) install();
  }

  const install = () => void updates.install(() => chat.saveNow());

  const button = 'rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50';
</script>

{#if confirming && !updates.installing}
  <div class="w-full rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="update-confirm">
    <p>{warning}</p>
    <div class="mt-2 flex gap-2">
      <button
        type="button"
        data-testid="update-confirm-yes"
        disabled={chat.busy || updates.checking}
        onclick={confirm}
        class="{button} bg-terracotta-ink text-white">{chat.busy ? 'Waiting for the reply' : 'Install and restart'}</button
      >
      <button
        type="button"
        onclick={() => (confirming = false)}
        class="{button} border border-prompt-border bg-white">Not now</button
      >
    </div>
  </div>
{:else if updates.update}
  <div class="flex shrink-0 gap-2">
    <button
      type="button"
      data-testid="update-install"
      disabled={updates.installing || updates.checking || chat.busy}
      onclick={ask}
      class="{button} bg-brand text-accent hover:bg-brand-light"
    >
      {updates.installing ? 'Installing...' : chat.busy ? 'Waiting for the reply' : 'Install and restart'}
    </button>
    {#if onlater && !updates.installing}
      <button
        type="button"
        data-testid="update-later"
        onclick={onlater}
        class="{button} border border-prompt-border bg-paper hover:bg-sage">Later</button
      >
    {/if}
  </div>
{/if}

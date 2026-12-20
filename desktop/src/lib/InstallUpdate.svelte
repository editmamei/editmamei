<script lang="ts">
  // The install button, shared by the banner and Settings. It waits for a chat reply to finish, and asks first when a
  // chat would be closed.
  import { chat } from './chat/chat.svelte';
  import { historyPrefs } from './chat/history.svelte';
  import { needsConfirm, restartWarning, updates } from './updates.svelte';

  let { onlater }: { onlater?: () => void } = $props();
  let confirming = $state(false);

  function ask() {
    if (needsConfirm(chat.messages)) confirming = true;
    else void updates.install();
  }

  function confirm() {
    confirming = false;
    if (!chat.busy) void updates.install();
  }

  const button = 'rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50';
</script>

{#if confirming && !updates.installing}
  <div class="w-full rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="update-confirm">
    <p>{restartWarning({ keep: historyPrefs.keep, savedId: chat.historyError ? null : chat.savedId })}</p>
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

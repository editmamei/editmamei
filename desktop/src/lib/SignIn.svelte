<script lang="ts">
  // Signing in to the Editmamei account: the button, what to do while the browser has it, and what went wrong. Every screen
  // that needs the sign-in shows this under its own words.
  import { onMount } from 'svelte';
  import { connectLinkState as link } from './connect-state.svelte';
  import { keychainName } from './guidance';
  import { signIn } from './sign-in';

  onMount(() => void link.refresh());
</script>

<div data-testid="sign-in">
  {#if link.status === null}
    {#if link.error}
      <p class="text-sm text-terracotta-ink" data-testid="account-error">Your sign-in could not be checked: {link.error}</p>
      <button
        type="button"
        data-testid="account-retry"
        onclick={() => void link.refresh()}
        class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light"
      >
        Try again
      </button>
    {:else}
      <p class="text-sm text-brand-light">Checking...</p>
    {/if}
  {:else if !link.linked}
    {#if link.status.message}
      <p class="mb-3 text-sm text-terracotta-ink" data-testid="account-message">{link.status.message}</p>
    {/if}
    <div class="flex flex-wrap items-center gap-2">
      <button
        type="button"
        data-testid="account-link"
        disabled={link.linking || link.unlinking}
        onclick={() => void signIn()}
        class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
      >
        {link.linking ? 'Waiting for your browser...' : 'Sign in'}
      </button>
      {#if link.linking}
        <button
          type="button"
          data-testid="account-cancel"
          onclick={() => void link.cancel()}
          class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
        >
          Cancel
        </button>
      {/if}
    </div>
    <p class="mt-2 text-xs text-brand-light">
      {link.linking
        ? 'Finish the sign-in in your browser. This waits up to 5 minutes.'
        : `Opens your browser. New here? You can make an account there. The sign-in is kept in ${keychainName()}.`}
    </p>
    {#if link.error}
      <p class="mt-3 text-sm text-terracotta-ink" data-testid="account-error">{link.error}</p>
    {/if}
  {/if}
</div>

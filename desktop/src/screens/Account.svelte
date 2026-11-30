<script lang="ts">
  import { onMount } from 'svelte';
  import { connectLinkState as link } from '../lib/connect-state.svelte';

  onMount(() => void link.refresh());
</script>

<h1 class="text-3xl font-bold tracking-tight">Account</h1>
<p class="mt-1 text-sm text-brand-light">
  Link Editmamei Desktop to your Editmamei Connect account to see the photos you have there.
</p>

<section class="mt-6 max-w-xl rounded-xl border border-prompt-border bg-prompt p-5" data-testid="account-connect">
  <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Editmamei Connect</div>
  {#if link.status === null}
    <p class="mt-2 text-sm text-brand-light">Checking...</p>
  {:else if link.status.linked}
    <p class="mt-2 text-sm font-medium" data-testid="account-linked">Linked.</p>
    <p class="mt-1 text-sm text-brand-light">
      This app can list your photos on Editmamei Connect and open the edited ones in Photoshop. It does not edit or
      export anything there, so it uses none of your credits.
    </p>
    <button
      type="button"
      data-testid="account-unlink"
      onclick={() => link.unlink()}
      class="mt-4 rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
    >
      Unlink
    </button>
  {:else}
    <p class="mt-2 text-sm" data-testid="account-unlinked">Not linked.</p>
    {#if link.status.message}
      <p class="mt-1 text-sm text-terracotta-ink" data-testid="account-message">{link.status.message}</p>
    {/if}
    <p class="mt-1 text-sm text-brand-light">
      Signing in opens your browser. The sign-in is kept in Windows Credential Manager, never in the app window or in
      a file.
    </p>
    <button
      type="button"
      data-testid="account-link"
      disabled={link.linking}
      onclick={() => link.link()}
      class="mt-4 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
    >
      {link.linking ? 'Waiting for your browser...' : 'Link Editmamei Connect'}
    </button>
    {#if link.linking}
      <button
        type="button"
        data-testid="account-cancel"
        onclick={() => link.cancel()}
        class="mt-2 rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage"
      >
        Cancel
      </button>
      <p class="mt-2 text-xs text-brand-light">Finish signing in in the browser. This waits up to 5 minutes.</p>
    {/if}
  {/if}
  {#if link.error}
    <p class="mt-3 text-sm text-terracotta-ink" data-testid="account-error">{link.error}</p>
  {/if}
</section>

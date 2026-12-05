<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { connectLinkState as link } from './connect-state.svelte';
  import { engine } from './engine.svelte';
  import { keychainName } from './guidance';

  onMount(() => void link.refresh());
  let confirmingUnlink = $state(false);
  let unlinkButton = $state<HTMLButtonElement>();
  let keepButton = $state<HTMLButtonElement>();

  /** The question opens on its safe answer; closing it puts the keyboard back on Unlink. */
  async function ask(on: boolean) {
    confirmingUnlink = on;
    await tick();
    (on ? keepButton : unlinkButton)?.focus();
  }

  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented || !confirmingUnlink || link.unlinking) return;
    e.preventDefault();
    void ask(false);
  }
</script>

<svelte:window onkeydown={onKey} />

<section class="max-w-xl rounded-xl border border-prompt-border bg-prompt p-5" data-testid="account-connect">
  <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Editmamei Connect</div>
  {#if link.status === null}
    {#if link.error}
      <p class="mt-2 text-sm text-terracotta-ink" data-testid="account-error">
        Could not check your Editmamei Connect link: {link.error}
      </p>
      <button
        type="button"
        data-testid="account-retry"
        onclick={() => void link.refresh()}
        class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light"
      >
        Try again
      </button>
    {:else}
      <p class="mt-2 text-sm text-brand-light">Checking...</p>
    {/if}
  {:else if link.status.linked}
    <p class="mt-2 text-sm font-medium" data-testid="account-linked">Linked to your Editmamei Connect account.</p>
    <p class="mt-1 text-sm text-brand-light">
      This app can list your photos on Editmamei Connect and open the edited ones in {engine.editor}. It does not edit or
      export anything there, so it uses none of your credits.
    </p>
    {#if confirmingUnlink}
      <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="account-unlink-confirm">
        <p>Unlink Editmamei Connect? You can link it again any time.</p>
        <div class="mt-2 flex gap-2">
          <button
            type="button"
            data-testid="account-unlink-yes"
            disabled={link.unlinking}
            onclick={async () => {
              await link.unlink();
              confirmingUnlink = false;
            }}
            class="rounded-lg bg-terracotta-ink px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            {link.unlinking ? 'Unlinking...' : 'Unlink'}
          </button>
          <button
            type="button"
            bind:this={keepButton}
            data-testid="account-unlink-keep"
            disabled={link.unlinking}
            onclick={() => void ask(false)}
            class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold disabled:opacity-50">Keep it linked</button
          >
        </div>
      </div>
    {:else}
      <button
        type="button"
        bind:this={unlinkButton}
        data-testid="account-unlink"
        onclick={() => void ask(true)}
        class="mt-4 rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
      >
        Unlink
      </button>
    {/if}
  {:else}
    <p class="mt-2 text-sm" data-testid="account-unlinked">Not linked.</p>
    {#if link.status.message}
      <p class="mt-1 text-sm text-terracotta-ink" data-testid="account-message">{link.status.message}</p>
    {/if}
    <p class="mt-1 text-sm text-brand-light">
      Signing in opens your browser. The sign-in is kept in {keychainName()}, never in the app window or in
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
  {#if link.error && link.status !== null}
    <p class="mt-3 text-sm text-terracotta-ink" data-testid="account-error">{link.error}</p>
  {/if}
</section>

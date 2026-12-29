<script lang="ts">
  // The person's Editmamei account: their credits, what the month took, and what this app keeps. What belongs to the whole
  // account (the sign-in, purchases, a copy of the data, deleting it) is on the web, one button away.
  import { onMount, tick } from 'svelte';
  import { account, openAccountPage } from '../lib/account.svelte';
  import { creditsBar, dayText, LOW_CREDITS, shownCredits } from '../lib/chat/credits';
  import { historyPrefs, setKeepHistory } from '../lib/chat/history.svelte';
  import { connectLinkState as link } from '../lib/connect-state.svelte';
  import { errorText } from '../lib/errors';
  import { nav, openSettings } from '../lib/nav.svelte';
  import { edition } from '../lib/edition.svelte';
  import { pro } from '../lib/pro.svelte';
  import { remote } from '../lib/remote-state.svelte';
  import ProAccount from '../lib/ProAccount.svelte';
  import SignIn from '../lib/SignIn.svelte';
  import { KEY_LEFT } from '../lib/remote';
  import { signingOut } from '../lib/sign-out.svelte';

  onMount(() => {
    void link.refresh().then(() => account.refresh());
    // Someone back from buying credits or a plan in the browser sees them here.
    const back = () => {
      void account.refresh();
      void remote.ask();
    };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  });

  let openError = $state('');
  function open(page: 'credits' | 'settings') {
    openError = '';
    openAccountPage(page).catch((e) => (openError = errorText(e)));
  }

  /** The license that came with the sign-in has run out: signing out takes it away, and there is no Pro to turn off. */
  const ended = $derived(edition.license?.entitled === false);
  let cancelButton = $state<HTMLButtonElement>();
  async function leave() {
    await signingOut.start();
    await tick();
    cancelButton?.focus();
  }

  /** Whole credits, rounded up. The total is the sum of its parts as shown, so the figures always add up. */
  const edits = $derived(Math.ceil(account.credits?.used.edits ?? 0));
  const ai = $derived(Math.ceil(account.credits?.used.ai ?? 0));
  const whole = (n: number) => n.toLocaleString('en-US');

  const card = 'mt-3 max-w-xl rounded-xl border border-prompt-border bg-prompt p-5';
  const heading = 'mt-8 text-xs font-semibold tracking-wide text-brand/70 uppercase';
  const button = 'rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-50';
</script>

{#snippet question()}
  <div class="mt-3 text-sm" role="group" aria-label="Before you sign out" data-testid="account-unlink-confirm">
    {#if pro.fromAccount}
      <p>
        {ended
          ? 'This also removes the Pro license that has ended from this computer.'
          : 'This turns off Pro on this computer and frees its place for another one. Signing in again turns it back on.'}
        {#if signingOut.restarts}
          The engine restarts, so save first: photos open in GIMP, or in PhotoCraft without its window, close, and a chat reply
          that is running stops.
        {/if}
      </p>
    {/if}
    {#if remote.toForget}
      <label class="flex items-start gap-3" class:mt-3={pro.fromAccount}>
        <input type="checkbox" class="mt-1" bind:checked={signingOut.computerToo} data-testid="account-computer-too" />
        <span
          >{remote.inAccount ? 'Also take this computer out of the account' : "Also delete this computer's key"}<span class="block text-xs text-brand-light"
            >{!remote.inAccount
              ? KEY_LEFT
              : remote.status?.photo_folder
              ? 'Remote control and the photo folder turn off. Photos already downloaded stay on this computer. Without this, AI apps signed in to the account can still edit here while Remote control is on, and a photo folder that is on stays the same as the account.'
              : 'Remote control turns off. Without this, AI apps signed in to the account can still edit here while Remote control is on.'}</span
          ></span
        >
      </label>
    {:else if !remote.status}
      <p class:mt-3={pro.fromAccount}>The app could not read whether this computer is in your account. If Remote control is on, it goes on after you sign out.</p>
    {:else if !pro.fromAccount}
      <p>Sign out of Editmamei here?</p>
    {/if}
  </div>
  <div class="mt-3 flex gap-2">
    <button type="button" bind:this={cancelButton} onclick={() => signingOut.cancel()} class={button}>Cancel</button>
    <button
      type="button"
      disabled={signingOut.busy}
      onclick={() => void signingOut.confirm()}
      data-testid="account-unlink-yes"
      class="rounded-lg bg-terracotta-ink px-4 py-2 text-sm font-semibold text-white hover:brightness-110 disabled:opacity-50">Yes, sign out</button
    >
  </div>
{/snippet}

{#snippet problem()}
  {#if signingOut.problem}<p class="mt-3 text-sm text-terracotta-ink" role="alert" data-testid="account-unlink-problem">{signingOut.problem}</p>{/if}
{/snippet}

<h1 class="text-3xl font-bold tracking-tight">Account</h1>

{#if !link.linked}
  <p class="mt-1 text-sm text-brand-light">One Editmamei account for this app, the web chat and your cloud photos.</p>
  <section class={card} data-testid="account-signed-out">
    <h2 class="text-lg font-bold tracking-tight">Sign in to Editmamei</h2>
    <ul class="mt-2 mb-4 list-disc space-y-1 pl-5 text-sm text-brand-light">
      <li>Editmamei AI in the chat, with no key to paste. New accounts come with free credits.</li>
      <li>The photos you edited in the cloud, ready to open here.</li>
      <li>Editmamei Pro on this computer, if you have it. No license key to paste.</li>
    </ul>
    <SignIn />
    {#if link.status?.old && signingOut.asking}
      {@render question()}
    {:else if link.status?.old}
      <button type="button" onclick={() => void leave()} disabled={signingOut.busy} data-testid="account-remove-old" class="mt-3 {button}"
        >{link.unlinking ? 'Removing...' : 'Remove the old sign-in'}</button
      >
    {/if}
    {@render problem()}
  </section>
  <p class="mt-3 max-w-xl text-xs text-brand-light">
    You don't need an account to edit on this computer, or to use the chat with your own key or Ollama.
  </p>
{:else}
  <h2 class={heading}>Plan</h2>
  <section class={card} data-testid="account-plan"><ProAccount /></section>

  <h2 class={heading}>Credits</h2>
  <section class={card} data-testid="account-credits">
    {#if account.left === null}
      <p class="text-sm text-brand-light">{account.error || 'Your credits show up here in a moment.'}</p>
      {#if account.error}
        <button type="button" onclick={() => void account.refresh()} disabled={account.loading} data-testid="credits-retry" class="mt-3 {button}">Try again</button>
      {/if}
    {:else}
      <div class="flex flex-wrap items-center justify-between gap-3">
        <p class="text-sm">
          <span class="text-2xl font-bold" data-testid="credits-left">{shownCredits(account.left)}</span>
          {shownCredits(account.left) === '1' ? 'credit' : 'credits'} left
        </p>
        <button
          type="button"
          onclick={() => open('credits')}
          data-testid="credits-buy"
          class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light">Buy credits</button
        >
      </div>
      {#if account.credits}
        {#if account.credits.of > 0}
          <!-- The words above and below say it already. -->
          <div class="mt-3 h-2 overflow-hidden rounded-full bg-prompt-border" aria-hidden="true">
            <div
              class="h-full rounded-full {account.left < LOW_CREDITS ? 'bg-terracotta-ink' : 'bg-celadon'}"
              style:width={`${creditsBar(account.left, account.credits.of)}%`}
            ></div>
          </div>
          <p class="mt-2 text-xs text-brand-light">
            Of the {shownCredits(account.credits.of)} you had when credits were last added.
          </p>
        {/if}
        <dl class="mt-4 space-y-1 text-sm" data-testid="credits-used">
          <div class="flex justify-between font-medium">
            <dt>Used since {dayText(account.credits.used.since)}</dt>
            <dd>{whole(edits + ai)}</dd>
          </div>
          <div class="flex justify-between pl-4 text-brand-light">
            <dt>Editing in the cloud</dt>
            <dd>{whole(edits)}</dd>
          </div>
          <div class="flex justify-between pl-4 text-brand-light">
            <dt>AI</dt>
            <dd>{whole(ai)}</dd>
          </div>
        </dl>
        {#if account.credits.topUp}
          <p class="mt-3 text-xs text-brand-light">
            You get up to {account.credits.topUp.to} free credits each month. Next on {dayText(account.credits.topUp.at)}.
          </p>
        {/if}
      {/if}
      {#if account.error}<p class="mt-3 text-xs text-terracotta-ink">{account.error}</p>{/if}
    {/if}
    <p class="mt-4 border-t border-prompt-border pt-3 text-xs text-brand-light" data-testid="account-free-note">
      Editing on this computer is free. In this app, only Editmamei AI uses credits.
      <button type="button" onclick={() => (nav.current = 'chat')} data-testid="account-open-chat" class="font-semibold text-brand underline">Open the chat</button>
    </p>
  </section>

  <h2 class={heading}>Chats</h2>
  <section class={card}>
    <label class="flex items-center gap-2 text-sm font-semibold">
      <input
        type="checkbox"
        checked={historyPrefs.keep}
        onchange={(e) => setKeepHistory(e.currentTarget.checked)}
        data-testid="account-keep-chats"
      />
      Save my chats
    </label>
    <p class="mt-1 text-xs text-brand-light">Kept on this computer only. Signing out leaves them here.</p>
    <button type="button" onclick={() => openSettings('general')} class="mt-3 text-xs font-semibold text-brand underline">Manage saved chats</button>
  </section>

  <h2 class={heading}>Sign-in and data</h2>
  <section class={card} data-testid="account-linked">
    <p class="text-sm text-brand-light">
      Your sign-in, your purchases, a copy of your data and deleting your account are on the web.
    </p>
    <div class="mt-3 flex flex-wrap gap-2">
      <button type="button" onclick={() => open('settings')} data-testid="account-manage" class={button}>Manage account</button>
      {#if !signingOut.asking}
        <button type="button" onclick={() => void leave()} disabled={signingOut.busy} data-testid="account-unlink" class={button}>
          {link.unlinking ? 'Signing out...' : pro.fromAccount && !ended ? 'Sign out and turn off Pro' : 'Sign out'}
        </button>
      {/if}
    </div>
    {#if signingOut.asking}{@render question()}{/if}
    {@render problem()}
    {#if link.error}<p class="mt-3 text-sm text-terracotta-ink" data-testid="account-error">{link.error}</p>{/if}
  </section>
  {#if openError}<p class="mt-3 text-sm text-terracotta-ink" role="status">{openError}</p>{/if}
{/if}

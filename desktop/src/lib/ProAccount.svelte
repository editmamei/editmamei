<script lang="ts">
  // The plan of a signed-in person, and the button that turns on the Pro they have.
  import { chat } from './chat/chat.svelte';
  import { edition } from './edition.svelte';
  import { engine } from './engine.svelte';
  import { pro } from './pro.svelte';
  import { foundSentence } from './pro-words';
  import { remote } from './remote-state.svelte';

  const said = $derived(foundSentence(pro.found));
</script>

<div data-testid="pro-account">
  {#if edition.checking}
    <p class="text-sm text-brand-light">Checking your plan...</p>
  {:else if edition.isPro}
    <p class="text-sm font-medium">You are on Editmamei {remote.plan ?? 'Pro'}.</p>
    {#if pro.fromAccount}
      <p class="mt-1 text-xs text-brand-light">It came with a sign-in, so signing out turns it off on this computer.</p>
    {:else if edition.license?.activated}
      <p class="mt-1 text-xs text-brand-light">A license key turned it on, so signing out leaves it on.</p>
    {/if}
  {:else if pro.waiting}
    <p class="text-sm font-medium">Editmamei Pro is on. The engine loads its tools when it restarts.</p>
    {#if engine.used}
      <p class="mt-1 text-xs text-brand-light">Save first: photos open in GIMP, or in PhotoCraft without its window, close.</p>
    {/if}
    <button
      type="button"
      data-testid="pro-waiting-restart"
      disabled={chat.busy || pro.restarting}
      onclick={() => void pro.restart()}
      class="mt-3 rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-50"
    >
      {pro.restarting ? 'Restarting...' : chat.busy ? 'Waiting for the reply' : 'Restart engine'}
    </button>
  {:else}
    <p class="text-sm font-medium">You are on the Free plan.</p>
    {#if said && !pro.asking}<p class="mt-2 text-sm text-brand-light" role="status" data-testid="pro-found">{said}</p>{/if}
    <button
      type="button"
      data-testid="pro-ask"
      disabled={pro.asking || pro.restarting}
      onclick={() => void pro.ask()}
      class="mt-3 rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-50"
    >
      {pro.asking ? 'Looking for your Pro plan...' : said && pro.found !== 'waits' ? 'Check again' : 'Turn on the Pro I have'}
    </button>
    <p class="mt-2 text-xs text-brand-light">
      This asks Polar, which handles our payments, about the email of your account. No license key to paste.
    </p>
  {/if}
</div>

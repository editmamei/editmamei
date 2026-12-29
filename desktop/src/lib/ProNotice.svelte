<script lang="ts">
  // Above every screen: Pro came on or went off with the sign-in, or needs something from the person.
  import { chat } from './chat/chat.svelte';
  import { nav } from './nav.svelte';
  import { pro } from './pro.svelte';
  import { foundSentence } from './pro-words';

  /** The two pages that say it themselves. */
  const saidThere = $derived(nav.current === 'account' || (nav.current === 'settings' && nav.section === 'plan'));
  const full = $derived(pro.found === 'full' && !pro.quiet && !saidThere && !pro.asking);

  const box = 'mx-auto mb-6 flex w-full max-w-5xl items-center justify-between gap-4 rounded-xl border border-ochre bg-cream p-3 text-sm';
  const quiet = 'rounded-lg border border-prompt-border bg-paper px-3 py-1.5 text-xs font-semibold hover:bg-sage';
</script>

{#if pro.restartDue}
  <div class={box} role="status" data-testid="pro-restart">
    <span>
      {pro.restartDue === 'on'
        ? 'Editmamei Pro is on. Restart the engine to load its tools.'
        : `${pro.notice} Restart the engine to finish.`}
      Save first: photos open in GIMP, or in PhotoCraft without its window, close.
    </span>
    <div class="flex shrink-0 gap-2">
      <button
        type="button"
        data-testid="pro-restart-now"
        disabled={chat.busy || pro.restarting}
        onclick={() => void pro.restart()}
        class="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
      >
        {pro.restarting ? 'Restarting...' : chat.busy ? 'Waiting for the reply' : 'Restart engine'}
      </button>
      <button type="button" data-testid="pro-restart-later" onclick={() => pro.later()} class={quiet}>Later</button>
    </div>
  </div>
{:else if pro.notice || full}
  <div class={box} role="status" data-testid="pro-notice">
    <span>{pro.notice || foundSentence(pro.found)}</span>
    <button
      type="button"
      data-testid="pro-notice-close"
      onclick={() => {
        if (pro.notice) pro.notice = '';
        else pro.found = null;
      }}
      class="shrink-0 {quiet}">Close</button
    >
  </div>
{/if}

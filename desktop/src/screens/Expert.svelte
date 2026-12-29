<script lang="ts">
  import { onMount } from 'svelte';
  import { closeExpert, nav, openSettings } from '../lib/nav.svelte';
  import { teamContext } from '../lib/team/context.svelte';
  import ExpertIcon from '../lib/team/ExpertIcon.svelte';
  import { doesNow, expertOf, type ExpertId } from '../lib/team/team';
  import UpgradeCard from '../lib/UpgradeCard.svelte';

  let { id }: { id: ExpertId } = $props();

  const expert = $derived(expertOf(id));
  const context = $derived(teamContext());
  const now = $derived(doesNow(id, context));

  let heading: HTMLElement | undefined = $state();
  // The card that opened this page is gone: a screen reader and the keyboard go on from here.
  onMount(() => heading?.focus());
</script>

<button type="button" data-testid="expert-back" onclick={closeExpert} class="rounded-lg text-sm font-semibold text-brand-light hover:text-brand">
  <span aria-hidden="true">&larr;</span> Your team
</button>

<div class="mt-4 flex items-center gap-4">
  <ExpertIcon expert={id} class="size-20" />
  <div class="min-w-0">
    <h1 bind:this={heading} tabindex="-1" class="text-3xl shadow-none outline-none font-bold tracking-tight">{expert.name}</h1>
    <p class="mt-1 text-sm text-brand-light">{expert.job}</p>
  </div>
</div>

<div class="mt-6 max-w-3xl space-y-4">
  <section class="rounded-xl border border-prompt-border bg-prompt p-5" data-testid="expert-now">
    <h2 class="text-base font-bold tracking-tight">What it does for you now</h2>
    <p class="mt-2 text-sm font-medium">{now.line}</p>
    {#if now.more.length}
      <ul class="mt-2 list-disc space-y-1 pl-5 text-sm text-brand-light">
        {#each now.more as m (m)}<li>{m}</li>{/each}
      </ul>
    {/if}
    {#if expert.usesEditor || id === 'director'}
      <div class="mt-4 flex flex-wrap gap-3">
        {#if expert.usesEditor}
          <button
            type="button"
            data-testid="expert-editor"
            onclick={() => openSettings('general')}
            class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage">Change the default editor</button
          >
        {:else}
          <button
            type="button"
            data-testid="expert-mindsets"
            onclick={() => (nav.current = 'mindsets')}
            class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage">See the mindsets</button
          >
        {/if}
      </div>
    {/if}
  </section>

  {#if context.plan === 'free'}
    <UpgradeCard title="What Pro adds" text={expert.adds} />
  {/if}
</div>

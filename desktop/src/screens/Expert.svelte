<script lang="ts">
  import { onMount } from 'svelte';
  import { closeExpert } from '../lib/nav.svelte';
  import { teamContext } from '../lib/team/context.svelte';
  import ExpertIcon from '../lib/team/ExpertIcon.svelte';
  import { doesNow, expertOf, type ExpertId } from '../lib/team/team';
  import TeamSettings from '../lib/team/TeamSettings.svelte';
  import UpgradeCard from '../lib/UpgradeCard.svelte';
  import Mindsets from './Mindsets.svelte';

  let { id }: { id: ExpertId } = $props();

  const expert = $derived(expertOf(id));
  const context = $derived(teamContext());
  const now = $derived(doesNow(id, context));

  let mindsets = $state.raw<{ id: string; name: string; isDefault?: boolean }[]>([]);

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
  </section>

  <TeamSettings {id} {mindsets} />

  {#if context.plan === 'free'}
    <UpgradeCard title="What Pro adds" text={expert.adds} />
  {/if}
</div>

{#if id === 'director'}
  <div class="mt-10" data-testid="expert-mindsets">
    <Mindsets onlist={(m) => (mindsets = m)} />
  </div>
{/if}

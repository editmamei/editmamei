<script lang="ts">
  import { onMount } from 'svelte';
  import MindsetImages from './MindsetImages.svelte';
  import UnlockBar from './UnlockBar.svelte';
  import UpgradeCard from './UpgradeCard.svelte';
  import { loadTeasers, shortLine, EMPTY_CATALOG, type TeaserCatalog } from './teasers';

  let catalog = $state<TeaserCatalog>(EMPTY_CATALOG);
  let loading = $state(true);

  /** The builder's first question, opened from "Build from scratch" or "Tune it". */
  let builder = $state<{ from: string | null; name: string; eye: string } | null>(null);
  let saveTried = $state(false);

  onMount(() => {
    void loadTeasers().then((c) => {
      catalog = c;
      loading = false;
    });
  });

  function open(from: string | null) {
    saveTried = false;
    builder = { from, name: '', eye: from ?? '' };
  }

  const fromName = $derived(catalog.mindsets.find((m) => m.id === builder?.from)?.name ?? '');
</script>

{#if loading}
  <p class="mt-6 text-sm text-brand-light" data-testid="preview-loading">Loading...</p>
{:else if builder}
  <section class="mt-6 max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5" data-testid="preview-builder">
    <h2 class="text-lg font-bold">{builder.from ? 'Tune ' + fromName : 'Build your own'}</h2>
    <p class="mt-1 text-xs text-brand-light">This is how the builder starts. Saving a mindset needs Editmamei Pro.</p>

    <label class="mt-4 block text-sm font-medium" for="preview-name">Name</label>
    <input
      id="preview-name"
      data-testid="preview-name"
      bind:value={builder.name}
      placeholder="street-light"
      maxlength="40"
      class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm"
    />

    <div class="mt-5 text-sm font-medium" data-testid="preview-question">{catalog.eyeQuestion.ask || 'What do you look at first in a photo?'}</div>
    <div class="mt-2 flex flex-wrap gap-2">
      {#each catalog.eyeQuestion.options as o (o.value)}
        <button
          type="button"
          title={o.note}
          data-testid="preview-opt-{o.value}"
          aria-pressed={builder.eye === o.value}
          onclick={() => builder && (builder.eye = o.value)}
          class="rounded-lg border px-3 py-1.5 text-left text-sm transition-colors {builder.eye === o.value
            ? 'border-brand bg-brand text-accent'
            : 'border-prompt-border bg-cream hover:bg-sage'}">{o.name}</button
        >
      {/each}
    </div>
    {#if builder.eye}
      <p class="mt-2 text-xs text-brand-light">{catalog.eyeQuestion.options.find((o) => o.value === builder!.eye)?.note ?? ''}</p>
    {/if}

    <div class="mt-5 space-y-2 opacity-40 blur-[1.5px]" aria-hidden="true" data-testid="preview-faded">
      {#each [0, 1, 2] as i (i)}
        <div class="h-8 rounded-lg bg-prompt-border"></div>
      {/each}
    </div>
    <p class="mt-2 text-xs text-brand-light">More questions follow: the frame, the light, the finish and how strong a hand it has.</p>

    <div class="mt-5 flex gap-3">
      <button
        type="button"
        data-testid="preview-save"
        onclick={() => (saveTried = true)}
        class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light">Save</button
      >
      <button
        type="button"
        data-testid="preview-cancel"
        onclick={() => (builder = null)}
        class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage">Cancel</button
      >
    </div>
    {#if saveTried}
      <div class="mt-4">
        <UpgradeCard title="Saving your own mindset is part of Editmamei Pro" text="Pro lets you build, tune and keep mindsets, and plan edits with them. What you entered here is not saved." />
      </div>
    {/if}
  </section>
{:else}
  <div class="mt-4 flex gap-2">
    <button
      type="button"
      data-testid="preview-scratch"
      onclick={() => open(null)}
      class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light">Build from scratch</button
    >
  </div>

  {#if catalog.mindsets.length === 0}
    <div class="mt-6 max-w-xl" data-testid="preview-empty">
      <UpgradeCard
        title="Mindsets are part of Editmamei Pro"
        text="Each mindset is a way of editing a photo, from the Family Photographer to the Hyperrealist. The previews are not part of this build, but Pro has them all."
      />
    </div>
  {:else}
    <ul class="mt-6 grid gap-5 sm:grid-cols-2 xl:grid-cols-3" data-testid="preview-gallery">
      {#each catalog.mindsets as m (m.id)}
        <li class="flex flex-col rounded-xl border border-prompt-border bg-prompt p-4" data-testid="preview-card-{m.id}">
          <MindsetImages teaser={m} />
          <h3 class="mt-3 text-base font-bold" data-testid="preview-name-{m.id}">{m.name}</h3>
          <p class="mt-0.5 text-sm text-brand-light" data-testid="preview-line-{m.id}">{shortLine(m.line)}</p>
          <div class="mt-3 grid gap-2">
            <div class="rounded-lg border border-prompt-border bg-cream p-2.5" data-testid="preview-eye-{m.id}">
              <div class="text-[11px] font-semibold tracking-wide text-terracotta-ink uppercase">Eye</div>
              <div class="text-sm font-semibold">{m.eye.note || m.eye.name}</div>
            </div>
            <div class="rounded-lg border border-prompt-border bg-cream p-2.5" data-testid="preview-light-{m.id}">
              <div class="text-[11px] font-semibold tracking-wide text-terracotta-ink uppercase">Light</div>
              <div class="text-sm font-semibold">{m.light.name}</div>
              {#if m.light.note}<div class="mt-0.5 text-xs text-brand-light">{m.light.note}</div>{/if}
            </div>
          </div>
          <!-- The rest is shown faded, with no real content behind the blur. -->
          <div class="mt-2 grid gap-2 opacity-40 blur-[1.5px]" aria-hidden="true" data-testid="preview-locked-{m.id}">
            {#each ['Frame', 'Finish', 'Method'] as t (t)}
              <div class="rounded-lg border border-prompt-border bg-cream p-2.5">
                <div class="text-[11px] font-semibold tracking-wide uppercase">{t}</div>
                <div class="mt-1 h-3 w-3/4 rounded bg-prompt-border"></div>
              </div>
            {/each}
          </div>
          <div class="mt-3"><UnlockBar /></div>
          <button
            type="button"
            data-testid="preview-tune-{m.id}"
            onclick={() => open(m.id)}
            class="mt-2 self-start rounded-lg border border-prompt-border bg-cream px-3 py-1 text-xs font-semibold hover:bg-sage">Tune it</button
          >
        </li>
      {/each}
    </ul>
  {/if}
{/if}

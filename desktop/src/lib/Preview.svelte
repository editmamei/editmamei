<script lang="ts">
  // What a page looks like in use, fading out behind the words that say how to get it. The picture is drawn here from invented
  // examples: nothing in it is the person's, can be pressed or is read aloud.
  import type { Snippet } from 'svelte';

  let { kind, children }: { kind: 'remote' | 'photos'; children: Snippet } = $props();

  const card = 'rounded-xl border border-prompt-border bg-prompt';
  const head = 'text-xs font-semibold tracking-wide text-brand/70 uppercase';
  const done = ['Open photo: beach.jpg', 'Crop: 4 by 5', 'Add adjustment: curves', 'Save: beach-edited.jpg'];
  const tiles = [
    { name: 'beach.jpg', look: 'from-celadon to-sage' },
    { name: 'market.jpg', look: 'from-ochre to-cream' },
    { name: 'portrait.jpg', look: 'from-terracotta to-ochre' },
    { name: 'forest.jpg', look: 'from-brand-light to-celadon' }
  ];
</script>

<div class="mt-6 max-w-2xl" data-testid="preview" data-kind={kind}>
  <div
    aria-hidden="true"
    inert
    data-testid="preview-picture"
    class="pointer-events-none max-h-80 overflow-hidden mask-b-from-30% mask-b-to-95% opacity-70 select-none"
  >
    {#if kind === 'remote'}
      <div class="{card} p-5">
        <div class="flex items-center justify-between gap-4">
          <div>
            <div class={head}>Example computer</div>
            <div class="mt-1 text-lg font-semibold">On</div>
          </div>
          <div class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent">Turn off</div>
        </div>
      </div>
      <div class="{card} mt-4 p-5">
        <div class={head}>What AI apps did here</div>
        <div class="mt-3 space-y-2 text-sm">
          {#each done as line (line)}
            <div class="flex justify-between gap-3"><span>{line}</span><span class="text-xs text-brand-light">Done</span></div>
          {/each}
        </div>
      </div>
    {:else}
      <div class="grid grid-cols-2 gap-4 sm:grid-cols-4">
        {#each tiles as t (t.name)}
          <div class="{card} overflow-hidden">
            <div class="aspect-[4/3] bg-linear-to-br {t.look}"></div>
            <div class="p-3">
              <div class="truncate text-sm font-semibold">{t.name}</div>
              <div class="mt-1 text-xs text-brand-light">Edited</div>
              <div class="h-6"></div>
            </div>
          </div>
        {/each}
      </div>
    {/if}
  </div>
  <section class="{card} relative -mt-10 p-5 shadow-sm">{@render children()}</section>
</div>

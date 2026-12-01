<script lang="ts">
  import type { CardRow } from './mindsets';

  interface Props {
    name: string;
    /** "Built in", or where a mindset of the person's came from. */
    kind: string;
    line?: string;
    isDefault?: boolean;
    rows: CardRow[];
    words: { key: string; title: string; text: string }[];
    method: string[];
  }
  let { name, kind, line = '', isDefault = false, rows, words, method }: Props = $props();
</script>

<section class="rounded-xl border border-prompt-border bg-prompt p-5" data-testid="method">
  <div class="flex flex-wrap items-center gap-2">
    <h2 class="text-lg font-bold" data-testid="card-name">{name}</h2>
    <span class="rounded-full bg-sage px-2 py-0.5 text-[10px] font-medium" data-testid="card-kind">{kind}</span>
    {#if isDefault}<span class="rounded-full bg-sage px-2 py-0.5 text-[10px] font-medium">default</span>{/if}
  </div>
  {#if line}<p class="mt-1 text-sm text-brand-light">{line}</p>{/if}

  {#if rows.length}
    <div class="mt-4 grid gap-3 sm:grid-cols-2" data-testid="card-facets">
      {#each rows as r (r.key)}
        <div class="rounded-lg border border-prompt-border bg-cream p-3" data-testid="facet-{r.key}">
          <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">{r.title}</div>
          {#if r.items}
            <ul class="mt-1 space-y-0.5 text-sm font-semibold">
              {#each r.items as item, i (i)}<li>{item}</li>{/each}
            </ul>
          {:else}
            <div class="mt-0.5 text-sm font-semibold">{r.value}</div>
          {/if}
          {#if r.note}<div class="mt-0.5 text-xs text-brand-light">{r.note}</div>{/if}
        </div>
      {/each}
    </div>
  {/if}

  {#if words.length}
    <div class="mt-5 text-xs font-semibold tracking-wide text-terracotta-ink uppercase">In its own words</div>
    <dl class="mt-2 space-y-2" data-testid="card-words">
      {#each words as w (w.key)}
        <div data-testid="word-{w.key}">
          <dt class="text-xs font-semibold text-brand-light">{w.title}</dt>
          <dd class="text-sm">{w.text}</dd>
        </div>
      {/each}
    </dl>
  {/if}

  {#if method.length}
    <div class="mt-5 text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Its method</div>
    <ol class="mt-2 flex flex-wrap gap-2" data-testid="method-steps">
      {#each method as step, i (i)}
        <li class="rounded-full bg-sage px-3 py-1 text-xs font-medium">{i + 1}. {step}</li>
      {/each}
    </ol>
  {/if}
</section>

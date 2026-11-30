<script lang="ts">
  // Renders model text through the tree parser: every piece is a Svelte text binding, so markup in a reply
  // shows up as literal characters. There is no raw HTML anywhere in this component.
  import { parseMarkdown, type Inline } from './markdown';

  let { text }: { text: string } = $props();
  const blocks = $derived(parseMarkdown(text));
</script>

{#snippet inline(parts: Inline[])}
  {#each parts as p, i (i)}
    {#if p.kind === 'bold'}<strong>{p.text}</strong>{:else if p.kind === 'italic'}<em>{p.text}</em>{:else if p.kind === 'code'}<code
        class="rounded bg-sage px-1 py-0.5 text-[0.85em]">{p.text}</code
      >{:else}{p.text}{/if}
  {/each}
{/snippet}

<div class="space-y-2 text-sm leading-relaxed break-words whitespace-pre-wrap" data-testid="markdown">
  {#each blocks as b, i (i)}
    {#if b.kind === 'heading'}
      <p class="font-bold">{@render inline(b.inline)}</p>
    {:else if b.kind === 'code'}
      <pre class="overflow-x-auto rounded-lg bg-sage p-3 text-xs">{b.text}</pre>
    {:else if b.kind === 'list'}
      {#if b.ordered}
        <ol class="list-decimal space-y-1 pl-5">
          {#each b.items as it, j (j)}<li>{@render inline(it)}</li>{/each}
        </ol>
      {:else}
        <ul class="list-disc space-y-1 pl-5">
          {#each b.items as it, j (j)}<li>{@render inline(it)}</li>{/each}
        </ul>
      {/if}
    {:else}
      <p>{@render inline(b.inline)}</p>
    {/if}
  {/each}
</div>

<script lang="ts">
  // Renders model text through the tree parser: every piece is a Svelte text binding, so markup in a reply
  // shows up as literal characters. There is no raw HTML anywhere in this component. Where files can be opened (the
  // app passes `openPath`), a file path is a button: the app opens it only when the person clicks, and decides itself
  // what a click may open (files.rs). Elsewhere a path is plain text.
  import { errorText } from '../errors';
  import { parseMarkdown, type Inline } from './markdown';

  let { text, openPath }: { text: string; openPath?: (path: string) => Promise<void> } = $props();
  const blocks = $derived(parseMarkdown(text));
  /** Why the last clicked path could not be opened; '' when it opened. */
  let openError = $state('');

  async function open(path: string) {
    if (!openPath) return;
    openError = '';
    try {
      await openPath(path);
    } catch (e) {
      openError = errorText(e);
    }
  }
</script>

{#snippet inline(parts: Inline[])}
  {#each parts as p, i (i)}
    {#if p.kind === 'bold'}<strong>{p.text}</strong>{:else if p.kind === 'italic'}<em>{p.text}</em>{:else if p.kind === 'code'}<code
        class="rounded bg-sage px-1 py-0.5 text-[0.85em]">{p.text}</code
      >{:else if p.kind === 'path' && !openPath}{#if p.code}<code class="rounded bg-sage px-1 py-0.5 text-[0.85em]">{p.text}</code
        >{:else}{p.text}{/if}{:else if p.kind === 'path'}<button
        type="button"
        data-testid="chat-path"
        title={`Open ${p.path}`}
        onclick={() => void open(p.path)}
        class="cursor-pointer text-left break-all text-brand underline decoration-dotted underline-offset-2 hover:decoration-solid {p.code
          ? 'rounded bg-sage px-1 py-0.5 font-mono text-[0.85em]'
          : ''}">{p.text}</button
      >{:else}{p.text}{/if}
  {/each}
{/snippet}

<!-- Line breaks are kept inside each block, not on the wrapper: there, the whitespace between blocks would add an empty
     line at the bottom of the reply. -->
<div class="space-y-2 text-sm leading-relaxed break-words [&_li]:whitespace-pre-wrap [&_p]:whitespace-pre-wrap" data-testid="markdown">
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
  {#if openError}<p class="text-xs text-terracotta-ink" data-testid="chat-path-error">{openError}</p>{/if}
</div>

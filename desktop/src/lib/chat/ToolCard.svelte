<script lang="ts">
  // One tool call: name, arguments, a one-line result summary, and the full result when expanded.
  import { summarize } from './results';
  import type { ChatMsg } from './types';

  type Tool = Extract<ChatMsg, { role: 'tool' }>;
  let { call }: { call: Tool } = $props();
  const summary = $derived(call.pending ? 'running...' : summarize({ text: call.text, images: call.images, isError: call.isError }));
  const argText = $derived(JSON.stringify(call.args));
</script>

<details class="group rounded-lg border border-prompt-border bg-cream text-xs" data-testid="tool-card" data-tool={call.name}>
  <summary class="flex cursor-pointer list-none items-center gap-2 px-3 py-2">
    <span
      class="h-2 w-2 shrink-0 rounded-full {call.pending ? 'animate-pulse bg-ochre' : call.isError ? 'bg-terracotta' : 'bg-celadon'}"
    ></span>
    <span class="font-mono font-semibold">{call.name}</span>
    <span class="min-w-0 flex-1 truncate text-brand-light">{summary}</span>
    {#if call.images.length}
      <img
        src={`data:${call.images[0].mimeType};base64,${call.images[0].data}`}
        alt="Result preview"
        class="h-8 w-8 shrink-0 rounded object-cover"
      />
    {/if}
  </summary>
  <div class="space-y-2 border-t border-prompt-border px-3 py-2">
    <div>
      <div class="text-[10px] font-semibold tracking-wide text-brand-light uppercase">Arguments</div>
      <pre class="mt-1 overflow-x-auto whitespace-pre-wrap break-all">{argText}</pre>
    </div>
    {#if !call.pending}
      <div>
        <div class="text-[10px] font-semibold tracking-wide text-brand-light uppercase">Result</div>
        <pre class="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words">{call.text || '(no text)'}</pre>
      </div>
      {#each call.images as img, i (i)}
        <img src={`data:${img.mimeType};base64,${img.data}`} alt="Tool result" class="max-h-64 rounded border border-prompt-border" />
      {/each}
    {/if}
  </div>
</details>

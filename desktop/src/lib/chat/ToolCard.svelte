<script lang="ts">
  // One tool call: name, arguments, a one-line result summary, and the full result when expanded.
  import { chat } from './chat.svelte';
  import { summarize } from './results';
  import { pathArgLines } from './tools';
  import type { ChatMsg } from './types';

  type Tool = Extract<ChatMsg, { role: 'tool' }>;
  let { call }: { call: Tool } = $props();
  const asking = $derived(call.approval?.state === 'asking');
  const summary = $derived(asking ? 'waiting for your answer' : call.approval?.state === 'denied' ? 'declined' : call.pending ? 'running...' : summarize({ text: call.text, images: call.images, isError: call.isError }));
  const argText = $derived(JSON.stringify(call.args));
  const pathLines = $derived(pathArgLines(call.args));
</script>

{#if asking}
  <div class="mb-2 rounded-lg border border-ochre bg-prompt p-3 text-sm" data-testid="approval-card" data-tool={call.name}>
    <p class="font-semibold">
      The assistant wants to run <span class="font-mono">{call.name}</span>
      {#if call.approval?.destructive}<span class="text-terracotta-ink"> (can discard work)</span>{/if}
    </p>
    {#if pathLines.length}
      <ul class="mt-1 space-y-0.5 text-xs break-all" data-testid="approval-paths">
        {#each pathLines as l (l)}<li class="font-mono">{l}</li>{/each}
      </ul>
    {/if}
    <pre class="mt-1 max-h-32 overflow-auto text-xs break-all whitespace-pre-wrap">{argText}</pre>
    <div class="mt-2 flex flex-wrap gap-2">
      <button
        type="button"
        data-testid="approval-allow"
        onclick={() => chat.decide(call.callId, call.name, 'allow')}
        class="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light">Allow</button
      >
      {#if !call.approval?.everyTime && !call.approval?.destructive}
        <button
          type="button"
          data-testid="approval-allow-chat"
          onclick={() => chat.decide(call.callId, call.name, 'allow-chat')}
          class="rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage">Allow for this chat</button
        >
      {/if}
      <button
        type="button"
        data-testid="approval-deny"
        onclick={() => chat.decide(call.callId, call.name, 'deny')}
        class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage">Deny</button
      >
    </div>
  </div>
{/if}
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

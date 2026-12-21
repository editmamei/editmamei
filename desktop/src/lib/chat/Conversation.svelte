<script lang="ts">
  // The conversation as the chat shows it: the person's messages, the replies, the tool cards and the notices. It reads
  // nothing from the app, so a chat in a browser shows a conversation the same way: the screen passes the messages
  // and what only it has (opening a file, answering a call that asks first, a panel under a tool card).
  import type { Snippet } from 'svelte';
  import Markdown from './Markdown.svelte';
  import ToolCard from './ToolCard.svelte';
  import type { CardAnswers } from './approvals';
  import { panelSummary } from './markdown';
  import type { ChatMsg } from './types';

  type Tool = Extract<ChatMsg, { role: 'tool' }>;
  let {
    messages,
    doc,
    editor,
    answers,
    openPath,
    underTool
  }: {
    messages: ChatMsg[];
    /** The document opened last, which the tool cards can name. */
    doc?: string;
    editor?: 'Photoshop' | 'GIMP';
    answers?: CardAnswers;
    /** Opens a file path in a reply; left out, paths are plain text. */
    openPath?: (path: string) => Promise<void>;
    /** Shown under a tool card (the app's panels). */
    underTool?: Snippet<[Tool]>;
  } = $props();
</script>

{#each messages as m, i (i)}
  {#if m.role === 'user'}
    <div class="flex flex-col items-end gap-1" data-testid="msg-user">
      {#if m.fromPanel}
        <span class="rounded-full bg-sage px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase" data-testid="panel-chip"
          >From the panel</span
        >
      {/if}
      {#if m.fromPanel && panelSummary(m.shown ?? m.text).rest}
        <!-- A panel's message is written for the model; the person sees its first line, the rest on request. -->
        <div class="max-w-[80%] rounded-2xl bg-brand px-4 py-2 text-sm text-paper" data-testid="panel-message">
          <div class="whitespace-pre-wrap">{panelSummary(m.shown ?? m.text).first}</div>
          <details class="mt-1 text-xs opacity-80">
            <summary class="cursor-pointer">Details</summary>
            <div class="mt-1 whitespace-pre-wrap">{panelSummary(m.shown ?? m.text).rest}</div>
          </details>
        </div>
      {:else if !m.attachments || m.shown}
        <div class="max-w-[80%] rounded-2xl bg-brand px-4 py-2 text-sm whitespace-pre-wrap text-paper">{m.shown ?? m.text}</div>
      {/if}
      {#if m.attachments?.length}
        <div class="flex max-w-[80%] flex-wrap justify-end gap-1" data-testid="msg-attachments">
          {#each m.attachments as a, j (j)}
            <span class="rounded-full border border-prompt-border bg-cream px-2 py-0.5 text-[11px]" title={a.name}
              >{a.kind === 'image' ? 'Photo' : a.kind === 'text' ? 'Text' : a.kind === 'document' ? 'Document' : 'File'}: {a.name}</span
            >
          {/each}
        </div>
      {/if}
      {#if m.images?.length}
        <div class="flex max-w-[80%] flex-wrap justify-end gap-1">
          {#each m.images as img, j (j)}
            <img
              src={`data:${img.mimeType};base64,${img.data}`}
              alt={m.fromPanel ? 'From the panel' : 'Attached'}
              class="max-h-40 rounded-lg border border-prompt-border"
            />
          {/each}
        </div>
      {/if}
    </div>
  {:else if m.role === 'assistant'}
    {#if m.text || m.error}
      <div class="max-w-[85%] rounded-2xl border border-prompt-border bg-prompt px-4 py-2" data-testid="msg-assistant">
        {#if m.text}<Markdown text={m.text} {openPath} />{/if}
        {#if m.error}<p class="text-sm text-terracotta-ink" data-testid="msg-error">{m.error}</p>{/if}
      </div>
    {/if}
  {:else if m.role === 'tool'}
    <div class="max-w-[85%] space-y-2">
      <ToolCard call={m} {doc} {editor} {answers} />
      {@render underTool?.(m)}
    </div>
  {:else}
    <p class="text-center text-xs text-brand-light" data-testid="msg-notice">{m.text}</p>
  {/if}
{/each}

<script lang="ts">
  // The conversation as the chat shows it: the person's messages, the replies, the tool cards and the notices. It reads
  // nothing from the app, so a chat in a browser shows a conversation the same way: the screen passes the messages
  // and what only it has (opening a file, answering a call that asks first, a panel under a tool card, the next step
  // after a notice). A run of tool calls folds into one row of steps (steps.ts).
  import type { Snippet } from 'svelte';
  import Markdown from './Markdown.svelte';
  import ToolCard from './ToolCard.svelte';
  import type { CardAnswers } from './approvals';
  import { cardLabel } from './describe';
  import { panelSummary } from './markdown';
  import { conversationItems, finishedPictures, picturesToShow, stepsCountText, stepsOpen, stepsSummary } from './steps';
  import type { ChatMsg, EditorName, ImagePart } from './types';

  type Tool = Extract<ChatMsg, { role: 'tool' }>;
  type Notice = Extract<ChatMsg, { role: 'notice' }>;
  let {
    messages,
    running = false,
    doc,
    editor,
    answers,
    openPath,
    underTool,
    afterNotice
  }: {
    messages: ChatMsg[];
    /** The assistant is still working on the last message, so that turn has no finished result yet. */
    running?: boolean;
    /** The document opened last, which the tool cards can name. */
    doc?: string;
    editor?: EditorName;
    answers?: CardAnswers;
    /** Opens a file path in a reply; left out, paths are plain text. */
    openPath?: (path: string) => Promise<void>;
    /** Shown under a tool card (the app's panels). It stays in view when the card's row of steps is folded. */
    underTool?: Snippet<[Tool]>;
    /** Shown inside a notice's card: the screen's next step for it (true: it is the newest message). */
    afterNotice?: Snippet<[Notice, boolean]>;
  } = $props();
  const items = $derived(conversationItems(messages));
  const finished = $derived(finishedPictures(messages, running));
  /**
   * Each row of steps the person opened or closed, by its key. The row is drawn again with every new step, so its open
   * state lives here: otherwise each update would fold a row they had opened.
   */
  const opened = $state<Record<string, boolean>>({});
  const stepsKey = (item: (typeof items)[number]) => (item.kind === 'steps' ? `s${item.steps[0].i}` : `m${item.i}`);
</script>

{#snippet pictures(m: Tool)}
  {@const shown = picturesToShow(m)}
  {#if shown.length}
    <div class="grid items-start gap-2 {shown.length > 1 ? 'grid-cols-2' : ''}">
      {#each shown as p, j (j)}
        <figure>
          <img
            src={`data:${p.image.mimeType};base64,${p.image.data}`}
            alt={`${p.caption ? `${p.caption}: ` : ''}${cardLabel(m.name, m.args, { doc, editor })}`}
            class="w-full rounded-lg border border-prompt-border bg-white"
            data-testid="step-picture"
          />
          {#if p.caption}<figcaption class="mt-1 text-center text-xs text-brand-light" aria-hidden="true">{p.caption}</figcaption>{/if}
        </figure>
      {/each}
    </div>
  {/if}
{/snippet}

{#snippet result(images: ImagePart[])}
  <div class="grid max-w-[85%] items-start justify-items-start gap-2 {images.length > 1 ? 'grid-cols-2' : ''}">
    {#each images as image, j (j)}
      <img
        src={`data:${image.mimeType};base64,${image.data}`}
        alt={images.length > 1 ? `The result, picture ${j + 1} of ${images.length}` : 'The result'}
        class="max-h-[70vh] max-w-full rounded-lg border border-prompt-border bg-white"
        data-testid="result-picture"
      />
    {/each}
  </div>
{/snippet}

{#snippet message(m: ChatMsg, i: number)}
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
    {@const images = finished.get(i)}
    {#if images}{@render result(images)}{/if}
    {#if m.text || m.error}
      <div class="max-w-[85%] rounded-2xl border border-prompt-border bg-prompt px-4 py-2" data-testid="msg-assistant">
        {#if m.text}<Markdown text={m.text} {openPath} />{/if}
        {#if m.error}<p class="text-sm text-terracotta-ink" data-testid="msg-error">{m.error}</p>{/if}
      </div>
    {/if}
  {:else if m.role === 'tool'}
    <div class="max-w-[85%] space-y-2">
      <ToolCard call={m} {doc} {editor} {answers} />
      {@render pictures(m)}
      {@render underTool?.(m)}
    </div>
  {:else}
    <div
      class="mx-auto max-w-[85%] rounded-xl border border-prompt-border bg-cream px-4 py-2 text-center text-xs text-brand-light"
      role="status"
      data-testid="msg-notice"
    >
      <p>{m.text}</p>
      {@render afterNotice?.(m, i === messages.length - 1)}
    </div>
  {/if}
{/snippet}

{#each items as item (stepsKey(item))}
  {#if item.kind === 'message'}
    {@render message(item.m, item.i)}
  {:else}
    {@const s = stepsSummary(item.steps)}
    {@const key = stepsKey(item)}
    <div class="max-w-[85%] space-y-2" data-testid="steps">
      <details
        class="group/steps rounded-lg border border-prompt-border bg-cream text-xs"
        open={stepsOpen(opened[key], s.asking)}
        ontoggle={(e) => {
          // Toggle also fires when a question opens the row: only a change the row was not told to make is the person's.
          if (e.currentTarget.open !== stepsOpen(opened[key], s.asking)) opened[key] = e.currentTarget.open;
        }}
      >
        <summary class="flex cursor-pointer list-none items-center gap-2 px-3 py-2" data-testid="steps-row">
          <span class="h-2 w-2 shrink-0 rounded-full {s.running ? 'animate-pulse bg-ochre' : s.failed ? 'bg-terracotta' : 'bg-celadon'}"></span>
          <span class="shrink-0 font-semibold" data-testid="steps-count">{s.running ? 'Working' : stepsCountText(s)}</span>
          <span class="min-w-0 flex-1 truncate text-brand-light" data-testid="steps-newest"
            >{s.running ? `${cardLabel(s.newest.name, s.newest.args, { doc, editor })} · ${stepsCountText(s)}` : cardLabel(s.newest.name, s.newest.args, { doc, editor })}</span
          >
          {#if s.image}
            <img src={`data:${s.image.mimeType};base64,${s.image.data}`} alt="Newest result" class="h-8 w-8 shrink-0 rounded object-cover" />
          {/if}
          <span class="shrink-0 text-brand-light transition-transform group-open/steps:rotate-90" aria-hidden="true">&rsaquo;</span>
        </summary>
        <div class="space-y-1.5 border-t border-prompt-border p-2" data-testid="steps-cards">
          {#each item.steps as step (step.i)}
            <ToolCard call={step.m} {doc} {editor} {answers} />
          {/each}
        </div>
      </details>
      {#each item.steps as step (step.i)}
        {@render pictures(step.m)}
        {@render underTool?.(step.m)}
      {/each}
    </div>
  {/if}
{/each}

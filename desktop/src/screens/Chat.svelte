<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Markdown from '../lib/chat/Markdown.svelte';
  import ToolCard from '../lib/chat/ToolCard.svelte';
  import ChatPanel from '../lib/chat/ChatPanel.svelte';
  import { chat } from '../lib/chat/chat.svelte';
  import CopyLine from '../lib/chat/CopyLine.svelte';
  import ChatHistory from '../lib/chat/ChatHistory.svelte';
  import { toolTitle } from '../lib/chat/describe';
  import { modelLabel } from '../lib/chat/models';
  import { historyPrefs } from '../lib/chat/history.svelte';
  import { aiSettings, saveAiSettings } from '../lib/chat/settings.svelte';
  import { engine } from '../lib/engine.svelte';
  import {
    engineErrorSentence,
    LOCAL_MODEL_WAIT_NOTE,
    panelSummary,
    RECOMMENDED_MODEL,
    THINKING_MODEL_HINT,
    thinkingText
  } from '../lib/guidance';
  import { openSettings } from '../lib/nav.svelte';
  import { edition } from '../lib/edition.svelte';
  import { chatSuggestions, suggestionAction, type Suggestion } from '../lib/gating';
  import ProBadge from '../lib/ProBadge.svelte';
  import UpgradeCard from '../lib/UpgradeCard.svelte';
  import { getCurrentWebview } from '@tauri-apps/api/webview';
  import { invoke } from '@tauri-apps/api/core';
  import { errorText } from '../lib/errors';
  import {
    fromFile,
    fromPath,
    MAX_ATTACHMENTS,
    PASTE_AS_ATTACHMENT,
    pastedText,
    type Attachment
  } from '../lib/chat/attachments';

  /** A model that can look at photos and call tools, and worked in our tests. */
  const RECOMMENDED_PULL = `ollama pull ${RECOMMENDED_MODEL}`;
  const OLLAMA_DOWNLOAD = 'https://ollama.com/download';

  let draft = $state('');
  let list: HTMLDivElement;
  /** Seconds the model has been silent since the last thing that moved. */
  let elapsed = $state(0);

  $effect(() => {
    if (!chat.awaitingModel) {
      elapsed = 0;
      return;
    }
    const t0 = Date.now();
    elapsed = 0;
    const id = setInterval(() => (elapsed = Math.floor((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  });

  async function useAnthropicInstead() {
    const hasKey = await chat.useAnthropic();
    if (!hasKey) openSettings('models');
  }

  onMount(() => {
    void engine.connect();
    void chat.refresh();
  });

  // Keep the newest message in view while a reply streams in.
  $effect(() => {
    const last = chat.messages[chat.messages.length - 1];
    void chat.messages.length;
    void (last && 'text' in last ? last.text.length : 0);
    void tick().then(() => list?.scrollTo({ top: list.scrollHeight }));
  });

  /** Files waiting to go with the next message. */
  let attached = $state<Attachment[]>([]);
  /** Why the last file could not be attached; '' when nothing went wrong. */
  let attachError = $state('');
  /** A file is being dragged over the window. */
  let dragging = $state(false);

  /** Files still being read; Send waits for them, so none is lost. */
  let attaching = $state(0);
  const full = () => attached.length >= MAX_ATTACHMENTS;
  const fullText = `A message can carry ${MAX_ATTACHMENTS} files at most.`;

  async function addAll(make: (() => Promise<Attachment>)[]) {
    attachError = '';
    attaching++;
    try {
      for (const m of make) {
        if (full()) {
          attachError = fullText;
          return;
        }
        try {
          const a = await m();
          // Another drop or paste may have filled the list while this file was read.
          if (full()) {
            attachError = fullText;
            return;
          }
          attached.push(a);
        } catch (e) {
          attachError = errorText(e);
        }
      }
    } finally {
      attaching--;
    }
  }

  /** The paperclip: the system's picker gives real paths, so PSD, TIFF, HEIC and raw files attach like a drop. */
  let picking = false;
  async function pickFiles() {
    // A second click while the picker is open would open a second one.
    if (picking) return;
    picking = true;
    attachError = '';
    try {
      const paths = await invoke<string[]>('pick_attachments');
      if (paths.length) await addAll(paths.map((path) => () => fromPath(path)));
    } catch (e) {
      attachError = errorText(e);
    } finally {
      picking = false;
    }
  }

  function onPaste(e: ClipboardEvent) {
    // Word, Excel and Outlook put a picture of the text beside it (with HTML or RTF): there the text is what was
    // copied. A file copied in Finder or Explorer carries its name as text: there the file is.
    const text = e.clipboardData?.getData('text/plain') ?? '';
    const files = Array.from(e.clipboardData?.files ?? []);
    const types = Array.from(e.clipboardData?.types ?? []);
    const officeText = types.includes('text/html') || types.includes('text/rtf');
    if (text && (!files.length || officeText)) {
      if (text.length > PASTE_AS_ATTACHMENT) {
        e.preventDefault();
        void addAll([async () => pastedText(text)]);
      }
      return;
    }
    if (files.length) {
      e.preventDefault();
      void addAll(files.map((f) => () => fromFile(f)));
    }
  }

  onMount(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    const listening = (async () =>
      getCurrentWebview().onDragDropEvent((ev) => {
        const p = ev.payload;
        if (p.type === 'enter' || p.type === 'over') dragging = true;
        else if (p.type === 'leave') dragging = false;
        else {
          dragging = false;
          void addAll(p.paths.map((path) => () => fromPath(path)));
        }
      }))();
    listening
      .then((u) => (gone ? u() : (unlisten = u)))
      .catch(() => {
        // no drop target outside the app window (tests); the paperclip still works
      });
    return () => {
      gone = true;
      unlisten?.();
    };
  });

  /** Empties the box and returns what it held. */
  function takeDraft() {
    const out = { text: draft, files: attached };
    draft = '';
    attached = [];
    attachError = '';
    return out;
  }

  /** Sends the box, or queues it while the assistant is working. */
  async function submit() {
    if ((!draft.trim() && !attached.length) || attaching) return;
    if (chat.busy) {
      const { text, files } = takeDraft();
      chat.enqueue(text, files);
      return;
    }
    if (chat.blocker) return;
    const { text, files } = takeDraft();
    await chat.send(text, files);
  }

  /** Steer: stops the assistant and sends the box as soon as it has stopped. */
  function steerNow() {
    if ((!draft.trim() && !attached.length) || attaching) return;
    const { text, files } = takeDraft();
    const id = chat.enqueue(text, files);
    if (id !== null) chat.steer(id);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  }


  const examples = $derived(chatSuggestions(engine.editor));
  /** The Pro suggestion a Free user clicked: the upgrade card shows instead of sending anything. */
  let lockedSuggestion = $state<string | null>(null);

  function pick(s: Suggestion) {
    if (suggestionAction(s, edition.value) === 'upgrade') {
      lockedSuggestion = s.text;
    } else {
      lockedSuggestion = null;
      draft = s.text;
    }
  }
</script>

<div class="-m-8 flex h-[calc(100%+4rem)] flex-col" data-testid="chat">
  <!-- Narrow: the title with Chats and New chat on one row, the model and modes below. Wide: one row, as before. -->
  <header class="@container border-b border-prompt-border bg-prompt px-6 py-3">
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
    <h1 class="text-xl font-bold tracking-tight">Chat</h1>
    <div class="ml-auto flex items-center gap-2 text-sm @min-[56rem]:order-last @min-[56rem]:ml-0" data-testid="chat-session-actions">
      <ChatHistory />
      <button
        type="button"
        onclick={() => chat.clear()}
        disabled={!chat.messages.length}
        data-testid="chat-new"
        class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-40"
      >
        New chat
      </button>
    </div>
    <div class="flex w-full flex-wrap items-center gap-2 text-sm @min-[56rem]:ml-auto @min-[56rem]:w-auto">
      <select
        aria-label="Model"
        data-testid="chat-model"
        value={chat.choiceValid ? chat.choice : ''}
        disabled={chat.busy || !chat.choices.length}
        onchange={(e) => void chat.choose(e.currentTarget.value)}
        class="max-w-64 rounded-lg border border-prompt-border bg-white px-2 py-1.5"
      >
        {#if !chat.choiceValid}<option value="" disabled>{chat.choices.length ? 'Choose a model' : 'No AI model'}</option>{/if}
        {#each chat.entries as e (e.value)}
          {#if e.models.length}
            <optgroup label={e.name}>
              {#each chat.choices.filter((c) => c.provider === e.value) as c (c.value)}<option value={c.value} title={c.model}>{modelLabel(c.model)}</option>{/each}
            </optgroup>
          {/if}
        {/each}
      </select>
      {#if !chat.choiceValid}
        <button type="button" onclick={() => openSettings('models')} data-testid="chat-add-model" class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage">{chat.entries.length ? 'Switch on a model' : 'Add an AI provider'}</button>
      {/if}
      <div
        class="flex overflow-hidden rounded-lg border border-prompt-border text-xs font-semibold"
        role="group"
        aria-label="Plan or edit"
        title="Plan: the assistant only looks and proposes. Edit: it makes the changes."
      >
        {#each ['plan', 'edit'] as const as mode (mode)}
          <button
            type="button"
            data-testid={`chat-mode-${mode}`}
            title={mode === 'plan'
              ? 'Plan: the assistant only looks and proposes; nothing in the photo changes.'
              : 'Edit: the assistant makes the changes.'}
            aria-pressed={chat.workMode === mode}
            disabled={chat.busy}
            onclick={() => (chat.workMode = mode)}
            class="px-3 py-1.5 capitalize {chat.workMode === mode ? 'bg-brand text-accent' : 'bg-white hover:bg-sage'}"
          >
            {mode}
          </button>
        {/each}
      </div>
      <div
        class="flex overflow-hidden rounded-lg border border-prompt-border text-xs font-semibold"
        role="group"
        aria-label="Tools"
        title="Focused: the core editing tools, best for local models. All: every tool."
      >
        {#each ['focused', 'all'] as const as mode (mode)}
          <button
            type="button"
            data-testid={`chat-tools-${mode}`}
            title={mode === 'focused'
              ? 'Focused: the core editing tools, best for local models.'
              : chat.usingEditmameiAi
                ? 'Editmamei AI always uses the focused tools.'
                : 'All: every tool.'}
            aria-pressed={chat.toolsMode === mode}
            disabled={chat.busy || (chat.usingEditmameiAi && mode === 'all')}
            onclick={() => chat.setToolsMode(mode)}
            class="px-3 py-1.5 capitalize {chat.toolsMode === mode ? 'bg-brand text-accent' : 'bg-white hover:bg-sage'}"
          >
            {mode}
          </button>
        {/each}
      </div>
    </div>
    </div>
  </header>
  {#if aiSettings.provider === 'ollama' && chat.thinking && !chat.ollamaError}
    <p class="border-b border-prompt-border bg-sage px-6 py-2 text-xs text-brand" data-testid="chat-thinking-hint">{THINKING_MODEL_HINT}</p>
  {/if}

  <div bind:this={list} class="min-h-0 flex-1 overflow-y-auto px-6 py-4" data-testid="chat-messages">
    <!-- One readable column on a wide window; the scroll bar stays at the window's edge. -->
    <div class="mx-auto w-full max-w-4xl space-y-3" data-testid="chat-column">
    {#if !chat.messages.length}
      {#if chat.blocker && (aiSettings.provider !== 'ollama' || chat.ollamaLoaded)}
        <section class="mx-auto mt-6 max-w-xl rounded-xl border border-prompt-border bg-prompt p-6" data-testid="chat-empty">
          <h2 class="text-lg font-bold tracking-tight">Bring your own model</h2>
          <p class="mt-2 text-sm text-brand-light">
            This chat works with an AI model you choose: Ollama running on this computer, or your own API key from
            Anthropic, OpenAI, Google Gemini, OpenRouter or another provider that speaks the OpenAI API.
          </p>
          <p class="mt-3 text-sm text-terracotta-ink" data-testid="chat-blocker">{chat.blocker}</p>
          <p class="mt-2 text-xs text-brand-light" data-testid="chat-subscription-hint">
            Have a Claude subscription? Use Claude Desktop or Claude Code with Editmamei: Settings → AI apps.
          </p>
          {#if aiSettings.provider === 'ollama' && aiSettings.ollamaAdded}
            <div class="mt-4 space-y-3 text-sm" data-testid="chat-ollama-help">
              {#if chat.ollamaError}
                <div>
                  <div class="font-semibold">1. Get Ollama</div>
                  <p class="text-xs text-brand-light">Ollama is a free app that runs AI models on this computer. Download it from:</p>
                  <CopyLine text={OLLAMA_DOWNLOAD} testid="chat-ollama-link" />
                </div>
              {/if}
              <div>
                <div class="font-semibold">{chat.ollamaError ? '2. Download a model' : 'Download a model'}</div>
                <p class="text-xs text-brand-light">
                  Run this in a terminal. It is a small model that can look at photos and use the editing tools, and it worked in our tests.
                </p>
                <CopyLine text={RECOMMENDED_PULL} testid="chat-ollama-pull" />
              </div>
              <p class="text-xs text-brand-light">Download a model, then click Check again.</p>
            </div>
          {/if}
          <div class="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="chat-check-again"
              onclick={() => void chat.refresh()}
              class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light"
            >
              Check again
            </button>
            {#if aiSettings.provider === 'ollama' && aiSettings.ollamaAdded}
              <button
                type="button"
                data-testid="chat-use-anthropic"
                onclick={() => void useAnthropicInstead()}
                class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
              >
                Use my Anthropic key instead
              </button>
            {/if}
            <button
              type="button"
              onclick={() => openSettings('models')}
              class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
            >
              Open AI model settings
            </button>
          </div>
        </section>
      {:else}
        <section class="mx-auto mt-6 max-w-xl text-center" data-testid="chat-ready">
          <h2 class="text-lg font-bold tracking-tight">Talk to your photos</h2>
          <p class="mt-1 text-sm text-brand-light">The assistant works in your editor with the Editmamei tools.</p>
          <div class="mt-4 flex flex-wrap justify-center gap-2">
            {#each examples as ex (ex.text)}
              <button
                type="button"
                data-testid="chat-suggestion"
                data-pro={ex.pro && edition.isFree ? 'true' : 'false'}
                onclick={() => pick(ex)}
                class="flex items-center gap-1.5 rounded-full border border-prompt-border bg-cream px-3 py-1.5 text-xs hover:bg-sage"
                >{ex.text}{#if ex.pro && edition.isFree}<ProBadge />{/if}</button
              >
            {/each}
          </div>
          {#if lockedSuggestion}
            <div class="mt-4 text-left" data-testid="chat-upgrade">
              <UpgradeCard text={`"${lockedSuggestion}" is part of Editmamei Pro. Free keeps the chat and the core editing tools.`} />
            </div>
          {/if}
        </section>
      {/if}
    {/if}

    {#each chat.messages as m, i (i)}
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
            {#if m.text}<Markdown text={m.text} />{/if}
            {#if m.error}<p class="text-sm text-terracotta-ink" data-testid="msg-error">{m.error}</p>{/if}
          </div>
        {/if}
      {:else if m.role === 'tool'}
        <div class="max-w-[85%] space-y-2">
          <ToolCard call={m} />
          {#if m.panel && m.panelClosed}
            <p class="text-xs text-brand-light" data-testid="panel-closed">Panel (closed): {toolTitle(m.panel.toolName)}</p>
          {:else if m.panel}<ChatPanel panel={m.panel} />{/if}
        </div>
      {:else}
        <p class="text-center text-xs text-brand-light" data-testid="msg-notice">{m.text}</p>
      {/if}
    {/each}
    {#each chat.panelCards as c (c.callId)}
      <div class="max-w-[85%] space-y-2"><ToolCard call={c} /></div>
    {/each}
    {#each chat.pending as q (q.id)}
      <div class="flex flex-col items-end gap-1" data-testid="msg-queued">
        <div class="max-w-[80%] rounded-2xl border border-dashed border-brand-light bg-white px-4 py-2 text-sm whitespace-pre-wrap text-brand opacity-60">
          {q.text}{#if q.attachments.length}<span class="ml-1 text-xs">(+{q.attachments.length} {q.attachments.length === 1 ? 'file' : 'files'})</span>{/if}
        </div>
        <div class="flex items-center gap-3 text-[11px] text-brand-light">
          <span>{chat.busy ? 'Queued: sends when the assistant finishes' : 'Queued'}</span>
          <button
            type="button"
            data-testid="queued-send-now"
            title="Stop the assistant and send this now"
            disabled={!chat.busy && !!chat.blocker}
            onclick={() => chat.steer(q.id)}
            class="font-semibold underline disabled:opacity-40">Send now</button
          >
          <button type="button" data-testid="queued-remove" onclick={() => chat.removeQueued(q.id)} class="font-semibold underline"
            >Remove</button
          >
        </div>
      </div>
    {/each}
    {#if chat.awaitingModel}
      <div class="text-xs text-brand-light" data-testid="msg-thinking" role="status">
        <div>{thinkingText(elapsed)}</div>
        {#if elapsed >= 10 && aiSettings.provider === 'ollama'}
          <div class="mt-0.5" data-testid="msg-thinking-note">{LOCAL_MODEL_WAIT_NOTE}</div>
        {/if}
      </div>
    {/if}
    </div>
  </div>

  <footer class="border-t border-prompt-border bg-prompt px-6 py-3">
    <div class="mx-auto w-full max-w-4xl">
    {#if engine.status === 'error'}
      <p class="mb-2 text-xs text-terracotta-ink">
        {engineErrorSentence(engine.error)}
        <button type="button" onclick={() => void engine.restart()} class="ml-1 font-semibold underline">Restart engine</button>
      </p>
    {/if}
    {#if chat.warning}
      <p class="mb-2 text-xs text-terracotta-ink" data-testid="chat-warning">{chat.warning}</p>
    {/if}
    {#if chat.historyError}
      <p class="mb-2 text-xs text-brand-light" data-testid="chat-history-save-error">{chat.historyError}</p>
    {/if}
    {#if chat.panelContext}
      <p class="mb-2 text-xs text-brand-light" data-testid="panel-context-chip">
        <span class="rounded-full bg-sage px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase">From the panel</span>
        Will be sent with your next message.
      </p>
    {/if}
    {#if chat.offersGoAhead}
      <div class="mb-2">
        <button
          type="button"
          onclick={() => void chat.goAhead()}
          data-testid="chat-go-ahead"
          class="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-brand hover:brightness-95"
          >Go ahead: switch to Edit and carry out the plan</button
        >
      </div>
    {/if}
    {#if chat.messages.length && chat.blocker}
      <p class="mb-2 text-xs text-terracotta-ink" data-testid="chat-blocker-inline">{chat.blocker}</p>
    {/if}
    {#if attached.length}
      <div class="mb-2 flex flex-wrap gap-1" data-testid="chat-attached">
        {#each attached as a (a.id)}
          <span class="flex items-center gap-1 rounded-full border border-prompt-border bg-white py-0.5 pr-1 pl-2 text-xs" title={a.path ?? a.name}>
            {a.kind === 'image' ? 'Photo' : a.kind === 'text' ? 'Text' : a.kind === 'document' ? 'Document' : 'File'}: {a.name}
            <button
              type="button"
              aria-label={`Remove ${a.name}`}
              data-testid="chat-attached-remove"
              onclick={() => (attached = attached.filter((x) => x.id !== a.id))}
              class="rounded-full px-1 hover:bg-sage">×</button
            >
          </span>
        {/each}
      </div>
    {/if}
    {#if attachError}
      <p class="mb-2 text-xs text-terracotta-ink" data-testid="chat-attach-error">{attachError}</p>
    {/if}
    <div class="flex items-end gap-2">
      <button
        type="button"
        onclick={() => void pickFiles()}
        disabled={attached.length >= MAX_ATTACHMENTS}
        aria-label="Attach files"
        title="Attach files: photos, PDFs, documents, text, or files your editor opens (PSD, TIFF, raw). You can also drag them onto the chat."
        data-testid="chat-attach"
        class="rounded-lg border border-prompt-border bg-white p-2 text-brand hover:bg-sage disabled:opacity-40"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
          ><path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" /></svg
        >
      </button>
      <textarea
        bind:value={draft}
        onkeydown={onKey}
        onpaste={onPaste}
        rows="2"
        data-testid="chat-input"
        placeholder={dragging
          ? 'Drop the files to attach them'
          : chat.busy
            ? 'Type a message to queue it for when the assistant finishes...'
            : 'Ask for an edit, or ask what is open...'}
        class="min-h-[3rem] flex-1 resize-none rounded-xl border bg-white px-3 py-2 text-sm {dragging
          ? 'border-accent ring-2 ring-accent'
          : 'border-prompt-border'}"
      ></textarea>
      {#if chat.busy}
        {#if draft.trim() || attached.length}
          <button
            type="button"
            onclick={() => void submit()}
            disabled={attaching > 0}
            data-testid="chat-queue"
            title="Send this when the assistant finishes (Enter)"
            class="rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-40">Queue</button
          >
          <button
            type="button"
            onclick={steerNow}
            disabled={attaching > 0}
            data-testid="chat-steer"
            title="Stop the assistant and send this now"
            class="rounded-lg bg-brand px-3 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Steer</button
          >
        {/if}
        <button
          type="button"
          onclick={() => chat.stop()}
          data-testid="chat-stop"
          class="rounded-lg bg-terracotta-ink px-4 py-2 text-sm font-semibold text-white hover:brightness-95">Stop</button
        >
      {:else}
        <button
          type="button"
          onclick={() => void submit()}
          disabled={(!draft.trim() && !attached.length) || attaching > 0 || !!chat.blocker}
          data-testid="chat-send"
          class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Send</button
        >
      {/if}
    </div>
    {#if chat.balanceText}
      <p class="mt-1 text-[11px] text-brand-light/80" data-testid="chat-balance">{chat.balanceText}</p>
    {/if}
    {#if chat.contextMeter}
      <div class="mt-1 flex items-center gap-2 text-[11px] text-brand-light/80" data-testid="chat-context" title={chat.contextMeter.detail}>
        {#if chat.contextMeter.share !== null}
          <div class="h-1.5 w-24 overflow-hidden rounded-full bg-prompt-border" aria-hidden="true">
            <div
              class="h-full rounded-full {chat.contextMeter.share > 0.8 ? 'bg-terracotta-ink' : 'bg-brand-light'}"
              style:width={`${Math.max(2, Math.round(chat.contextMeter.share * 100))}%`}
            ></div>
          </div>
        {/if}
        <span>{chat.contextMeter.text}</span>
      </div>
    {/if}
    <p class="mt-1 text-[11px] text-brand-light/80">
      {historyPrefs.keep
        ? 'Chats are saved on this computer.'
        : 'This conversation is not saved and is gone when you close the app.'} {chat.workMode === 'plan'
        ? 'Plan mode: looks and proposes only.'
        : aiSettings.approvals === 'all'
          ? 'Edit mode: tools run without asking, except for files outside your working folder and replacing a file.'
          : 'Edit mode: asks before tools that can discard work or use a file.'} Tools: {chat.toolsMode === 'focused'
        ? 'Focused (the core editing tools)'
        : 'All (every tool)'}.{chat.usingEditmameiAi ? ' Editmamei AI always uses the focused tools.' : ''}
    </p>
    </div>
  </footer>
</div>

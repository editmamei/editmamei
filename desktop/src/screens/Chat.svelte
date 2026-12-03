<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Markdown from '../lib/chat/Markdown.svelte';
  import ToolCard from '../lib/chat/ToolCard.svelte';
  import ChatPanel from '../lib/chat/ChatPanel.svelte';
  import { chat } from '../lib/chat/chat.svelte';
  import AnthropicModelPicker from '../lib/chat/AnthropicModelPicker.svelte';
  import CopyLine from '../lib/chat/CopyLine.svelte';
  import ChatHistory from '../lib/chat/ChatHistory.svelte';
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

  async function submit() {
    const text = draft;
    if (!text.trim() || chat.busy || chat.blocker) return;
    draft = '';
    await chat.send(text);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  }

  async function pickProvider(value: string) {
    await chat.choose(value);
  }

  async function pickModel(value: string) {
    aiSettings.ollamaModel = value;
    saveAiSettings();
    await chat.refreshCapabilities();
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
  <header class="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-prompt-border bg-prompt px-6 py-3">
    <h1 class="text-xl font-bold tracking-tight">Chat</h1>
    <div class="ml-auto flex flex-wrap items-center gap-2 text-sm">
      <select
        aria-label="Provider"
        data-testid="chat-provider"
        value={chat.choiceValid ? chat.choice : ''}
        disabled={chat.busy || !chat.entries.length}
        onchange={(e) => void pickProvider(e.currentTarget.value)}
        class="rounded-lg border border-prompt-border bg-white px-2 py-1.5"
      >
        {#if !chat.choiceValid}<option value="" disabled>{chat.entries.length ? 'Choose a model' : 'No AI model'}</option>{/if}
        {#each chat.entries as e (e.value)}<option value={e.value}>{e.name}</option>{/each}
      </select>
      {#if !chat.choiceValid}
        <button type="button" onclick={() => openSettings('models')} data-testid="chat-add-model" class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage">Add an AI model</button>
      {:else if aiSettings.provider === 'ollama'}
        <select
          aria-label="Model"
          data-testid="chat-model"
          value={aiSettings.ollamaModel}
          disabled={chat.busy || !chat.ollamaModels.length}
          onchange={(e) => void pickModel(e.currentTarget.value)}
          class="max-w-52 rounded-lg border border-prompt-border bg-white px-2 py-1.5"
        >
          {#each chat.ollamaModels as m (m.name)}<option value={m.name}>{m.name}</option>{/each}
          {#if !chat.ollamaModels.length}<option value="">No models</option>{/if}
        </select>
      {:else if aiSettings.provider === 'openai-compatible'}
        <span class="max-w-52 truncate rounded-lg border border-prompt-border bg-white px-2 py-1.5" data-testid="chat-model" title="Change the model in Settings, AI models.">
          {chat.saved?.model || 'No model chosen'}
        </span>
      {:else}
        <AnthropicModelPicker
          testid="chat-model"
          disabled={chat.busy}
          selectClass="max-w-52 rounded-lg border border-prompt-border bg-white px-2 py-1.5"
        />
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
              : 'All: every tool.'}
            aria-pressed={chat.toolsMode === mode}
            disabled={chat.busy || (aiSettings.provider === 'openai-compatible' && mode === 'all')}
            onclick={() => (chat.toolsOverride = mode)}
            class="px-3 py-1.5 capitalize {chat.toolsMode === mode ? 'bg-brand text-accent' : 'bg-white hover:bg-sage'}"
          >
            {mode}
          </button>
        {/each}
      </div>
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
  </header>
  {#if aiSettings.provider === 'ollama' && chat.thinking && !chat.ollamaError}
    <p class="border-b border-prompt-border bg-sage px-6 py-2 text-xs text-brand" data-testid="chat-thinking-hint">{THINKING_MODEL_HINT}</p>
  {/if}

  <div bind:this={list} class="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-4" data-testid="chat-messages">
    {#if !chat.messages.length}
      {#if chat.blocker && (aiSettings.provider !== 'ollama' || chat.ollamaLoaded)}
        <section class="mx-auto mt-6 max-w-xl rounded-xl border border-prompt-border bg-prompt p-6" data-testid="chat-empty">
          <h2 class="text-lg font-bold tracking-tight">Bring your own model</h2>
          <p class="mt-2 text-sm text-brand-light">
            Editmamei Desktop does not include an AI model. This chat talks to one you choose: Ollama running on this
            computer, or your own API key from Anthropic, OpenAI, Google Gemini, OpenRouter or another provider that
            speaks the OpenAI API. Editmamei provides none of them.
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
          {#if m.fromPanel && panelSummary(m.text).rest}
            <!-- A panel's message is written for the model; the person sees its first line, the rest on request. -->
            <div class="max-w-[80%] rounded-2xl bg-brand px-4 py-2 text-sm text-paper" data-testid="panel-message">
              <div class="whitespace-pre-wrap">{panelSummary(m.text).first}</div>
              <details class="mt-1 text-xs opacity-80">
                <summary class="cursor-pointer">Details</summary>
                <div class="mt-1 whitespace-pre-wrap">{panelSummary(m.text).rest}</div>
              </details>
            </div>
          {:else}
            <div class="max-w-[80%] rounded-2xl bg-brand px-4 py-2 text-sm whitespace-pre-wrap text-paper">{m.text}</div>
          {/if}
          {#if m.images?.length}
            <img src={`data:${m.images[0].mimeType};base64,${m.images[0].data}`} alt="From the panel" class="max-h-40 rounded-lg border border-prompt-border" />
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
            <p class="text-xs text-brand-light" data-testid="panel-closed">Panel (closed): {m.panel.toolName}</p>
          {:else if m.panel}<ChatPanel panel={m.panel} />{/if}
        </div>
      {:else}
        <p class="text-center text-xs text-brand-light" data-testid="msg-notice">{m.text}</p>
      {/if}
    {/each}
    {#each chat.panelCards as c (c.callId)}
      <div class="max-w-[85%] space-y-2"><ToolCard call={c} /></div>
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

  <footer class="border-t border-prompt-border bg-prompt px-6 py-3">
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
    {#if chat.workMode === 'plan' && !chat.busy && chat.messages.at(-1)?.role === 'assistant' && !chat.blocker}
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
    <div class="flex items-end gap-2">
      <textarea
        bind:value={draft}
        onkeydown={onKey}
        rows="2"
        data-testid="chat-input"
        placeholder="Ask for an edit, or ask what is open..."
        class="min-h-[3rem] flex-1 resize-none rounded-xl border border-prompt-border bg-white px-3 py-2 text-sm"
      ></textarea>
      {#if chat.busy}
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
          disabled={!draft.trim() || !!chat.blocker}
          data-testid="chat-send"
          class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Send</button
        >
      {/if}
    </div>
    {#if chat.balanceText}
      <p class="mt-1 text-[11px] text-brand-light/80" data-testid="chat-balance">{chat.balanceText}</p>
    {/if}
    <p class="mt-1 text-[11px] text-brand-light/80">
      {historyPrefs.keep
        ? 'This chat is saved on this computer.'
        : 'This conversation is not saved and is gone when you close the app.'} {chat.workMode === 'plan'
        ? 'Plan mode: looks and proposes only.'
        : aiSettings.approvals === 'all'
          ? 'Edit mode: tools run without asking.'
          : 'Edit mode: asks before tools that can discard work or use a file.'} Tools: {chat.toolsMode === 'focused'
        ? 'Focused (the core editing tools)'
        : 'All (every tool)'}.
    </p>
  </footer>
</div>

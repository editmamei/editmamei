<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import Conversation from '../lib/chat/Conversation.svelte';
  import ToolCard from '../lib/chat/ToolCard.svelte';
  import type { CardAnswers } from '../lib/chat/approvals';
  import ChatPanel from '../lib/chat/ChatPanel.svelte';
  import CloudPicker from '../lib/chat/CloudPicker.svelte';
  import { chat } from '../lib/chat/chat.svelte';
  import CopyLine from '../lib/chat/CopyLine.svelte';
  import ChatHistory from '../lib/chat/ChatHistory.svelte';
  import { toolTitle } from '../lib/chat/describe';
  import { historyPrefs } from '../lib/chat/history.svelte';
  import { aiSettings, saveAiSettings } from '../lib/chat/settings.svelte';
  import { account, openAccountPage } from '../lib/account.svelte';
  import { queuedText, SIGNED_OUT_TEXT } from '../lib/chat/account-ai';
  import { asksToBuy, creditsLeftText, LOW_CREDITS } from '../lib/chat/credits';
  import NoEditor from '../lib/chat/NoEditor.svelte';
  import SignIn from '../lib/SignIn.svelte';
  import { connectLinkState as link } from '../lib/connect-state.svelte';
  import { engine } from '../lib/engine.svelte';
  import {
    engineErrorSentence,
    LOCAL_MODEL_WAIT_NOTE,
    RECOMMENDED_MODEL,
    THINKING_MODEL_HINT,
    thinkingText
  } from '../lib/guidance';
  import { openSettings } from '../lib/nav.svelte';
  import { edition } from '../lib/edition.svelte';
  import { takeAsk } from '../lib/chat/ask';
  import { draft } from '../lib/chat/draft.svelte';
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
  import { follows } from '../lib/chat/steps';
  import type { ChatMsg } from '../lib/chat/types';

  /** A model that can look at photos and call tools, and worked in our tests. */
  const RECOMMENDED_PULL = `ollama pull ${RECOMMENDED_MODEL}`;
  const OLLAMA_DOWNLOAD = 'https://ollama.com/download';

  /** A path in a reply opens on click; Rust decides what a click may open (files.rs). */
  const openPath = (path: string) => invoke<string>('open_chat_path', { path }).then(() => {});
  /** The answers a tool card that asks first offers. */
  const answers: CardAnswers = {
    decide: (callId, name, answer) => chat.decide(callId, name, answer),
    allowAll: () => chat.allowAllTools(),
    folderToGrant: (name, args) => chat.folderToGrant(name, args)
  };

  /** False while another screen is shown: the chat stays as it is, out of sight (App.svelte). */
  let { visible = true }: { visible?: boolean } = $props();

  let asked = takeAsk();
  draft.add(asked);
  let root: HTMLDivElement;
  let box: HTMLTextAreaElement | undefined = $state();
  let list: HTMLDivElement;

  /** Each time the person comes to the chat. */
  function arrive() {
    const more = takeAsk();
    draft.add(more);
    if (asked || more) box?.focus();
    // A question that came up meanwhile gets the keyboard, as one that comes up in view does.
    else root.querySelector<HTMLElement>('[data-testid="approval-card"]')?.focus();
    asked = '';
    void engine
      .ready()
      .then(() => engine.lookForEditor())
      .catch(() => {});
    void chat.refresh();
  }
  $effect(() => {
    if (!visible) return;
    untrack(arrive);
    return () => {
      choosing = false;
      dragging = false;
    };
  });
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

  let buyError = $state('');
  function buy() {
    buyError = '';
    openAccountPage('credits').catch((e) => (buyError = errorText(e)));
  }

  async function useAnthropicInstead() {
    const hasKey = await chat.useAnthropic();
    if (!hasKey) openSettings('models');
  }

  /** The view keeps up with new messages; false once the person scrolls up to read. */
  let following = true;
  /** Where the view was at the last scroll, to tell a move up from a move down. */
  let lastTop = 0;
  /** The conversation on screen: another one (opened or new) starts at its end. */
  let shown: ChatMsg[] | undefined;

  // Keep the newest message in view while a reply streams in, unless the person scrolled up.
  $effect(() => {
    const last = chat.messages[chat.messages.length - 1];
    void chat.messages.length;
    void (last && 'text' in last ? last.text.length : 0);
    if (chat.messages !== shown) {
      shown = chat.messages;
      following = true;
      lastTop = 0;
    }
    if (following) void tick().then(() => list?.scrollTo({ top: list.scrollHeight }));
  });

  /**
   * A picture gets its height only once it loads, after the move to the end. A view that is above its last known place
   * was moved by the person, and their scroll is not heard yet.
   */
  function onPicture(e: Event) {
    if (e.target instanceof HTMLImageElement && following && list.scrollTop >= lastTop) list.scrollTo({ top: list.scrollHeight });
  }

  /** Why the last file could not be attached; '' when nothing went wrong. */
  let attachError = $state('');
  /** A file is being dragged over the window. */
  let dragging = $state(false);

  const full = () => draft.files.length >= MAX_ATTACHMENTS;
  const fullText = `A message can carry ${MAX_ATTACHMENTS} files at most.`;

  async function addAll(make: (() => Promise<Attachment>)[]) {
    attachError = '';
    draft.reading++;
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
          draft.files.push(a);
        } catch (e) {
          attachError = errorText(e);
        }
      }
    } finally {
      draft.reading--;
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

  /** The cloud photos are open to choose from. */
  let choosing = $state(false);
  /** The photo is on this computer now, so it goes with the message like any other file. */
  function fromCloud(path: string) {
    choosing = false;
    void addAll([() => fromPath(path)]);
    box?.focus();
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
        if (choosing || !visible) dragging = false;
        else if (p.type === 'enter' || p.type === 'over') dragging = true;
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

  /** Empties the box and returns what it held. Sending moves the view back to the end, to follow the reply. */
  function takeDraft() {
    following = true;
    attachError = '';
    return draft.take();
  }

  /** Sends the box, or queues it while the assistant is working. */
  async function submit() {
    if ((!draft.text.trim() && !draft.files.length) || draft.reading) return;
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
    if ((!draft.text.trim() && !draft.files.length) || draft.reading) return;
    const { text, files } = takeDraft();
    const id = chat.enqueue(text, files);
    if (id !== null) chat.steer(id);
  }

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      // A key that is held down, also from the button that led here, sends nothing.
      if (!e.repeat) void submit();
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
      draft.text = s.text;
    }
  }
</script>

<!-- Edge to edge in the page's padding; at the top only when no notice is above it. Out of sight it keeps its size (not
     display: none), so a panel in it is not drawn anew and the conversation stays where it was read. -->
<div
  bind:this={root}
  class="-mx-8 -mb-8 flex min-h-80 flex-1 flex-col first:-mt-8"
  class:invisible={!visible}
  class:absolute={!visible}
  class:inset-x-8={!visible}
  class:top-0={!visible}
  class:bottom-8={!visible}
  inert={!visible}
  data-testid="chat"
>
  <!-- Narrow: the title with Chats and New chat on one row, the model and modes below. Wide: one row, as before. -->
  <header class="@container border-b border-prompt-border bg-prompt px-6 py-3">
    <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
    <h1 class="text-xl font-bold tracking-tight">Chat</h1>
    <div class="ml-auto flex items-center gap-2 text-sm @min-[56rem]:order-last @min-[56rem]:ml-0" data-testid="chat-session-actions">
      <!-- Its drawer listens to the whole window, so it goes with the screen. -->
      {#if visible}<ChatHistory />{/if}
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
              {#each chat.choices.filter((c) => c.provider === e.value) as c (c.value)}<option value={c.value} title={c.model}>{c.label}</option>{/each}
            </optgroup>
          {/if}
        {/each}
      </select>
      {#if !chat.choiceValid && !chat.listMissing}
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
    </div>
    </div>
  </header>
  {#if aiSettings.provider === 'ollama' && chat.thinking && !chat.ollamaError}
    <p class="border-b border-prompt-border bg-sage px-6 py-2 text-xs text-brand" data-testid="chat-thinking-hint">{THINKING_MODEL_HINT}</p>
  {/if}

  <!-- No scroll anchoring: the view moves only when the person scrolls or the chat follows, so follows() reads a move up
       as the person's. -->
  <div
    bind:this={list}
    onscroll={() => {
      following = follows(lastTop, list, following);
      lastTop = list.scrollTop;
    }}
    onloadcapture={onPicture}
    class="min-h-0 flex-1 overflow-y-auto px-6 py-4 [overflow-anchor:none]"
    data-testid="chat-messages"
  >
    <!-- One readable column on a wide window; the scroll bar stays at the window's edge. -->
    <div class="mx-auto w-full max-w-4xl space-y-3" data-testid="chat-column">
    {#if !chat.messages.length}
      {#if engine.missingEditor}
        <section class="mx-auto mt-6 max-w-xl rounded-xl border border-prompt-border bg-prompt p-6" data-testid="chat-no-editor">
          <h2 class="mb-2 text-lg font-bold tracking-tight">The chat needs a photo editor</h2>
          <NoEditor missing={engine.missingEditor} />
        </section>
      {:else if chat.needsSignIn}
        <section class="mx-auto mt-6 max-w-xl rounded-xl border border-prompt-border bg-prompt p-6" data-testid="chat-sign-in">
          <h2 class="text-lg font-bold tracking-tight">Sign in to start</h2>
          <p class="mt-2 mb-4 text-sm text-brand-light">
            Your Editmamei account comes with Editmamei AI, so there is no key to paste. New accounts come with free credits.
            Your photos are edited here, in {engine.editor}; the AI sees previews of them.
          </p>
          <SignIn />
          <p class="mt-4 border-t border-prompt-border pt-3 text-xs text-brand-light">
            Rather not? Use your own API key, or Ollama running on this computer.
            <button type="button" onclick={() => openSettings('models')} data-testid="chat-own-key" class="font-semibold text-brand underline">Add an AI provider</button>
          </p>
          <p class="mt-2 text-xs text-brand-light" data-testid="chat-subscription-hint">
            Have a Claude subscription? Use Claude Desktop or Claude Code with Editmamei: Settings → AI apps.
          </p>
        </section>
      {:else if chat.blocker && !chat.checking}
        <section class="mx-auto mt-6 max-w-xl rounded-xl border border-prompt-border bg-prompt p-6" data-testid="chat-empty">
          <h2 class="text-lg font-bold tracking-tight">Choose an AI model</h2>
          <p class="mt-2 text-sm text-brand-light">
            This chat works with an AI model you choose: Editmamei AI on your Editmamei account, Ollama running on this
            computer, or your own API key from Anthropic, OpenAI, Google Gemini, OpenRouter or another provider that speaks the OpenAI API.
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

    <!-- A new or opened chat is a new messages array: a fresh view, so rows opened in the last chat don't carry over. -->
    {#key chat.messages}
      <Conversation messages={chat.messages} running={chat.busy} doc={chat.lastOpenedName} editor={engine.editor} {answers} {openPath}>
        {#snippet underTool(m)}
          {#if m.panel && m.panelClosed}
            <p class="text-xs text-brand-light" data-testid="panel-closed">Panel (closed): {toolTitle(m.panel.toolName)}</p>
          {:else if m.panel}<ChatPanel panel={m.panel} />{/if}
        {/snippet}
        {#snippet afterNotice(n, last)}
          {#if last && asksToBuy(n.text)}
            <button type="button" onclick={buy} data-testid="notice-buy" class="mt-2 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light">Buy credits</button>
            {#if buyError}<p class="mt-1 text-terracotta-ink">{buyError}</p>{/if}
          {:else if last && n.text === SIGNED_OUT_TEXT && !link.linked}
            <div class="mt-2 text-left"><SignIn /></div>
          {/if}
        {/snippet}
      </Conversation>
    {/key}
    {#each chat.panelCards as c (c.callId)}
      <div class="max-w-[85%] space-y-2"><ToolCard call={c} doc={chat.lastOpenedName} editor={engine.editor} {answers} /></div>
    {/each}
    {#each chat.pending as q (q.id)}
      <div class="flex flex-col items-end gap-1" data-testid="msg-queued">
        <div class="max-w-[80%] rounded-2xl border border-dashed border-brand-light bg-white px-4 py-2 text-sm whitespace-pre-wrap text-brand opacity-60">
          {q.text}{#if q.attachments.length}<span class="ml-1 text-xs">(+{q.attachments.length} {q.attachments.length === 1 ? 'file' : 'files'})</span>{/if}
        </div>
        <div class="flex items-center gap-3 text-[11px] text-brand-light">
          <span>{q.held ? 'Held after a sign-in or sign-out: send it yourself' : chat.busy ? 'Queued: sends when the assistant finishes' : 'Queued'}</span>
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
        <div>{chat.sharing !== null ? queuedText(chat.sharing) : thinkingText(elapsed)}</div>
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
    {#if chat.messages.length && engine.missingEditor}
      <div class="mb-2" data-testid="chat-no-editor-inline"><NoEditor missing={engine.missingEditor} /></div>
    {:else if chat.messages.length && chat.blocker}
      <p class="mb-2 text-xs text-terracotta-ink" data-testid="chat-blocker-inline">{chat.blocker}</p>
    {/if}
    {#if draft.files.length}
      <div class="mb-2 flex flex-wrap gap-1" data-testid="chat-attached">
        {#each draft.files as a (a.id)}
          <span class="flex items-center gap-1 rounded-full border border-prompt-border bg-white py-0.5 pr-1 pl-2 text-xs" title={a.path ?? a.name}>
            {a.kind === 'image' ? 'Photo' : a.kind === 'text' ? 'Text' : a.kind === 'document' ? 'Document' : 'File'}: {a.name}
            <button
              type="button"
              aria-label={`Remove ${a.name}`}
              data-testid="chat-attached-remove"
              onclick={() => (draft.files = draft.files.filter((x) => x.id !== a.id))}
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
        disabled={draft.files.length >= MAX_ATTACHMENTS}
        aria-label="Attach files"
        title="Attach files: photos, PDFs, documents, text, or files your editor opens (PSD, TIFF, raw). You can also drag them onto the chat."
        data-testid="chat-attach"
        class="rounded-lg border border-prompt-border bg-white p-2 text-brand hover:bg-sage disabled:opacity-40"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
          ><path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" /></svg
        >
      </button>
      <button
        type="button"
        onclick={() => (choosing = true)}
        disabled={draft.files.length >= MAX_ATTACHMENTS}
        aria-label="Add a cloud photo"
        title="Add a photo from your cloud photos"
        data-testid="chat-cloud"
        class="rounded-lg border border-prompt-border bg-white p-2 text-brand hover:bg-sage disabled:opacity-40"
      >
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
          ><path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 10.6a4 4 0 0 1-.5 7.9z" /></svg
        >
      </button>
      <textarea
        bind:this={box}
        bind:value={draft.text}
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
        {#if draft.text.trim() || draft.files.length}
          <button
            type="button"
            onclick={() => void submit()}
            disabled={draft.reading > 0}
            data-testid="chat-queue"
            title="Send this when the assistant finishes (Enter)"
            class="rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-40">Queue</button
          >
          <button
            type="button"
            onclick={steerNow}
            disabled={draft.reading > 0}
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
          disabled={(!draft.text.trim() && !draft.files.length) || draft.reading > 0 || !!chat.blocker}
          data-testid="chat-send"
          class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Send</button
        >
      {/if}
    </div>
    {#if chat.usingAccount && account.left !== null && account.left < LOW_CREDITS}
      <p class="mt-1 text-[11px] text-terracotta-ink" data-testid="chat-low-credits">
        {creditsLeftText(account.left)}.
        <button type="button" onclick={buy} class="font-semibold underline">Buy credits</button>
        {#if buyError}{buyError}{/if}
      </p>
    {/if}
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
          ? 'Edit mode: tools run without asking, except to use a file outside your working folder, replace a file, change a raw photo\'s settings file, spend Adobe credits or add to your cloud photos.'
          : 'Edit mode: asks before tools that can discard work or use a file.'}
    </p>
    </div>
  </footer>
</div>

{#if choosing && visible}<CloudPicker onpick={fromCloud} onclose={() => (choosing = false)} />{/if}

<script lang="ts">
  import { errorText } from '../errors';
  // Settings > AI providers: where the chat's models come from. Each provider is a card with one key; the models ticked
  // under it are the choices in the chat's model menu. Every add or edit form follows the same rules (providerForm.ts):
  // Save needs a key where one is needed and at least one model, and closes the form; Cancel or Escape leaves nothing
  // behind, even when a key was stored to show the models.
  import { onDestroy, onMount, tick } from 'svelte';
  import { chat } from './chat.svelte';
  import { aiSettings, saveAiSettings } from './settings.svelte';
  import { ANTHROPIC_MODEL_SUGGESTIONS } from './anthropic';
  import { anthropicKeyClear, anthropicKeySet, anthropicModels } from './anthropic-tauri';
  import { RECOMMENDED_MODEL, keychainName } from '../guidance';
  import ProviderEditor from './ProviderEditor.svelte';
  import ModelChecklist from './ModelChecklist.svelte';
  import { PROVIDER_PRESETS, balanceLabel, isEditmameiAiBase, isLocalBase, type ModelListing, type ProviderModel } from './openai';
  import { providerRemove } from './openai-tauri';
  import { ollamaShow } from './ollama';
  import { openAiPrivacyPage, openPrivacyPage } from '../telemetry';
  import { modelLabel, type ModelEntry } from './models';
  import { canListModels, destinationNote, saveBlocker } from './providerForm';
  import { kindState, kindsInOrder, type KindId } from './kinds';
  import { nav } from '../nav.svelte';
  import { connectLinkState as link } from '../connect-state.svelte';
  import { signIn } from '../sign-in';
  import { invoke } from '@tauri-apps/api/core';

  /** On Linux, the file keys were saved to because the system keychain refused them; null when none are there. */
  let keysFile = $state<string | null>(null);
  $effect(() => {
    // Asked again whenever a key may have been saved or removed: the providers list or the Anthropic key changed.
    void chat.entries;
    void chat.keySet;
    invoke<string | null>('keys_in_file')
      .then((p) => (keysFile = p ?? null))
      .catch(() => (keysFile = null));
  });

  type Mode = 'idle' | 'pick' | 'ollama' | 'anthropic' | 'provider';
  let mode = $state<Mode>('idle');
  let area = $state<HTMLElement>();
  let addButton = $state<HTMLButtonElement>();

  /** A provider stored while it is being added (to show its models), hidden from the cards until Save. */
  let pendingValue = $state<string | null>(null);
  const shown = $derived(chat.entries.filter((e) => e.value !== pendingValue));

  /** Back to the list, with the keyboard on "Add an AI provider". */
  function toIdle() {
    mode = 'idle';
    editing = null;
    pendingValue = null;
    void tick().then(() => addButton?.focus());
  }

  const kindContext = $derived({ signedIn: link.linked, ollamaAdded: aiSettings.ollamaAdded, anthropicKey: chat.keySet });
  const kinds = $derived(kindsInOrder(kindContext));

  // Anthropic form
  let keyInput = $state('');
  let replacing = $state(false);
  let keyNote = $state('');
  let keyError = $state('');
  let busy = $state(false);

  // Anthropic form: the models ticked, kept until Save; the list comes from Anthropic once the key is stored.
  let anthropicDraft = $state<string[]>([]);
  let anthropicListings = $state<ModelListing[]>([]);
  let listNote = $state('');
  /** The key was stored by this form, only to show the models: Cancel removes it again. */
  let anthropicProvisional = false;
  const anthropicCheck = $derived({ keyRequired: true, keyTyped: !!keyInput.trim(), keySaved: chat.keySet });
  const anthropicBlocker = $derived(saveBlocker({ ...anthropicCheck, models: anthropicDraft.length }));

  // Ollama form: edits are kept here until Save, so Cancel leaves the saved setting alone.
  let urlDraft = $state('');
  let ollamaDraft = $state<string[]>([]);
  /** What Ollama says about each installed model, read when the form opens. */
  let ollamaDetails = $state<Record<string, ModelListing['info']>>({});
  let ctxText = $state('');
  let remoteDraft = $state(false);
  let testing = $state(false);
  /** The saved address before "Show available models" tried the typed one: Cancel puts it back. */
  let ollamaBefore: { url: string; remote: boolean } | null = null;
  const ollamaBlocker = $derived(saveBlocker({ keyRequired: false, keyTyped: false, keySaved: false, models: ollamaDraft.length }));

  // Saved-provider form
  let editing = $state<{ id?: string; name: string; base_url: string; models: ProviderModel[] } | null>(null);
  let suggested = $state<ModelListing[]>([]);
  let editorKey = $state(0);
  let editor = $state<{ cancel: () => Promise<void>; back: () => Promise<void> }>();
  let removeError = $state('');
  /** The card whose Remove is waiting for a yes, and the Anthropic key's Remove. */
  let confirmRemove = $state<string | null>(null);
  let confirmKeyClear = $state(false);

  onMount(() => void chat.refresh());

  function reveal() {
    void tick().then(() => area?.scrollIntoView({ block: 'nearest' }));
  }

  function openOllama() {
    urlDraft = aiSettings.ollamaUrl;
    // Adding: nothing is ticked until the person picks (the recommended model is named under the list).
    ollamaDraft = aiSettings.ollamaAdded ? [...aiSettings.ollamaChosen] : [];
    ctxText = String(aiSettings.numCtx);
    remoteDraft = aiSettings.allowRemote;
    ollamaBefore = null;
    mode = 'ollama';
    reveal();
    void readOllamaDetails();
  }

  /** Reads what Ollama says about each installed model (tools, photos, thinking, context). A failure shows nothing. */
  let detailsSeq = 0;
  async function readOllamaDetails() {
    const seq = ++detailsSeq;
    const next: Record<string, ModelListing['info']> = {};
    await Promise.all(
      chat.ollamaModels.slice(0, 100).map(async (m) => {
        try {
          const d = await ollamaShow(aiSettings.ollamaUrl, m.name);
          next[m.name] = {
            tools: d.capabilities.includes('tools'),
            images: d.capabilities.includes('vision'),
            ...(d.capabilities.includes('thinking') ? { reasoning: true } : {}),
            ...(d.context_length ? { context_window: d.context_length } : {})
          };
        } catch {
          // nothing to show for this one
        }
      })
    );
    if (seq === detailsSeq) ollamaDetails = next;
  }

  const ollamaListings = $derived<ModelListing[]>(chat.ollamaModels.map((m) => ({ id: m.name, info: ollamaDetails[m.name] ?? {} })));

  function openAnthropic() {
    keyInput = '';
    replacing = false;
    confirmKeyClear = false;
    keyNote = '';
    keyError = '';
    // Adding: nothing is ticked until the person picks. Editing: the models switched on now.
    anthropicDraft = chat.keySet ? [...aiSettings.anthropicChosen] : [];
    anthropicListings = ANTHROPIC_MODEL_SUGGESTIONS.map((id) => ({ id, info: {} }));
    listNote = '';
    anthropicProvisional = false;
    mode = 'anthropic';
    reveal();
    if (chat.keySet) void findAnthropicModels();
  }

  /** Shows Anthropic's models: a typed key is stored first (and removed again on Cancel if it was the first one). */
  async function listAnthropicModels() {
    if (!canListModels(anthropicCheck)) return;
    busy = true;
    keyError = '';
    // A first key is stored to ask for the list; a replacement waits for Save (the saved key lists the models).
    if (keyInput.trim() && !chat.keySet) {
      try {
        await anthropicKeySet(keyInput);
        keyInput = ''; // the key is not kept in the page once it is stored
        anthropicProvisional = true;
        pendingValue = 'anthropic';
        await chat.refresh();
      } catch (e) {
        keyError = errorText(e);
        busy = false;
        return;
      }
    }
    await findAnthropicModels();
    busy = false;
  }

  /** Anthropic's list of models for the saved key; on a failure the short built-in list stays. */
  async function findAnthropicModels() {
    listNote = 'Looking for models...';
    try {
      const found = await anthropicModels();
      if (found.length) anthropicListings = found;
      listNote = `${found.length} model${found.length === 1 ? '' : 's'} found.`;
    } catch (e) {
      listNote = `${errorText(e)} You can still add a model by its name.`;
    }
  }

  const tick1 = (list: string[], id: string, on: boolean) => (on ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id));

  function openEditor(d: NonNullable<typeof editing>, offer: ModelListing[] = []) {
    editing = d;
    suggested = offer;
    editorKey++;
    mode = 'provider';
    reveal();
  }

  function pickKind(id: KindId) {
    // Only a provider that can be added opens a form: never one that is there already.
    if (kindState(id, kindContext) !== 'open') return;
    if (id === 'editmamei-ai') {
      // No form: signing in is all it takes. The Account page shows how that goes.
      nav.current = 'account';
      void signIn();
    } else if (id === 'ollama') openOllama();
    else if (id === 'anthropic') openAnthropic();
    else if (id === 'other') openEditor({ name: '', base_url: '', models: [] });
    else {
      const p = PROVIDER_PRESETS.find((x) => x.id === id);
      // A service's known model is offered, not ticked: the person picks.
      if (p) openEditor({ name: p.name, base_url: p.baseUrl, models: [] }, p.model ? [{ id: p.model, info: p.sendsImages === undefined ? {} : { images: p.sendsImages } }] : []);
    }
  }

  function edit(e: ModelEntry) {
    if (e.kind === 'ollama') openOllama();
    else if (e.kind === 'anthropic') openAnthropic();
    else {
      const p = chat.providers.find((x) => x.id === e.id);
      if (p) openEditor({ id: p.id, name: p.name, base_url: p.base_url, models: p.models });
    }
  }

  async function saveKey() {
    if (anthropicBlocker) return;
    busy = true;
    keyError = '';
    keyNote = '';
    try {
      if (keyInput.trim()) await anthropicKeySet(keyInput);
      keyInput = ''; // the key is not kept in the page once it is stored
      aiSettings.anthropicChosen = [...anthropicDraft];
      if (!anthropicDraft.includes(aiSettings.anthropicModel)) aiSettings.anthropicModel = anthropicDraft[0];
      saveAiSettings();
      anthropicProvisional = false;
      await chat.chooseIfNone('anthropic');
      busy = false;
      toIdle();
      return;
    } catch (e) {
      keyError = errorText(e);
    }
    busy = false;
  }

  /** Undoes what an unsaved form stored to show the models: a first Anthropic key, or the Ollama address tried. */
  async function discardDraft() {
    const key = anthropicProvisional;
    const before = ollamaBefore;
    anthropicProvisional = false;
    ollamaBefore = null;
    if (key) await anthropicKeyClear().catch(() => {});
    if (before) {
      aiSettings.ollamaUrl = before.url;
      aiSettings.allowRemote = before.remote;
    }
    if (key || before) await chat.refresh();
  }

  /** Closes whichever form is open without saving it. */
  async function cancelForm() {
    if (busy) return;
    if (mode === 'provider' && editor) return editor.cancel();
    busy = true;
    await discardDraft();
    busy = false;
    toIdle();
  }

  // Leaving the page with a form open is a Cancel (the provider editor cleans up after itself the same way).
  onDestroy(() => void discardDraft());

  /** Escape backs out one step: a Remove question, then the open form or list. */
  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // Escape in a search box with text clears the search first.
    const t = e.target as HTMLInputElement | null;
    if (t?.type === 'search' && t.value) return;
    if (confirmRemove) {
      e.preventDefault();
      const card = confirmRemove;
      confirmRemove = null;
      void tick().then(() => document.querySelector<HTMLElement>(`[data-card="${CSS.escape(card)}"] [data-testid="ai-model-remove"]`)?.focus());
      return;
    }
    if (confirmKeyClear) {
      e.preventDefault();
      confirmKeyClear = false;
      return;
    }
    if (mode === 'idle') return;
    e.preventDefault();
    if (mode === 'provider' && editor) void editor.back();
    else void cancelForm();
  }

  async function clearKey() {
    confirmKeyClear = false;
    busy = true;
    keyError = '';
    keyNote = '';
    try {
      await anthropicKeyClear();
      replacing = false;
      await chat.refresh();
      if (mode === 'anthropic') toIdle();
    } catch (e) {
      keyError = errorText(e);
    }
    busy = false;
  }

  /** Shows the models Ollama has at the address typed (kept only if the form is saved). */
  async function listOllamaModels() {
    ollamaBefore ??= { url: aiSettings.ollamaUrl, remote: aiSettings.allowRemote };
    aiSettings.ollamaUrl = urlDraft;
    aiSettings.allowRemote = remoteDraft;
    testing = true;
    await chat.refresh();
    testing = false;
    if (!chat.ollamaError) void readOllamaDetails();
  }

  async function saveOllama() {
    if (ollamaBlocker) return;
    const n = Number(ctxText);
    if (Number.isFinite(n) && n >= 2048 && n <= 262144) aiSettings.numCtx = Math.round(n);
    else ctxText = String(aiSettings.numCtx);
    aiSettings.ollamaUrl = urlDraft;
    aiSettings.ollamaChosen = [...ollamaDraft];
    if (!ollamaDraft.includes(aiSettings.ollamaModel) && ollamaDraft.length) aiSettings.ollamaModel = ollamaDraft[0];
    aiSettings.allowRemote = remoteDraft;
    aiSettings.ollamaAdded = true;
    saveAiSettings();
    ollamaBefore = null;
    testing = true;
    await chat.chooseIfNone('ollama');
    saveAiSettings();
    testing = false;
    if (!chat.ollamaError) toIdle();
  }

  async function removeModel(e: ModelEntry) {
    confirmRemove = null;
    removeError = '';
    if (e.kind === 'anthropic') {
      await clearKey();
    } else if (e.kind === 'ollama') {
      aiSettings.ollamaAdded = false;
      saveAiSettings();
      if (mode === 'ollama') toIdle();
      await chat.refresh();
    } else if (e.id) {
      try {
        await providerRemove(e.id);
        if (editing?.id === e.id) toIdle();
        await chat.refresh();
      } catch (err) {
        removeError = errorText(err);
      }
    }
  }

  /** What removing a card does, in one question. */
  function removeQuestion(e: ModelEntry): string {
    if (e.kind === 'ollama') return 'Remove Ollama from the chat? Your models stay in Ollama.';
    const key = e.kind === 'anthropic' || e.status === 'Key saved';
    return `Remove ${e.name}?${key ? ' Its key is deleted from this computer.' : ''}`;
  }

  const formTitle = $derived(
    mode === 'ollama'
      ? aiSettings.ollamaAdded ? 'Edit Ollama' : 'Add Ollama'
      : mode === 'anthropic'
        ? chat.keySet ? 'Edit Anthropic' : 'Add Anthropic'
        : editing?.id ? `Edit ${editing.name}` : `Add ${editing?.name || 'a provider'}`
  );

  const field = 'mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal';
  const smallButton = 'rounded-lg border border-prompt-border bg-cream px-3 py-1 text-xs font-semibold hover:bg-sage';
</script>

<svelte:window onkeydown={onKey} />

<h2 class="text-xl font-bold tracking-tight">AI providers</h2>
<p class="mt-1 text-sm text-brand-light">
  The Chat screen works with a model you choose. Sign in to your Editmamei account and Editmamei AI is there, or add a
  provider with your own key and tick the models you want in the chat's model menu. Your conversation goes only to the
  model you choose.
</p>
<button
  type="button"
  data-testid="chat-privacy-link"
  onclick={() => void openPrivacyPage('chat').catch(() => {})}
  class="mt-1 text-xs font-medium text-brand underline hover:text-brand-light">What the chat sends: the privacy policy</button
>

<div class="mt-4" data-testid="ai-models">
  {#if !chat.ollamaLoaded}
    <p class="text-sm text-brand-light" role="status">Looking for your AI providers...</p>
  {:else}
    {#if shown.length}
      <div class="flex items-center gap-3">
        <label for="ai-chat-uses" class="text-sm font-semibold">Chat uses:</label>
        <select
          id="ai-chat-uses"
          data-testid="ai-chat-uses"
          value={chat.choiceValid ? chat.choice : ''}
          onchange={(e) => void chat.choose(e.currentTarget.value)}
          class="min-w-0 max-w-full rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
        >
          {#if !chat.choiceValid}<option value="" disabled>Choose a model</option>{/if}
          {#each shown as e (e.value)}
            {#if e.models.length}
              <optgroup label={e.name}>
                {#each chat.choices.filter((c) => c.provider === e.value) as c (c.value)}<option value={c.value} title={c.model}>{c.label}</option>{/each}
              </optgroup>
            {/if}
          {/each}
        </select>
      </div>
      <ul class="mt-3 space-y-3">
        {#each shown as e (e.value)}
          <li class="flex flex-wrap items-center gap-3 rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="ai-model-card" data-kind={e.kind} data-card={e.value}>
            <div class="min-w-0 flex-1">
              <div class="text-sm font-semibold">{e.name}</div>
              <div class="truncate text-xs text-brand-light" title={e.models.join(', ')} data-testid="ai-model-names">
                {e.models.length ? e.models.map((m) => modelLabel(m, e.labels?.[m])).join(', ') : e.kind === 'editmamei' ? 'No models' : 'No models switched on'}
              </div>
              <div class="mt-0.5 text-xs {e.ok ? 'font-semibold text-brand' : 'text-terracotta-ink'}" data-testid="ai-model-status">{e.status}</div>
              {#if e.id && chat.balances[e.id] !== undefined}
                <div class="mt-0.5 text-xs text-brand-light" data-testid="ai-model-balance">{balanceLabel(chat.balances[e.id])}</div>
              {/if}
              {#if e.kind === 'editmamei' || (e.id && chat.providers.some((p) => p.id === e.id && isEditmameiAiBase(p.base_url)))}
                <button
                  type="button"
                  onclick={() => void openAiPrivacyPage().catch(() => {})}
                  data-testid="ai-model-privacy"
                  class="mt-0.5 text-xs font-semibold text-brand underline">Editmamei AI privacy policy</button>
              {/if}
            </div>
            {#if e.kind === 'editmamei'}
              <button type="button" onclick={() => (nav.current = 'account')} data-testid="ai-model-account" class={smallButton}>Your account</button>
            {:else if confirmRemove === e.value}
              <div class="flex w-full flex-wrap items-center gap-2 rounded-lg border border-ochre bg-cream px-3 py-2 text-xs" role="group" aria-label="Remove {e.name}" data-testid="ai-model-remove-confirm">
                <span class="min-w-0 flex-1">{removeQuestion(e)}</span>
                <button type="button" onclick={() => void removeModel(e)} disabled={busy} data-testid="ai-model-remove-yes" class="rounded-lg bg-terracotta-ink px-3 py-1 text-xs font-semibold text-white disabled:opacity-50">Remove</button>
                <button type="button" onclick={() => (confirmRemove = null)} data-testid="ai-model-remove-no" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage">Keep it</button>
              </div>
            {:else}
              <button type="button" onclick={() => edit(e)} data-testid="ai-model-edit" class={smallButton}>Edit</button>
              <button
                type="button"
                onclick={() => {
                  confirmRemove = e.value;
                  void tick().then(() => document.querySelector<HTMLElement>('[data-testid="ai-model-remove-no"]')?.focus());
                }}
                disabled={busy}
                data-testid="ai-model-remove"
                class={smallButton}>Remove</button
              >
            {/if}
          </li>
        {/each}
      </ul>
      {#if removeError}<p class="mt-2 text-xs text-terracotta-ink">{removeError}</p>{/if}
    {/if}
    {#if keysFile}
      <p class="mt-3 rounded-lg border border-ochre bg-prompt px-4 py-3 text-xs" role="status" data-testid="ai-keys-in-file">
        Your system keychain was locked or not available, so your keys are saved in a file only your account can read:
        <span class="font-mono break-all">{keysFile}</span>. To move them into the keychain, unlock it and save each key
        again.
      </p>
    {/if}

    <div bind:this={area} class={shown.length ? 'mt-3' : ''}>
      {#if mode === 'idle'}
        <button
          type="button"
          bind:this={addButton}
          onclick={() => {
            mode = 'pick';
            reveal();
          }}
          data-testid="ai-add-model"
          class="flex w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-prompt-border text-brand hover:bg-sage {shown.length ? 'px-6 py-6' : 'px-6 py-14'}"
        >
          <span class="text-4xl leading-none" aria-hidden="true">+</span>
          <span class="mt-2 text-sm font-semibold">Add an AI provider</span>
        </button>
      {:else if mode === 'pick'}
        <div class="rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="ai-add-model-list">
          <div class="text-sm font-semibold">Choose a provider</div>
          <div class="mt-3 grid gap-2 sm:grid-cols-2">
            {#each kinds as k (k.id)}
              <button
                type="button"
                disabled={k.state !== 'open'}
                onclick={() => pickKind(k.id)}
                data-testid="ai-add-model-{k.id}"
                data-state={k.state}
                class="rounded-lg border border-prompt-border bg-cream px-4 py-2.5 text-left hover:bg-sage disabled:cursor-default disabled:opacity-50 disabled:hover:bg-cream"
              >
                <span class="block text-sm font-semibold">{k.label}</span>
                <span class="block text-xs text-brand-light">{k.hint}</span>
              </button>
            {/each}
          </div>
          <button type="button" onclick={() => toIdle()} data-testid="ai-add-model-cancel" class="mt-3 rounded-lg border border-prompt-border bg-white px-4 py-2 text-sm font-semibold hover:bg-sage">Cancel</button>
        </div>
      {:else}
        <div class="rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="ai-model-form">
          <div class="text-sm font-semibold">{formTitle}</div>
          {#if mode === 'ollama'}
            <div class="text-xs text-brand-light">
              Ollama runs models on this computer. Only this computer's address is accepted unless you allow another computer.
            </div>
            <div class="mt-3 grid gap-3 sm:grid-cols-2">
              <label class="text-xs font-semibold">
                Address
                <input type="text" bind:value={urlDraft} spellcheck="false" data-testid="ai-ollama-url" class={field} />
              </label>
              <label class="text-xs font-semibold">
                Conversation memory
                <input type="number" min="2048" step="1024" bind:value={ctxText} data-testid="ai-ollama-ctx" aria-describedby="ctx-hint" class={field} />
                <span id="ctx-hint" class="mt-1 block text-xs font-normal text-brand-light">
                  How much of the conversation the model can keep in mind. A bigger number remembers more but uses more memory and
                  is slower.
                </span>
              </label>
              <label class="flex items-center gap-2 self-end pb-1.5 text-xs font-semibold">
                <input type="checkbox" bind:checked={remoteDraft} data-testid="ai-ollama-remote" />
                Allow another computer
              </label>
            </div>
            <div class="mt-3 text-xs font-semibold">
              <div class="flex flex-wrap items-center gap-2">
                <span>Models</span>
                <button type="button" onclick={() => void listOllamaModels()} disabled={testing || !urlDraft.trim()} data-testid="ai-ollama-find" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Show available models</button>
                <span class="font-normal {chat.ollamaError ? 'text-terracotta-ink' : 'text-brand-light'}" data-testid="ai-ollama-status">
                  {#if testing}Looking for models...{:else if chat.ollamaError}{chat.ollamaError}{:else if chat.ollamaLoaded}{chat.ollamaModels.length} model{chat.ollamaModels.length === 1 ? '' : 's'} found{/if}
                </span>
              </div>
              <ModelChecklist
                testid="ai-ollama-models"
                listings={ollamaListings}
                chosen={ollamaDraft}
                ontoggle={(id, on) => (ollamaDraft = tick1(ollamaDraft, id, on))}
              />
              {#if !ollamaDraft.length && chat.ollamaModels.some((m) => m.name === RECOMMENDED_MODEL)}
                <p class="mt-1 text-xs font-normal text-brand-light" data-testid="ai-ollama-recommended">
                  Not sure? {modelLabel(RECOMMENDED_MODEL)} works well with the editing tools.
                </p>
              {/if}
            </div>
            <p class="mt-3 text-xs text-brand-light" data-testid="ai-ollama-destination">
              {remoteDraft && !isLocalBase(urlDraft) ? destinationNote(urlDraft) : destinationNote('http://127.0.0.1')}
            </p>
            <div class="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onclick={saveOllama}
                disabled={testing || !!ollamaBlocker}
                data-testid="ai-ollama-apply"
                class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
              >
                {testing ? 'Checking...' : 'Save'}
              </button>
              <button type="button" onclick={() => void cancelForm()} disabled={testing} data-testid="ai-form-cancel" class="rounded-lg border border-prompt-border bg-white px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-40">Cancel</button>
              {#if ollamaBlocker}<span class="text-xs text-brand-light" data-testid="ai-save-blocker">{ollamaBlocker}</span>{/if}
            </div>
          {:else if mode === 'anthropic'}
            <div data-testid="ai-anthropic">
              <div class="text-xs text-brand-light">
                Your own API key, stored in {keychainName()}. This app never shows it again. Chats are billed to your
                Anthropic account.
              </div>
              <div class="mt-3 text-xs font-semibold">
                API key
                {#if chat.keySet && !replacing}
                  <div class="mt-1 flex items-center gap-2 font-normal" data-testid="ai-key-status">
                    <span class="font-semibold text-brand">Key saved</span>
                    <button type="button" onclick={() => (replacing = true)} data-testid="ai-key-replace" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage">Replace</button>
                    <button type="button" onclick={() => (confirmKeyClear = true)} disabled={busy || confirmKeyClear} data-testid="ai-key-clear" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Remove</button>
                  </div>
                  {#if confirmKeyClear}
                    <div class="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-ochre bg-cream px-3 py-2 font-normal" data-testid="ai-key-clear-confirm">
                      <span class="min-w-0 flex-1">Remove the key? Anthropic stays here, but the chat can't use it until you add a key again.</span>
                      <button type="button" onclick={clearKey} disabled={busy} data-testid="ai-key-clear-yes" class="rounded-lg bg-terracotta-ink px-3 py-1 text-xs font-semibold text-white disabled:opacity-50">Remove key</button>
                      <button type="button" onclick={() => (confirmKeyClear = false)} data-testid="ai-key-clear-no" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage">Keep it</button>
                    </div>
                  {/if}
                {:else}
                  <input
                    type="password"
                    autocomplete="off"
                    spellcheck="false"
                    placeholder="Paste your API key"
                    bind:value={keyInput}
                    data-testid="ai-key-input"
                    class={field}
                  />
                {/if}
              </div>
              <div class="mt-3 text-xs font-semibold">
                <div class="flex flex-wrap items-center gap-2">
                  <span>Models</span>
                  <button type="button" onclick={() => void listAnthropicModels()} disabled={busy || !canListModels(anthropicCheck)} data-testid="ai-anthropic-find" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Show available models</button>
                  {#if listNote}<span class="font-normal text-brand-light" data-testid="ai-anthropic-list-note">{listNote}</span>
                  {:else if !canListModels(anthropicCheck)}<span class="font-normal text-brand-light">Paste your API key, then show the models it offers.</span>{/if}
                </div>
                <ModelChecklist
                  testid="ai-anthropic-models"
                  listings={anthropicListings}
                  chosen={anthropicDraft}
                  ontoggle={(id, on) => (anthropicDraft = tick1(anthropicDraft, id, on))}
                />
              </div>
              <p class="mt-3 text-xs text-brand-light" data-testid="ai-anthropic-destination">
                {destinationNote('https://api.anthropic.com', 'Anthropic')}
              </p>
              <div class="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onclick={saveKey}
                  disabled={busy || !!anthropicBlocker}
                  data-testid="ai-key-save"
                  class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Save</button
                >
                <button type="button" onclick={() => void cancelForm()} disabled={busy} data-testid="ai-form-cancel" class="rounded-lg border border-prompt-border bg-white px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-40">Cancel</button>
                <span class="text-xs" role="status">
                  {#if keyError}<span class="text-terracotta-ink">{keyError}</span>
                  {:else if keyNote}<span class="text-brand-light">{keyNote}</span>
                  {:else if anthropicBlocker}<span class="text-brand-light" data-testid="ai-save-blocker">{anthropicBlocker}</span>{/if}
                </span>
              </div>
            </div>
          {:else if editing}
            {#key editorKey}
              <ProviderEditor
                bind:this={editor}
                initial={editing}
                {suggested}
                onclose={toIdle}
                onpending={(id) => (pendingValue = id ? `saved:${id}` : null)}
                onsaved={(p) => void chat.chooseIfNone(`saved:${p.id}`)}
              />
            {/key}
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</div>

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="ai-approvals">
  <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Tool calls in the chat</div>
  <fieldset class="mt-3 flex flex-col gap-2 text-sm">
    <legend class="sr-only">When the chat asks before running a tool</legend>
    <label class="flex items-start gap-2">
      <input
        type="radio"
        name="approvals"
        value="all"
        data-testid="ai-approvals-all"
        bind:group={aiSettings.approvals}
        onchange={() => saveAiSettings()}
      />
      <span><span class="font-semibold">Run every tool without asking</span> (the default), except opening or saving a file outside your working folder, replacing an existing file, changing the settings file a raw photo already has (once per photo and chat), spending your Adobe credits, and adding a photo to your cloud photos</span>
    </label>
    <label class="flex items-start gap-2">
      <input
        type="radio"
        name="approvals"
        value="risky"
        data-testid="ai-approvals-risky"
        bind:group={aiSettings.approvals}
        onchange={() => saveAiSettings()}
      />
      <span>
        <span class="font-semibold">Ask before tools that can discard work, reach the web or use a file</span>
        <span class="block text-xs text-brand-light">
          Useful if the chat reads text you don't trust, such as a web page or another person's file.
        </span>
      </span>
    </label>
  </fieldset>
  <p class="mt-3 text-xs text-brand-light">
    Scripts, recorded actions and batches are never available to the chat, whichever you choose. Opening or saving a file
    outside the working folder (Settings &rarr; General), replacing an existing file, and adding a photo to your cloud photos always ask.
  </p>
</section>

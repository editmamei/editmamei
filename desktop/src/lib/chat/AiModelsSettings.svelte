<script lang="ts">
  import { errorText } from '../errors';
  // Settings > AI providers: where the chat's models come from. Editmamei provides none. Each provider is a card with
  // one key; the models ticked under it are the choices in the chat's model menu.
  import { onMount, tick } from 'svelte';
  import { chat } from './chat.svelte';
  import { aiSettings, saveAiSettings } from './settings.svelte';
  import { ANTHROPIC_MODEL_SUGGESTIONS, anthropicKeyClear, anthropicKeySet, anthropicModels } from './anthropic';
  import { RECOMMENDED_MODEL, keychainName } from '../guidance';
  import ProviderEditor from './ProviderEditor.svelte';
  import ModelChecklist from './ModelChecklist.svelte';
  import { PROVIDER_PRESETS, balanceLabel, isEditmameiAiBase, providerRemove, type ModelListing, type ProviderModel } from './openai';
  import { ollamaShow } from './ollama';
  import { openAiPrivacyPage, openPrivacyPage } from '../telemetry';
  import { newProviderModel, type ModelEntry } from './models';
  import { kindState, kindsInOrder, type KindId } from './kinds';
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

  const kindContext = $derived({ ollamaAdded: aiSettings.ollamaAdded, anthropicKey: chat.keySet, providers: chat.providers });
  const kinds = $derived(kindsInOrder(kindContext));

  // Anthropic form
  let keyInput = $state('');
  let replacing = $state(false);
  let keyNote = $state('');
  let keyError = $state('');
  let busy = $state(false);

  // Anthropic form: the models ticked, kept until Save; the list comes from Anthropic once the key is saved.
  let anthropicDraft = $state<string[]>([]);
  let anthropicListings = $state<ModelListing[]>([]);
  let listNote = $state('');

  // Ollama form: edits are kept here until Save, so Cancel leaves the saved setting alone.
  let urlDraft = $state('');
  let ollamaDraft = $state<string[]>([]);
  /** What Ollama says about each installed model, read when the form opens. */
  let ollamaDetails = $state<Record<string, ModelListing['info']>>({});
  let ctxText = $state('');
  let remoteDraft = $state(false);
  let testing = $state(false);

  // Saved-provider form
  let editing = $state<{ id?: string; name: string; base_url: string; models: ProviderModel[] } | null>(null);
  let editorKey = $state(0);
  let removeError = $state('');

  onMount(() => void chat.refresh());

  function reveal() {
    void tick().then(() => area?.scrollIntoView({ block: 'nearest' }));
  }

  function openOllama() {
    urlDraft = aiSettings.ollamaUrl;
    ollamaDraft = [...aiSettings.ollamaChosen];
    if (!aiSettings.ollamaAdded && !ollamaDraft.length) {
      // Adding Ollama: the recommended model is ticked when it is installed, else the first one.
      const first = chat.ollamaModels.find((m) => m.name === RECOMMENDED_MODEL) ?? chat.ollamaModels[0];
      if (first) ollamaDraft = [first.name];
    }
    ctxText = String(aiSettings.numCtx);
    remoteDraft = aiSettings.allowRemote;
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
    keyNote = '';
    keyError = '';
    anthropicDraft = [...aiSettings.anthropicChosen];
    anthropicListings = ANTHROPIC_MODEL_SUGGESTIONS.map((id) => ({ id, info: {} }));
    listNote = '';
    mode = 'anthropic';
    reveal();
    if (chat.keySet) void findAnthropicModels();
  }

  /** Anthropic's list of models for the saved key; on a failure the short built-in list stays. */
  async function findAnthropicModels() {
    listNote = 'Finding models...';
    try {
      const found = await anthropicModels();
      if (found.length) anthropicListings = found;
      listNote = `${found.length} model${found.length === 1 ? '' : 's'} found.`;
    } catch (e) {
      listNote = `${errorText(e)} You can still add a model by its name.`;
    }
  }

  const tick1 = (list: string[], id: string, on: boolean) => (on ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id));

  function openEditor(d: NonNullable<typeof editing>) {
    editing = d;
    editorKey++;
    mode = 'provider';
    reveal();
  }

  function pickKind(id: KindId) {
    // Only a provider that can be added opens a form: never one already saved, or one not offered yet.
    if (kindState(id, kindContext) !== 'open') return;
    if (id === 'ollama') openOllama();
    else if (id === 'anthropic') openAnthropic();
    else if (id === 'other') openEditor({ name: '', base_url: '', models: [] });
    else {
      const p = PROVIDER_PRESETS.find((x) => x.id === id);
      if (p) {
        const models = p.model ? [newProviderModel(p.model, p.sendsImages === undefined ? {} : { images: p.sendsImages })] : [];
        openEditor({ name: p.name, base_url: p.baseUrl, models });
      }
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
    busy = true;
    keyError = '';
    keyNote = '';
    try {
      const newKey = !!keyInput.trim();
      if (newKey) await anthropicKeySet(keyInput);
      keyInput = ''; // the key is not kept in the page once it is stored
      aiSettings.anthropicChosen = [...anthropicDraft];
      if (!anthropicDraft.includes(aiSettings.anthropicModel) && anthropicDraft.length) aiSettings.anthropicModel = anthropicDraft[0];
      saveAiSettings();
      await chat.chooseIfNone('anthropic');
      // A first key: stay open with Anthropic's own list, so more models can be ticked.
      if (newKey && chat.keySet && anthropicListings.length <= ANTHROPIC_MODEL_SUGGESTIONS.length) void findAnthropicModels();
      else if (chat.keySet) mode = 'idle';
    } catch (e) {
      keyError = errorText(e);
    }
    busy = false;
  }

  async function clearKey() {
    busy = true;
    keyError = '';
    keyNote = '';
    try {
      await anthropicKeyClear();
      replacing = false;
      await chat.refresh();
      if (mode === 'anthropic') mode = 'idle';
    } catch (e) {
      keyError = errorText(e);
    }
    busy = false;
  }

  async function saveOllama() {
    const n = Number(ctxText);
    if (Number.isFinite(n) && n >= 2048 && n <= 262144) aiSettings.numCtx = Math.round(n);
    else ctxText = String(aiSettings.numCtx);
    aiSettings.ollamaUrl = urlDraft;
    aiSettings.ollamaChosen = [...ollamaDraft];
    if (!ollamaDraft.includes(aiSettings.ollamaModel) && ollamaDraft.length) aiSettings.ollamaModel = ollamaDraft[0];
    aiSettings.allowRemote = remoteDraft;
    aiSettings.ollamaAdded = true;
    saveAiSettings();
    testing = true;
    await chat.chooseIfNone('ollama');
    saveAiSettings();
    testing = false;
    if (!chat.ollamaError && ollamaDraft.length) mode = 'idle';
    else if (!chat.ollamaError) void readOllamaDetails();
  }

  async function removeModel(e: ModelEntry) {
    removeError = '';
    if (e.kind === 'anthropic') {
      await clearKey();
    } else if (e.kind === 'ollama') {
      aiSettings.ollamaAdded = false;
      saveAiSettings();
      if (mode === 'ollama') mode = 'idle';
      await chat.refresh();
    } else if (e.id) {
      try {
        await providerRemove(e.id);
        if (editing?.id === e.id) {
          editing = null;
          mode = 'idle';
        }
        await chat.refresh();
      } catch (err) {
        removeError = errorText(err);
      }
    }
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

<h2 class="text-xl font-bold tracking-tight">AI providers</h2>
<p class="mt-1 text-sm text-brand-light">
  The Chat screen uses a model you bring. Add a provider once, with its key, and tick the models you want in the chat's
  model menu. Editmamei Desktop includes none and sends your conversation only to the model you choose.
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
    {#if chat.entries.length}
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
          {#each chat.entries as e (e.value)}
            {#if e.models.length}
              <optgroup label={e.name}>
                {#each chat.choices.filter((c) => c.provider === e.value) as c (c.value)}<option value={c.value}>{c.model}</option>{/each}
              </optgroup>
            {/if}
          {/each}
        </select>
      </div>
      <ul class="mt-3 space-y-3">
        {#each chat.entries as e (e.value)}
          <li class="flex flex-wrap items-center gap-3 rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="ai-model-card" data-kind={e.kind}>
            <div class="min-w-0 flex-1">
              <div class="text-sm font-semibold">{e.name}</div>
              <div class="truncate text-xs text-brand-light" title={e.models.join(', ')}>
                {e.models.length ? e.models.join(', ') : 'No models switched on'}
              </div>
              <div class="mt-0.5 text-xs {e.ok ? 'font-semibold text-brand' : 'text-terracotta-ink'}" data-testid="ai-model-status">{e.status}</div>
              {#if e.id && chat.balances[e.id] !== undefined}
                <div class="mt-0.5 text-xs text-brand-light" data-testid="ai-model-balance">{balanceLabel(chat.balances[e.id])}</div>
              {/if}
              {#if e.id && chat.providers.some((p) => p.id === e.id && isEditmameiAiBase(p.base_url))}
                <button
                  type="button"
                  onclick={() => void openAiPrivacyPage().catch(() => {})}
                  data-testid="ai-model-privacy"
                  class="mt-0.5 text-xs font-semibold text-brand underline">Editmamei AI privacy policy</button>
              {/if}
            </div>
            <button type="button" onclick={() => edit(e)} data-testid="ai-model-edit" class={smallButton}>Edit</button>
            <button type="button" onclick={() => void removeModel(e)} disabled={busy} data-testid="ai-model-remove" class={smallButton}>Remove</button>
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

    <div bind:this={area} class={chat.entries.length ? 'mt-3' : ''}>
      {#if mode === 'idle'}
        <button
          type="button"
          onclick={() => {
            mode = 'pick';
            reveal();
          }}
          data-testid="ai-add-model"
          class="flex w-full flex-col items-center justify-center rounded-xl border-2 border-dashed border-prompt-border text-brand hover:bg-sage {chat.entries.length ? 'px-6 py-6' : 'px-6 py-14'}"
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
                class="rounded-lg border px-4 py-2.5 text-left {k.state === 'soon'
                  ? 'cursor-default border-dashed border-prompt-border bg-transparent'
                  : 'border-prompt-border bg-cream hover:bg-sage disabled:cursor-default disabled:opacity-50 disabled:hover:bg-cream'}"
              >
                <span class="flex items-center gap-2 text-sm font-semibold {k.state === 'soon' ? 'text-brand/60' : ''}">
                  {k.label}
                  {#if k.state === 'soon'}<span class="rounded-full bg-sage px-2 py-0.5 text-[10px] font-semibold tracking-wide text-brand/70 uppercase">Coming soon</span>{/if}
                </span>
                {#if k.state !== 'soon'}<span class="block text-xs text-brand-light">{k.hint}</span>{/if}
              </button>
            {/each}
          </div>
          <button type="button" onclick={() => (mode = 'idle')} data-testid="ai-add-model-cancel" class="mt-3 rounded-lg border border-prompt-border bg-white px-4 py-2 text-sm font-semibold hover:bg-sage">Cancel</button>
        </div>
      {:else}
        <div class="rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="ai-model-form">
          <div class="text-sm font-semibold">{formTitle}</div>
          {#if mode === 'ollama'}
            <div class="text-xs text-brand-light">
              Runs on this computer; nothing leaves it. Only this computer's address is accepted unless you allow another computer.
            </div>
            <div class="mt-3 grid gap-3 sm:grid-cols-2">
              <label class="text-xs font-semibold">
                Address
                <input type="text" bind:value={urlDraft} spellcheck="false" data-testid="ai-ollama-url" class={field} />
              </label>
              <label class="text-xs font-semibold">
                Memory for the conversation (context size)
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
              Models
              <ModelChecklist
                testid="ai-ollama-models"
                listings={ollamaListings}
                chosen={ollamaDraft}
                ontoggle={(id, on) => (ollamaDraft = tick1(ollamaDraft, id, on))}
              />
            </div>
            {#if remoteDraft}
              <p class="mt-2 text-xs text-terracotta-ink">
                Your conversation, and the images the tools return, will go to whatever address you enter above.
              </p>
            {/if}
            <div class="mt-3 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onclick={saveOllama}
                disabled={testing}
                data-testid="ai-ollama-apply"
                class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
              >
                {testing ? 'Checking...' : 'Save and check'}
              </button>
              <button type="button" onclick={() => (mode = 'idle')} data-testid="ai-form-cancel" class="rounded-lg border border-prompt-border bg-white px-4 py-2 text-sm font-semibold hover:bg-sage">Cancel</button>
              <span class="text-xs {chat.ollamaError ? 'text-terracotta-ink' : 'text-brand-light'}" data-testid="ai-ollama-status">
                {#if chat.ollamaError}{chat.ollamaError}{:else if chat.ollamaLoaded}{chat.ollamaModels.length} model{chat.ollamaModels.length === 1 ? '' : 's'} found{/if}
              </span>
            </div>
          {:else if mode === 'anthropic'}
            <div data-testid="ai-anthropic">
              <div class="text-xs text-brand-light">
                Your own API key, stored in {keychainName()}. This app never shows it again, and chats with Anthropic go
                from this computer to Anthropic, billed to your account.
              </div>
              <div class="mt-3 text-xs font-semibold">
                API key
                {#if chat.keySet && !replacing}
                  <div class="mt-1 flex items-center gap-2 font-normal" data-testid="ai-key-status">
                    <span class="font-semibold text-brand">Key saved</span>
                    <button type="button" onclick={() => (replacing = true)} data-testid="ai-key-replace" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage">Replace</button>
                    <button type="button" onclick={clearKey} disabled={busy} data-testid="ai-key-clear" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Remove</button>
                  </div>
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
                  <button type="button" onclick={() => void findAnthropicModels()} disabled={busy || !chat.keySet} data-testid="ai-anthropic-find" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Find models</button>
                  {#if listNote}<span class="font-normal text-brand-light" data-testid="ai-anthropic-list-note">{listNote}</span>{/if}
                </div>
                <ModelChecklist
                  testid="ai-anthropic-models"
                  listings={anthropicListings}
                  chosen={anthropicDraft}
                  ontoggle={(id, on) => (anthropicDraft = tick1(anthropicDraft, id, on))}
                />
              </div>
              <div class="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onclick={saveKey}
                  disabled={busy || (!keyInput.trim() && !chat.keySet)}
                  data-testid="ai-key-save"
                  class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Save</button
                >
                <button type="button" onclick={() => (mode = 'idle')} data-testid="ai-form-cancel" class="rounded-lg border border-prompt-border bg-white px-4 py-2 text-sm font-semibold hover:bg-sage">Cancel</button>
                <span class="text-xs">
                  {#if keyNote}<span class="text-brand-light">{keyNote}</span>{/if}
                  {#if keyError}<span class="text-terracotta-ink"> {keyError}</span>{/if}
                </span>
              </div>
            </div>
          {:else if editing}
            {#key editorKey}
              <ProviderEditor
                initial={editing}
                onclose={() => {
                  editing = null;
                  mode = 'idle';
                }}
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
      <span><span class="font-semibold">Run every tool without asking</span> (the default), except opening or saving a file outside your working folder, and replacing an existing file</span>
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
    outside the working folder (Settings &rarr; General), and replacing an existing file, always ask.
  </p>
</section>

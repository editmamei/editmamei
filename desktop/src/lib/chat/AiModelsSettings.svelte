<script lang="ts">
  import { errorText } from '../errors';
  // Settings > AI models: where the chat's model comes from. Editmamei provides none. Models are added one at a time;
  // each configured model is a card, and "Chat uses" picks which one the chat talks to.
  import { onMount, tick } from 'svelte';
  import { chat } from './chat.svelte';
  import { aiSettings, saveAiSettings } from './settings.svelte';
  import { anthropicKeyClear, anthropicKeySet } from './anthropic';
  import AnthropicModelPicker from './AnthropicModelPicker.svelte';
  import { keychainName } from '../guidance';
  import ProviderEditor from './ProviderEditor.svelte';
  import { PROVIDER_PRESETS, balanceLabel, isEditmameiAiBase, providerRemove, type ApiChoice, type ReasoningSetting } from './openai';
  import { openAiPrivacyPage } from '../telemetry';
  import type { ModelEntry } from './models';

  type Mode = 'idle' | 'pick' | 'ollama' | 'anthropic' | 'provider';
  let mode = $state<Mode>('idle');
  let area = $state<HTMLElement>();

  const KINDS = [
    { id: 'editmamei-ai', label: 'Editmamei AI', hint: 'Hosted by Editmamei. Paste your key.' },
    { id: 'ollama', label: 'Ollama', hint: 'Runs on this computer' },
    { id: 'anthropic', label: 'Anthropic', hint: 'Your own API key' },
    { id: 'openai', label: 'OpenAI', hint: 'Your own API key' },
    { id: 'gemini', label: 'Google Gemini', hint: 'Your own API key' },
    { id: 'openrouter', label: 'OpenRouter', hint: 'Your own API key' },
    { id: 'other', label: 'Other', hint: 'Any service that speaks the OpenAI API' }
  ] as const;

  // Anthropic form
  let keyInput = $state('');
  let replacing = $state(false);
  let keyNote = $state('');
  let keyError = $state('');
  let busy = $state(false);

  // Ollama form: edits are kept here until Save, so Cancel leaves the saved setting alone.
  let urlDraft = $state('');
  let modelDraft = $state('');
  let ctxText = $state('');
  let remoteDraft = $state(false);
  let testing = $state(false);

  // Saved-provider form
  let editing = $state<{ id?: string; name: string; base_url: string; model: string; sends_images: boolean; api?: ApiChoice; reasoning?: ReasoningSetting } | null>(null);
  let editorKey = $state(0);
  let removeError = $state('');

  onMount(() => void chat.refresh());

  function reveal() {
    void tick().then(() => area?.scrollIntoView({ block: 'nearest' }));
  }

  function openOllama() {
    urlDraft = aiSettings.ollamaUrl;
    modelDraft = aiSettings.ollamaModel;
    ctxText = String(aiSettings.numCtx);
    remoteDraft = aiSettings.allowRemote;
    mode = 'ollama';
    reveal();
  }

  function openAnthropic() {
    keyInput = '';
    replacing = false;
    keyNote = '';
    keyError = '';
    mode = 'anthropic';
    reveal();
  }

  function openEditor(d: NonNullable<typeof editing>) {
    editing = d;
    editorKey++;
    mode = 'provider';
    reveal();
  }

  function pickKind(id: (typeof KINDS)[number]['id']) {
    if (id === 'ollama') openOllama();
    else if (id === 'anthropic') openAnthropic();
    else if (id === 'other') openEditor({ name: '', base_url: '', model: '', sends_images: true });
    else {
      const p = PROVIDER_PRESETS.find((x) => x.id === id);
      if (p) openEditor({ name: p.name, base_url: p.baseUrl, model: p.model ?? '', sends_images: p.sendsImages ?? true });
    }
  }

  function edit(e: ModelEntry) {
    if (e.kind === 'ollama') openOllama();
    else if (e.kind === 'anthropic') openAnthropic();
    else {
      const p = chat.providers.find((x) => x.id === e.id);
      if (p) openEditor({ id: p.id, name: p.name, base_url: p.base_url, model: p.model, sends_images: p.sends_images, api: p.api, reasoning: p.reasoning });
    }
  }

  async function saveKey() {
    busy = true;
    keyError = '';
    keyNote = '';
    try {
      if (keyInput.trim()) await anthropicKeySet(keyInput);
      keyInput = ''; // the key is not kept in the page once it is stored
      saveAiSettings();
      await chat.chooseIfNone('anthropic');
      if (chat.keySet) mode = 'idle';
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
    aiSettings.ollamaModel = modelDraft;
    aiSettings.allowRemote = remoteDraft;
    aiSettings.ollamaAdded = true;
    saveAiSettings();
    testing = true;
    await chat.chooseIfNone('ollama');
    saveAiSettings();
    testing = false;
    if (!chat.ollamaError) mode = 'idle';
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

<h2 class="text-xl font-bold tracking-tight">AI models</h2>
<p class="mt-1 text-sm text-brand-light">
  The Chat screen uses a model you bring. Editmamei Desktop includes none and sends your conversation only to the one
  you choose here.
</p>

<div class="mt-4" data-testid="ai-models">
  {#if !chat.ollamaLoaded}
    <p class="text-sm text-brand-light" role="status">Looking for your AI models...</p>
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
          {#each chat.entries as e (e.value)}<option value={e.value}>{e.label}</option>{/each}
        </select>
      </div>
      <ul class="mt-3 space-y-3">
        {#each chat.entries as e (e.value)}
          <li class="flex flex-wrap items-center gap-3 rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="ai-model-card" data-kind={e.kind}>
            <div class="min-w-0 flex-1">
              <div class="text-sm font-semibold">{e.name}</div>
              <div class="truncate text-xs text-brand-light">{e.model || 'No model chosen'}</div>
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
          <span class="mt-2 text-sm font-semibold">Add an AI model</span>
        </button>
      {:else if mode === 'pick'}
        <div class="rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="ai-add-model-list">
          <div class="text-sm font-semibold">Choose where the model comes from</div>
          <div class="mt-3 grid gap-2 sm:grid-cols-2">
            {#each KINDS as k (k.id)}
              {@const added =
                (k.id === 'ollama' && aiSettings.ollamaAdded) ||
                (k.id === 'anthropic' && chat.keySet) ||
                (k.id === 'editmamei-ai' && chat.providers.some((p) => isEditmameiAiBase(p.base_url)))}
              <button
                type="button"
                disabled={added}
                onclick={() => pickKind(k.id)}
                data-testid="ai-add-model-{k.id}"
                class="rounded-lg border border-prompt-border bg-cream px-4 py-2.5 text-left hover:bg-sage disabled:opacity-50"
              >
                <span class="block text-sm font-semibold">{k.label}</span>
                <span class="block text-xs text-brand-light">{added ? 'Already added' : k.hint}</span>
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
                Model
                <select bind:value={modelDraft} data-testid="ai-ollama-model" class={field}>
                  {#if !modelDraft}<option value="">Choose a model</option>{/if}
                  {#each chat.ollamaModels as m (m.name)}<option value={m.name}>{m.name}</option>{/each}
                  {#if modelDraft && !chat.ollamaModels.some((m) => m.name === modelDraft)}<option value={modelDraft}>{modelDraft}</option>{/if}
                  {#if !chat.ollamaModels.length && !modelDraft}<option value="" disabled>No models found</option>{/if}
                </select>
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
                <div>Model</div>
                <div class="mt-1 flex flex-wrap items-center gap-2">
                  <AnthropicModelPicker
                    testid="ai-anthropic-model"
                    selectClass="w-full max-w-sm rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal"
                  />
                </div>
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
  <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Tool calls in the chat</div>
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
      <span><span class="font-semibold">Run every tool without asking</span> (the default)</span>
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
    Scripts, recorded actions and batches are never available to the chat, whichever you choose.
  </p>
</section>

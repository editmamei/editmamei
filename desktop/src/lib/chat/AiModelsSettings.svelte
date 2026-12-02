<script lang="ts">
  import { errorText } from '../errors';
  // Settings > AI models: where the chat's model comes from. Editmamei provides none.
  import { onMount } from 'svelte';
  import { chat } from './chat.svelte';
  import { setAllowRemote } from './ollama';
  import { aiSettings, saveAiSettings } from './settings.svelte';
  import { anthropicKeyClear, anthropicKeySet } from './anthropic';
  import AnthropicModelPicker from './AnthropicModelPicker.svelte';
  import { keychainName } from '../guidance';
  import ProviderEditor from './ProviderEditor.svelte';
  import { PROVIDER_PRESETS, providerRemove } from './openai';

  let keyInput = $state('');
  let keyNote = $state('');
  let keyError = $state('');
  let busy = $state(false);
  let ctxText = $state(String(aiSettings.numCtx));
  let testing = $state(false);

  onMount(() => void chat.refresh());

  async function saveKey() {
    busy = true;
    keyError = '';
    keyNote = '';
    try {
      await anthropicKeySet(keyInput);
      keyInput = ''; // the key is not kept in the page once it is stored
      keyNote = 'Key saved.';
      await chat.refresh();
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
      keyNote = 'Key removed.';
      await chat.refresh();
    } catch (e) {
      keyError = errorText(e);
    }
    busy = false;
  }

  async function applyOllama() {
    const n = Number(ctxText);
    if (Number.isFinite(n) && n >= 2048 && n <= 262144) aiSettings.numCtx = Math.round(n);
    else ctxText = String(aiSettings.numCtx);
    saveAiSettings();
    testing = true;
    await chat.refresh();
    testing = false;
  }

  function setProvider(v: string) {
    void chat.choose(v);
  }

  let editing = $state<{ id?: string; name: string; base_url: string; model: string; sends_images: boolean } | null>(null);
  let editorKey = $state(0);
  let removeError = $state('');

  function openEditor(d: NonNullable<typeof editing>) {
    editing = d;
    editorKey++;
  }

  function addProvider(value: string) {
    if (value === 'anthropic') {
      document.querySelector('[data-testid="ai-anthropic"]')?.scrollIntoView({ block: 'center' });
      void chat.choose('anthropic');
    } else if (value === 'other') {
      openEditor({ name: '', base_url: '', model: '', sends_images: true });
    } else {
      const p = PROVIDER_PRESETS.find((x) => x.id === value);
      if (p) openEditor({ name: p.name, base_url: p.baseUrl, model: '', sends_images: true });
    }
  }

  async function removeProvider(id: string) {
    removeError = '';
    try {
      await providerRemove(id);
      if (editing?.id === id) editing = null;
      await chat.refresh();
    } catch (e) {
      removeError = errorText(e);
    }
  }
</script>

<h2 class="text-xl font-bold tracking-tight">AI models</h2>
<p class="mt-1 text-sm text-brand-light">
  The Chat screen uses a model you bring. Editmamei Desktop includes none and sends your conversation only to the one
  you choose here.
</p>

<section class="mt-4 rounded-xl border border-prompt-border bg-prompt" data-testid="ai-models">
  <div class="flex items-center justify-between gap-4 border-b border-prompt-border px-5 py-4">
    <div>
      <div class="text-sm font-semibold">Default provider</div>
      <div class="text-xs text-brand-light">Used when the Chat screen opens.</div>
    </div>
    <select
      aria-label="Default provider"
      data-testid="ai-provider"
      value={chat.choice}
      onchange={(e) => setProvider(e.currentTarget.value)}
      class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
    >
      <option value="ollama">Ollama (this computer)</option>
      <option value="anthropic">Anthropic</option>
      {#each chat.providers as p (p.id)}<option value={`saved:${p.id}`}>{p.name}</option>{/each}
    </select>
  </div>

  <div class="border-b border-prompt-border px-5 py-4">
    <div class="text-sm font-semibold">Ollama</div>
    <div class="text-xs text-brand-light">
      Runs on this computer; nothing leaves it. Only this computer's address is accepted unless you allow another host.
    </div>
    <div class="mt-3 grid gap-3 sm:grid-cols-2">
      <label class="text-xs font-semibold">
        Address
        <input
          type="text"
          bind:value={aiSettings.ollamaUrl}
          data-testid="ai-ollama-url"
          class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal"
        />
      </label>
      <label class="text-xs font-semibold">
        Model
        <select
          bind:value={aiSettings.ollamaModel}
          onchange={() => {
            saveAiSettings();
            void chat.refreshCapabilities();
          }}
          data-testid="ai-ollama-model"
          class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal"
        >
          {#each chat.ollamaModels as m (m.name)}<option value={m.name}>{m.name}</option>{/each}
          {#if !chat.ollamaModels.length}<option value="">No models found</option>{/if}
        </select>
      </label>
      <label class="text-xs font-semibold">
        Memory for the conversation (context size)
        <input
          type="number"
          min="2048"
          step="1024"
          bind:value={ctxText}
          data-testid="ai-ollama-ctx"
          aria-describedby="ctx-hint"
          class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal"
        />
        <span id="ctx-hint" class="mt-1 block text-xs font-normal text-brand-light">
          How much of the conversation the model can keep in mind. A bigger number remembers more but uses more memory and
          is slower.
        </span>
      </label>
      <label class="flex items-center gap-2 self-end pb-1.5 text-xs font-semibold">
        <input
          type="checkbox"
          bind:checked={aiSettings.allowRemote}
          onchange={() => {
            saveAiSettings();
            void setAllowRemote(aiSettings.allowRemote);
          }}
          data-testid="ai-ollama-remote"
        />
        Allow another host
      </label>
    </div>
    {#if aiSettings.allowRemote}
      <p class="mt-2 text-xs text-terracotta-ink">
        Your conversation, and the images the tools return, will go to whatever host you enter above.
      </p>
    {/if}
    <div class="mt-3 flex items-center gap-3">
      <button
        type="button"
        onclick={applyOllama}
        disabled={testing}
        data-testid="ai-ollama-apply"
        class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
      >
        {testing ? 'Checking...' : 'Save and check'}
      </button>
      <span class="text-xs {chat.ollamaError ? 'text-terracotta-ink' : 'text-brand-light'}" data-testid="ai-ollama-status">
        {#if chat.ollamaError}{chat.ollamaError}{:else if chat.ollamaLoaded}{chat.ollamaModels.length} model{chat.ollamaModels.length === 1 ? '' : 's'} found{/if}
      </span>
    </div>
  </div>

  <div class="border-b border-prompt-border px-5 py-4" data-testid="ai-anthropic">
    <div class="text-sm font-semibold">Anthropic</div>
    <div class="text-xs text-brand-light">
      Your own API key, stored in {keychainName()}. This app never shows it again, and chats with Anthropic go
      from this computer to Anthropic, billed to your account.
    </div>
    <div class="mt-3 flex flex-wrap items-center gap-2">
      <input
        type="password"
        autocomplete="off"
        spellcheck="false"
        placeholder={chat.keySet ? 'A key is saved. Paste a new one to replace it.' : 'Paste your API key'}
        bind:value={keyInput}
        data-testid="ai-key-input"
        class="min-w-64 flex-1 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
      />
      <button
        type="button"
        onclick={saveKey}
        disabled={busy || !keyInput.trim()}
        data-testid="ai-key-save"
        class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Save key</button
      >
      <button
        type="button"
        onclick={clearKey}
        disabled={busy || !chat.keySet}
        data-testid="ai-key-clear"
        class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-40">Clear key</button
      >
    </div>
    <p class="mt-2 text-xs" data-testid="ai-key-status">
      <span class={chat.keySet ? 'font-semibold text-brand' : 'text-brand-light'}>{chat.keySet ? 'A key is saved.' : 'No key saved.'}</span>
      {#if keyNote}<span class="text-brand-light"> {keyNote}</span>{/if}
      {#if keyError}<span class="text-terracotta-ink"> {keyError}</span>{/if}
    </p>
    <div class="mt-3 text-xs font-semibold">
      <div>Model</div>
      <div class="mt-1 flex flex-wrap items-center gap-2">
        <AnthropicModelPicker
          testid="ai-anthropic-model"
          selectClass="w-full max-w-sm rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal"
        />
      </div>
    </div>
  </div>

  <div class="px-5 py-4" data-testid="ai-providers">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <div class="text-sm font-semibold">Other providers</div>
        <div class="text-xs text-brand-light">
          OpenAI, Google Gemini, OpenRouter, or any service that speaks the OpenAI API. Your own key, billed to your
          account.
        </div>
      </div>
      <select
        aria-label="Add provider"
        data-testid="ai-add-provider"
        value=""
        onchange={(e) => {
          addProvider(e.currentTarget.value);
          e.currentTarget.value = '';
        }}
        class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
      >
        <option value="" disabled>Add provider...</option>
        <option value="anthropic">Anthropic</option>
        <option value="openai">OpenAI</option>
        <option value="gemini">Google Gemini</option>
        <option value="openrouter">OpenRouter</option>
        <option value="other">Other provider</option>
      </select>
    </div>
    {#if chat.providers.length}
      <ul class="mt-3 divide-y divide-prompt-border rounded-lg border border-prompt-border bg-white text-sm">
        {#each chat.providers as p (p.id)}
          <li class="flex flex-wrap items-center gap-3 px-3 py-2" data-testid="ai-provider-row">
            <div class="min-w-0 flex-1">
              <div class="font-semibold">{p.name}</div>
              <div class="truncate text-xs text-brand-light">
                {p.model || 'No model chosen'} · {chat.providerKeys[p.id] ? 'Key saved' : 'No key'}
              </div>
            </div>
            <button type="button" onclick={() => void chat.useSaved(p.id)} disabled={chat.choice === `saved:${p.id}`} data-testid="ai-provider-use" class="rounded-lg border border-prompt-border bg-cream px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">{chat.choice === `saved:${p.id}` ? 'In use' : 'Use in chat'}</button>
            <button type="button" onclick={() => openEditor({ id: p.id, name: p.name, base_url: p.base_url, model: p.model, sends_images: p.sends_images })} data-testid="ai-provider-edit" class="rounded-lg border border-prompt-border bg-cream px-3 py-1 text-xs font-semibold hover:bg-sage">Edit</button>
            <button type="button" onclick={() => void removeProvider(p.id)} data-testid="ai-provider-remove" class="rounded-lg border border-prompt-border bg-cream px-3 py-1 text-xs font-semibold hover:bg-sage">Remove</button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if removeError}<p class="mt-2 text-xs text-terracotta-ink">{removeError}</p>{/if}
    {#if editing}
      {#key editorKey}<ProviderEditor initial={editing} onclose={() => (editing = null)} />{/key}
    {/if}
  </div>
</section>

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

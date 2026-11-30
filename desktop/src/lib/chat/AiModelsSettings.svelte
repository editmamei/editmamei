<script lang="ts">
  // Settings > AI models: where the chat's model comes from. Editmamei provides none.
  import { onMount } from 'svelte';
  import { chat } from './chat.svelte';
  import { setAllowRemote } from './ollama';
  import { aiSettings, saveAiSettings } from './settings.svelte';
  import { anthropicKeyClear, anthropicKeySet } from './anthropic';
  import AnthropicModelPicker from './AnthropicModelPicker.svelte';
  import { keychainName } from '../guidance';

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
      keyError = String(e instanceof Error ? e.message : e);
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
      keyError = String(e instanceof Error ? e.message : e);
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
    aiSettings.provider = v === 'anthropic' ? 'anthropic' : 'ollama';
    chat.toolsOverride = null;
    saveAiSettings();
    void chat.refreshCapabilities();
  }
</script>

<h2 class="mt-10 text-xl font-bold tracking-tight">AI models</h2>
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
      value={aiSettings.provider}
      onchange={(e) => setProvider(e.currentTarget.value)}
      class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
    >
      <option value="ollama">Ollama (this computer)</option>
      <option value="anthropic">Anthropic</option>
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

  <div class="px-5 py-4">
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
</section>

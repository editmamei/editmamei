<script lang="ts">
  // Adds or edits one OpenAI-compatible provider. The key goes straight to the keychain through Rust and is never
  // shown again: a saved key shows as "Key saved" with Replace and Remove.
  import { untrack } from 'svelte';
  import { errorText } from '../errors';
  import { chat } from './chat.svelte';
  import { aiSettings, saveAiSettings } from './settings.svelte';
  import { PROVIDER_PRESETS, isEditmameiAiBase, providerKeyClear, providerKeySet, providerModels, providerSave, type SavedProvider } from './openai';
  import { keychainName } from '../guidance';

  let {
    initial,
    onclose,
    onsaved
  }: {
    initial: { id?: string; name: string; base_url: string; model: string; sends_images: boolean };
    onclose: () => void;
    /** Called once the provider is saved (and again on each later save). */
    onsaved?: (p: SavedProvider) => void;
  } = $props();

  let id = $state(untrack(() => initial.id));
  let name = $state(untrack(() => initial.name));
  let baseUrl = $state(untrack(() => initial.base_url));
  let model = $state(untrack(() => initial.model));
  let sendsImages = $state(untrack(() => initial.sends_images));
  let keyInput = $state('');
  let replacing = $state(false);
  let models = $state<string[]>([]);
  let note = $state('');
  let error = $state('');
  let busy = $state(false);
  /** A known service's address is tucked under a disclosure; a blank or custom one is shown. */
  const knownAddress = untrack(() => PROVIDER_PRESETS.some((p) => p.baseUrl === initial.base_url));

  const editmameiAi = $derived(isEditmameiAiBase(baseUrl));
  const keySaved = $derived(!!id && !!chat.providerKeys[id]);
  const showKeyField = $derived(!keySaved || replacing);

  async function loadModels(pid: string) {
    try {
      models = await providerModels(pid);
      note = `${models.length} model${models.length === 1 ? '' : 's'} found.`;
    } catch (e) {
      models = [];
      note = '';
      error = `${errorText(e)} You can still type a model name.`;
    }
  }

  async function save() {
    busy = true;
    error = '';
    note = '';
    try {
      const p: SavedProvider = await providerSave({ id, name, base_url: baseUrl, model, sends_images: sendsImages });
      id = p.id;
      baseUrl = p.base_url;
      if (keyInput.trim()) {
        await providerKeySet(p.id, keyInput);
        keyInput = ''; // the key is not kept in the page once it is stored
        replacing = false;
      }
      await chat.refresh();
      onsaved?.(p);
      note = 'Saved.';
      await loadModels(p.id);
    } catch (e) {
      error = errorText(e);
    }
    busy = false;
  }

  async function removeKey() {
    if (!id) return;
    busy = true;
    error = '';
    try {
      await providerKeyClear(id);
      await chat.refresh();
      note = 'Key removed.';
    } catch (e) {
      error = errorText(e);
    }
    busy = false;
  }

  async function reload() {
    if (!id) return;
    busy = true;
    error = '';
    await loadModels(id);
    busy = false;
  }

  const field = 'mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal';
</script>

<div class="mt-3 rounded-lg border border-prompt-border bg-cream p-4" data-testid="provider-editor">
  <div class="grid gap-3 sm:grid-cols-2">
    <label class="text-xs font-semibold">
      Name
      <input type="text" bind:value={name} maxlength="60" data-testid="provider-name" class={field} />
    </label>
    {#if !knownAddress}
      <label class="text-xs font-semibold">
        Address
        <input type="text" bind:value={baseUrl} spellcheck="false" data-testid="provider-url" class={field} />
      </label>
    {/if}
  </div>
  {#if knownAddress}
    <details class="mt-3 text-xs" data-testid="provider-address">
      <summary class="cursor-pointer font-semibold">Address</summary>
      <input type="text" bind:value={baseUrl} spellcheck="false" aria-label="Address" data-testid="provider-url" class={field} />
    </details>
  {/if}

  <div class="mt-3 text-xs font-semibold">
    API key
    {#if keySaved && !replacing}
      <div class="mt-1 flex items-center gap-2 font-normal" data-testid="provider-key-saved">
        <span class="font-semibold text-brand">Key saved</span>
        <button type="button" onclick={() => (replacing = true)} data-testid="provider-key-replace" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage">Replace</button>
        <button type="button" onclick={removeKey} disabled={busy} data-testid="provider-key-remove" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Remove</button>
      </div>
    {/if}
    {#if showKeyField}
      <input
        type="password"
        autocomplete="off"
        spellcheck="false"
        placeholder="Paste your API key"
        bind:value={keyInput}
        data-testid="provider-key-input"
        class={field}
      />
      <span class="mt-1 block text-xs font-normal text-brand-light">
        {#if editmameiAi}
          Stored in a file in this app's settings folder. This app never shows it again.
        {:else}
          Stored in {keychainName()}. This app never shows it again. A provider on this computer may not need one.
        {/if}
      </span>
    {/if}
  </div>

  <div class="mt-3 text-xs font-semibold">
    Model
    <div class="mt-1 flex flex-wrap items-center gap-2">
      <input
        type="text"
        list="provider-models"
        spellcheck="false"
        placeholder="Pick from the list or type a model name"
        bind:value={model}
        maxlength="200"
        data-testid="provider-model"
        class="min-w-64 flex-1 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal"
      />
      <datalist id="provider-models">{#each models as m (m)}<option value={m}></option>{/each}</datalist>
      <button type="button" onclick={reload} disabled={busy || !id} data-testid="provider-load-models" class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-40">Load models</button>
    </div>
  </div>

  <label class="mt-3 flex items-center gap-2 text-xs font-semibold">
    <input type="checkbox" bind:checked={sendsImages} data-testid="provider-images" />
    Send photos to this model (turn off for a text-only model)
  </label>
  {#if editmameiAi}
    <label class="mt-3 flex items-center gap-2 text-xs font-semibold">
      <input type="checkbox" bind:checked={aiSettings.editmameiAiLightTools} onchange={() => saveAiSettings()} data-testid="provider-light-tools" />
      Use the shorter tool list
    </label>
  {/if}
  <p class="mt-2 text-xs text-terracotta-ink">
    Your conversation, and the images the tools return, go from this computer to the address above.
  </p>

  <div class="mt-3 flex flex-wrap items-center gap-3">
    <button
      type="button"
      onclick={save}
      disabled={busy || !name.trim() || !baseUrl.trim()}
      data-testid="provider-save"
      class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Save</button
    >
    <button type="button" onclick={onclose} data-testid="provider-close" class="rounded-lg border border-prompt-border bg-white px-4 py-2 text-sm font-semibold hover:bg-sage">{id ? 'Done' : 'Cancel'}</button>
    <span class="text-xs" data-testid="provider-status">
      {#if note}<span class="text-brand-light">{note}</span>{/if}
      {#if error}<span class="text-terracotta-ink"> {error}</span>{/if}
    </span>
  </div>
</div>

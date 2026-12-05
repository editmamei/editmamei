<script lang="ts">
  // Adds or edits one OpenAI-compatible provider: a name, an address and one key, then the models to switch on from
  // its list. The key goes straight to the keychain through Rust and is never shown again: a saved key shows as
  // "Key saved" with Replace and Remove. Each switched-on model keeps what the list reported, and the person's own
  // settings (context, tools, images, API, effort) win over it.
  import { untrack } from 'svelte';
  import { errorText } from '../errors';
  import { chat } from './chat.svelte';
  import { aiSettings, saveAiSettings } from './settings.svelte';
  import {
    API_CHOICES,
    PROVIDER_PRESETS,
    REASONING_SETTINGS,
    isEditmameiAiBase,
    providerKeyClear,
    providerKeySet,
    providerModels,
    providerSave,
    tauriOpenAIIO,
    testConnection,
    type ModelInfo,
    type ModelListing,
    type ProviderModel,
    type SavedProvider
  } from './openai';
  import { keychainName } from '../guidance';
  import { effectiveInfo, infoChips, newProviderModel, withReported } from './models';
  import ModelChecklist from './ModelChecklist.svelte';

  let {
    initial,
    onclose,
    onsaved
  }: {
    initial: { id?: string; name: string; base_url: string; models: ProviderModel[] };
    onclose: () => void;
    /** Called once the provider is saved (and again on each later save). */
    onsaved?: (p: SavedProvider) => void;
  } = $props();

  let id = $state(untrack(() => initial.id));
  let name = $state(untrack(() => initial.name));
  let baseUrl = $state(untrack(() => initial.base_url));
  /** The models switched on, in the order the chat's menu lists them. */
  let chosen = $state<ProviderModel[]>(untrack(() => $state.snapshot(initial.models) as ProviderModel[]));
  let keyInput = $state('');
  let replacing = $state(false);
  let listings = $state<ModelListing[]>([]);
  /** The switched-on model whose settings are open, or null. */
  let open = $state<string | null>(null);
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
      listings = await providerModels(pid);
      chosen = withReported(chosen, listings);
      note = `${listings.length} model${listings.length === 1 ? '' : 's'} found.`;
    } catch (e) {
      listings = [];
      note = '';
      error = `${errorText(e)} You can still add a model by its name.`;
    }
  }

  function toggle(mid: string, on: boolean, listing: ModelListing | undefined) {
    if (on) {
      if (!chosen.some((m) => m.id === mid)) chosen = [...chosen, newProviderModel(mid, listing?.info ?? {})];
    } else {
      chosen = chosen.filter((m) => m.id !== mid);
      if (open === mid) open = null;
    }
  }

  /** Sets or clears (back to what the list reported) one of the person's own settings for a model. */
  function setOwn<K extends keyof ModelInfo>(m: ProviderModel, key: K, value: ModelInfo[K] | undefined) {
    const own = { ...m.own };
    if (value === undefined) delete own[key];
    else own[key] = value;
    m.own = own;
  }

  const tokensValue = (v: number | undefined) => (v === undefined ? '' : String(v));
  function tokensInput(m: ProviderModel, key: 'context_window' | 'max_output', text: string) {
    const n = Number(text);
    setOwn(m, key, text.trim() && Number.isInteger(n) && n > 0 && n <= 100_000_000 ? n : undefined);
  }
  const flagValue = (v: boolean | undefined) => (v === undefined ? '' : v ? 'yes' : 'no');
  const flagInput = (m: ProviderModel, key: 'tools' | 'images' | 'reasoning', v: string) =>
    setOwn(m, key, v === '' ? undefined : v === 'yes');

  /** Saves the form; true when it went through. */
  async function store(): Promise<boolean> {
    try {
      // The one-model fields keep the first model, so an older version of the app still finds a model to use.
      const first = chosen[0];
      const p: SavedProvider = await providerSave({
        id,
        name,
        base_url: baseUrl,
        model: first?.id ?? '',
        sends_images: effectiveInfo(first).images !== false,
        api: first?.api ?? 'auto',
        reasoning: first?.effort ?? 'default',
        models: $state.snapshot(chosen) as ProviderModel[]
      });
      id = p.id;
      baseUrl = p.base_url;
      if (keyInput.trim()) {
        await providerKeySet(p.id, keyInput);
        keyInput = ''; // the key is not kept in the page once it is stored
        replacing = false;
      }
      await chat.refresh();
      onsaved?.(p);
      return true;
    } catch (e) {
      error = errorText(e);
      return false;
    }
  }

  async function save() {
    busy = true;
    error = '';
    note = '';
    if (await store()) {
      note = 'Saved.';
      if (id) await loadModels(id);
    }
    busy = false;
  }

  /** Saves, then sends one small request with a tool to one model; on Automatic, keeps the API that answered. */
  async function test(m: ProviderModel) {
    busy = true;
    error = '';
    note = '';
    if (await store()) {
      try {
        const r = await testConnection(tauriOpenAIIO(), { providerId: id!, model: m.id, api: m.api, reasoning: m.effort });
        const via = r.api === 'responses' ? 'the Responses API' : 'Chat Completions';
        if (m.api === 'auto' && r.api === 'responses') {
          m.api = 'responses';
          if (await store()) note = `${m.id} works, through ${via}. Its API is now set to Responses.`;
        } else {
          note = r.calledTool
            ? `${m.id} works, through ${via}, and called the test tool.`
            : `${m.id} works, through ${via}, with tools offered.`;
        }
      } catch (e) {
        error = errorText(e);
      }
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
    <div class="flex flex-wrap items-center gap-2">
      <span>Models</span>
      <button type="button" onclick={reload} disabled={busy || !id} data-testid="provider-load-models" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Find models</button>
      {#if !id}<span class="font-normal text-brand-light">Save first, then find the models this provider offers.</span>{/if}
    </div>
    <ModelChecklist
      testid="provider-models"
      {listings}
      chosen={chosen.map((m) => m.id)}
      ontoggle={toggle}
    />
  </div>

  {#if chosen.length}
    <div class="mt-3 text-xs" data-testid="provider-chosen">
      <div class="font-semibold">Switched on</div>
      <ul class="mt-1 space-y-1">
        {#each chosen as m (m.id)}
          {@const info = effectiveInfo(m)}
          <li class="rounded-lg border border-prompt-border bg-white px-3 py-2" data-testid="provider-chosen-model">
            <div class="flex flex-wrap items-center gap-2">
              <span class="min-w-0 flex-1 truncate text-sm font-semibold">{m.id}</span>
              <span class="flex flex-wrap gap-1">
                {#each infoChips(info) as c (c)}<span class="rounded bg-cream px-1.5 text-[11px] text-brand-light">{c}</span>{/each}
              </span>
              <button type="button" onclick={() => (open = open === m.id ? null : m.id)} aria-expanded={open === m.id} data-testid="provider-model-settings" class="rounded-lg border border-prompt-border bg-cream px-2 py-0.5 text-xs font-semibold hover:bg-sage">Settings</button>
              {#if !editmameiAi}
                <button type="button" onclick={() => void test(m)} disabled={busy || !name.trim() || !baseUrl.trim()} data-testid="provider-test" class="rounded-lg border border-prompt-border bg-cream px-2 py-0.5 text-xs font-semibold hover:bg-sage disabled:opacity-40">Test</button>
              {/if}
            </div>
            {#if open === m.id}
              <div class="mt-2 grid gap-2 sm:grid-cols-2" data-testid="provider-model-panel">
                <label class="font-semibold">
                  Context window (tokens)
                  <input type="number" min="1" value={tokensValue(m.own.context_window)} placeholder={m.reported.context_window ? `${m.reported.context_window} (reported)` : 'Not reported'} oninput={(e) => tokensInput(m, 'context_window', e.currentTarget.value)} data-testid="provider-model-context" class={field} />
                </label>
                <label class="font-semibold">
                  Longest reply (tokens)
                  <input type="number" min="1" value={tokensValue(m.own.max_output)} placeholder={m.reported.max_output ? `${m.reported.max_output} (reported)` : 'Not reported'} oninput={(e) => tokensInput(m, 'max_output', e.currentTarget.value)} data-testid="provider-model-output" class={field} />
                </label>
                {#each [['tools', 'Calls tools'], ['images', 'Sees photos'], ['reasoning', 'Reasons']] as const as [key, label] (key)}
                  <label class="font-semibold">
                    {label}
                    <select value={flagValue(m.own[key])} onchange={(e) => flagInput(m, key, e.currentTarget.value)} data-testid="provider-model-{key}" class={field}>
                      <option value="">{m.reported[key] === undefined ? 'Not reported' : `As reported (${m.reported[key] ? 'yes' : 'no'})`}</option>
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                    </select>
                  </label>
                {/each}
                {#if !editmameiAi}
                  <label class="font-semibold">
                    API
                    <select bind:value={m.api} data-testid="provider-api" class={field}>
                      {#each API_CHOICES as c (c.value)}<option value={c.value}>{c.label}</option>{/each}
                    </select>
                  </label>
                  <label class="font-semibold">
                    Reasoning effort
                    <select bind:value={m.effort} data-testid="provider-reasoning" class={field}>
                      {#each REASONING_SETTINGS as r (r.value)}<option value={r.value}>{r.label}</option>{/each}
                    </select>
                  </label>
                {/if}
              </div>
              <p class="mt-2 text-brand-light">
                Blank uses what the provider's list said. "Sees photos" off keeps photos out of the conversation for a
                text-only model. The context window sets the chat's memory meter; the longest reply is for your
                reference.{#if !editmameiAi}
                  Automatic uses Chat Completions and moves to Responses when the provider asks for it; Test shows what works.{/if}
              </p>
            {/if}
          </li>
        {/each}
      </ul>
      <p class="mt-1 text-brand-light">Save keeps the models and their settings.</p>
    </div>
  {/if}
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

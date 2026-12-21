<script lang="ts">
  // Adds or edits one OpenAI-compatible provider: a name, an address and one key, then the models to switch on from
  // its list. The key goes straight to the keychain through Rust and is never shown again: a saved key shows as
  // "Key saved" with Replace and Remove. Each switched-on model keeps what the list reported, and the person's own
  // settings (context, tools, images, API, effort) win over it. Save needs a key (unless the address is this
  // computer) and at least one model, and closes the form. A new provider stored only to show its models or test one
  // is removed again by Cancel, Escape or leaving the page.
  import { onDestroy, untrack } from 'svelte';
  import { errorText } from '../errors';
  import { chat } from './chat.svelte';
  import { aiSettings, saveAiSettings } from './settings.svelte';
  import {
    API_CHOICES,
    PROVIDER_PRESETS,
    REASONING_SETTINGS,
    isEditmameiAiBase,
    isLocalBase,
    testConnection,
    type ModelInfo,
    type ModelListing,
    type ProviderModel,
    type SavedProvider
  } from './openai';
  import { providerKeyClear, providerKeySet, providerModels, providerRemove, providerSave, tauriOpenAIIO } from './openai-tauri';
  import { keychainName } from '../guidance';
  import { effectiveInfo, infoChips, modelLabel, newProviderModel, withReported } from './models';
  import { canListModels, destinationNote, saveBlocker } from './providerForm';
  import ModelChecklist from './ModelChecklist.svelte';

  let {
    initial,
    suggested = [],
    onclose,
    onsaved,
    onpending
  }: {
    initial: { id?: string; name: string; base_url: string; models: ProviderModel[] };
    /** Models to offer before the provider's own list is shown (none of them ticked). */
    suggested?: ModelListing[];
    onclose: () => void;
    /** Called when Save stores the provider. */
    onsaved?: (p: SavedProvider) => void;
    /** A new provider stored before Save (to list its models or test one), or null once saved or removed again. */
    onpending?: (id: string | null) => void;
  } = $props();

  let id = $state(untrack(() => initial.id));
  let name = $state(untrack(() => initial.name));
  let baseUrl = $state(untrack(() => initial.base_url));
  /** The models switched on, in the order the chat's menu lists them. */
  let chosen = $state<ProviderModel[]>(untrack(() => $state.snapshot(initial.models) as ProviderModel[]));
  let keyInput = $state('');
  let replacing = $state(false);
  let listings = $state<ModelListing[]>(untrack(() => [...suggested]));
  /** The switched-on model whose settings are open, or null. */
  let open = $state<string | null>(null);
  let note = $state('');
  let error = $state('');
  let busy = $state(false);
  /** A known service's address is tucked under a disclosure; a blank or custom one is shown. */
  const knownAddress = untrack(() => PROVIDER_PRESETS.some((p) => p.baseUrl === initial.base_url));

  /** The address as last stored, so showing the models first stores a changed one. */
  let storedUrl = untrack(() => initial.base_url);
  /** This form stored a new provider before Save: Cancel removes it again. */
  let provisional = false;

  const editmameiAi = $derived(isEditmameiAiBase(baseUrl));
  const keySaved = $derived(!!id && !!chat.providerKeys[id]);
  const showKeyField = $derived(!keySaved || replacing);
  const check = $derived({
    name,
    baseUrl,
    keyRequired: !isLocalBase(baseUrl),
    keyTyped: !!keyInput.trim(),
    keySaved
  });
  const blocker = $derived(saveBlocker({ ...check, models: chosen.length }));
  const canList = $derived(canListModels(check));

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

  let stored: SavedProvider | null = null;

  /** Stores the form as it is; true when it went through. */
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
      if (!id) {
        provisional = true;
        onpending?.(p.id);
      }
      id = p.id;
      baseUrl = p.base_url;
      storedUrl = p.base_url;
      if (keyInput.trim()) {
        await providerKeySet(p.id, keyInput);
        keyInput = ''; // the key is not kept in the page once it is stored
        replacing = false;
      }
      await chat.refresh();
      stored = p;
      return true;
    } catch (e) {
      error = errorText(e);
      return false;
    }
  }

  /** Save: stores the provider and closes the form. */
  async function save() {
    if (blocker) return;
    busy = true;
    error = '';
    note = '';
    if (await store()) {
      provisional = false;
      onpending?.(null);
      if (stored) onsaved?.(stored);
      busy = false;
      onclose();
      return;
    }
    busy = false;
  }

  /** Cancel (or Escape): closes the form; a provider stored only to list its models or test one is removed again. */
  export async function cancel() {
    if (busy) return;
    if (provisional && id) {
      busy = true;
      try {
        await providerRemove(id);
      } catch {
        // already gone
      }
      await chat.refresh();
      busy = false;
    }
    provisional = false;
    onpending?.(null);
    onclose();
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

  let confirmingKey = $state(false);

  /** Escape: closes the key question first, then the form. */
  export async function back() {
    if (confirmingKey) confirmingKey = false;
    else await cancel();
  }

  async function removeKey() {
    confirmingKey = false;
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

  // Leaving the page with the form open is a Cancel: a provider stored only to list its models goes again.
  onDestroy(() => {
    if (provisional && id) void providerRemove(id).catch(() => {}).then(() => chat.refresh());
  });

  /** Shows the models the provider offers. A new provider, a first key or a changed address is stored first. */
  async function listModels() {
    if (!canList) return;
    busy = true;
    error = '';
    note = '';
    if (!id || (keyInput.trim() && !keySaved) || baseUrl !== storedUrl) {
      if (!(await store())) {
        busy = false;
        return;
      }
    }
    if (id) await loadModels(id);
    busy = false;
  }

  const field = 'mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal';
</script>

<div class="mt-3" data-testid="provider-editor">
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
        <button type="button" onclick={() => (confirmingKey = true)} disabled={busy || confirmingKey} data-testid="provider-key-remove" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Remove</button>
      </div>
      {#if confirmingKey}
        <div class="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-ochre bg-cream px-3 py-2 font-normal" data-testid="provider-key-remove-confirm">
          <span class="min-w-0 flex-1">Remove the key? {name || 'This provider'} stays here, but the chat can't use it until you add a key again.</span>
          <button type="button" onclick={removeKey} disabled={busy} data-testid="provider-key-remove-yes" class="rounded-lg bg-terracotta-ink px-3 py-1 text-xs font-semibold text-white disabled:opacity-50">Remove key</button>
          <button type="button" onclick={() => (confirmingKey = false)} data-testid="provider-key-remove-no" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage">Keep it</button>
        </div>
      {/if}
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
          Stored in {keychainName()}. This app never shows it again.{isLocalBase(baseUrl) ? ' A provider on this computer may not need one.' : ''}
        {/if}
      </span>
    {/if}
  </div>

  <div class="mt-3 text-xs font-semibold">
    <div class="flex flex-wrap items-center gap-2">
      <span>Models</span>
      <button type="button" onclick={listModels} disabled={busy || !canList} data-testid="provider-load-models" class="rounded-lg border border-prompt-border bg-white px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-40">Show available models</button>
      {#if !canList}<span class="font-normal text-brand-light" data-testid="provider-list-hint">{check.keyRequired && !check.keyTyped && !check.keySaved ? 'Paste your API key, then show the models it offers.' : 'Enter the name and address, then show the models it offers.'}</span>{/if}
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
          {@const label = modelLabel(m.id, listings.find((l) => l.id === m.id)?.name)}
          <li class="rounded-lg border border-prompt-border bg-white px-3 py-2" data-testid="provider-chosen-model">
            <div class="flex flex-wrap items-center gap-2">
              <span class="min-w-0 flex-1 truncate">
                <span class="block truncate text-sm font-semibold">{label}</span>
                {#if label !== m.id}<span class="block truncate font-mono text-[11px] text-brand-light">{m.id}</span>{/if}
              </span>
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
                  Conversation memory (tokens)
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
                text-only model. Conversation memory sets the chat's memory meter; the longest reply is for your
                reference.{#if !editmameiAi}
                  Automatic uses Chat Completions and moves to Responses when the provider asks for it; Test shows what works.{/if}
              </p>
            {/if}
          </li>
        {/each}
      </ul>
    </div>
  {/if}
  {#if editmameiAi}
    <label class="mt-3 flex items-start gap-2 text-xs font-semibold">
      <input type="checkbox" bind:checked={aiSettings.editmameiAiLightTools} onchange={() => saveAiSettings()} data-testid="provider-light-tools" class="mt-0.5" />
      <span>
        Shorter tool instructions
        <span class="block font-normal text-brand-light">Leaves more of the conversation memory for your chat, and answers sooner.</span>
      </span>
    </label>
  {/if}
  <p class="mt-3 text-xs text-brand-light" data-testid="provider-destination">{destinationNote(baseUrl)}</p>

  <div class="mt-3 flex flex-wrap items-center gap-3">
    <button
      type="button"
      onclick={save}
      disabled={busy || !!blocker}
      data-testid="provider-save"
      class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Save</button
    >
    <button type="button" onclick={() => void cancel()} disabled={busy} data-testid="provider-close" class="rounded-lg border border-prompt-border bg-white px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-40">Cancel</button>
    <span class="text-xs" data-testid="provider-status" role="status">
      {#if error}<span class="text-terracotta-ink">{error}</span>
      {:else if note}<span class="text-brand-light">{note}</span>
      {:else if blocker}<span class="text-brand-light" data-testid="provider-save-blocker">{blocker}</span>{/if}
    </span>
  </div>
</div>

<script lang="ts">
  import { onMount } from 'svelte';
  import { getVersion } from '@tauri-apps/api/app';
  import AiModelsSettings from '../lib/chat/AiModelsSettings.svelte';
  import { chat } from '../lib/chat/chat.svelte';
  import {
    getSettings,
    setConfig,
    updateCheck,
    updateInstall,
    type SettingsFile,
    type UpdateInfo
  } from '../lib/cli';

  let settings = $state<SettingsFile | null>(null);
  let error = $state('');
  let saving = $state('');
  let version = $state('');

  let checking = $state(false);
  let installing = $state(false);
  let update = $state<UpdateInfo | null>(null);
  let updateNote = $state('');

  async function load() {
    try {
      settings = await getSettings();
      error = '';
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  onMount(() => {
    void load();
    void getVersion().then((v) => (version = v));
  });

  type Toggle = { key: string; label: string; hint: string; get: (s: SettingsFile) => boolean };
  const toggles: Toggle[] = [
    {
      key: 'telemetry.usage',
      label: 'Usage statistics',
      hint: 'Content-free counts that help find problems.',
      get: (s) => s.telemetry.usage
    },
    {
      key: 'telemetry.diagnostics',
      label: 'Diagnostic detail',
      hint: 'Sanitized error detail. Off unless you turn it on.',
      get: (s) => s.telemetry.diagnostics
    },
    {
      key: 'update_check',
      label: 'Tell AI apps about new engine versions',
      hint: 'One anonymous request to the public npm registry at startup.',
      get: (s) => s.update_check
    },
    {
      key: 'privacy.send_previews_to_llm',
      label: 'Let the AI see previews',
      hint: 'Allows tools to return image previews to your AI app.',
      get: (s) => s.privacy.send_previews_to_llm
    }
  ];

  async function flip(t: Toggle) {
    if (!settings) return;
    saving = t.key;
    try {
      await setConfig(t.key, !t.get(settings));
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    saving = '';
  }

  async function setEditor(value: string) {
    saving = 'editor';
    try {
      await setConfig('editor', value as SettingsFile['editor']);
      await load();
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    saving = '';
  }

  async function check() {
    checking = true;
    updateNote = '';
    update = null;
    try {
      update = await updateCheck();
      if (!update) updateNote = 'You are on the latest version.';
    } catch (e) {
      updateNote = 'Could not check for updates: ' + (e instanceof Error ? e.message : String(e));
    }
    checking = false;
  }

  /** Asked before an install that would close a chat with messages in it (the chat is not saved). */
  let confirmingInstall = $state(false);

  function askInstall() {
    if (chat.messages.length || chat.busy) confirmingInstall = true;
    else void install();
  }

  async function install() {
    confirmingInstall = false;
    installing = true;
    updateNote = 'Downloading and installing. The app will restart.';
    try {
      await updateInstall();
    } catch (e) {
      updateNote = 'Update failed: ' + (e instanceof Error ? e.message : String(e));
      installing = false;
    }
  }
</script>

<h1 class="text-3xl font-bold tracking-tight">Settings</h1>
<p class="mt-2 text-brand-light">Saved to your Editmamei settings file, shared with the engine.</p>

{#if error}<p class="mt-4 text-sm text-terracotta-ink">{error}</p>{/if}

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt" data-testid="settings-list">
  {#if settings}
    {#each toggles as t (t.key)}
      <div class="flex items-center justify-between gap-4 border-b border-prompt-border px-5 py-4 last:border-b-0">
        <div>
          <div class="text-sm font-semibold">{t.label}</div>
          <div class="text-xs text-brand-light">{t.hint}</div>
        </div>
        <button
          type="button"
          role="switch"
          aria-label={t.label}
          aria-checked={t.get(settings)}
          data-key={t.key}
          disabled={saving !== ''}
          onclick={() => flip(t)}
          class="relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-60 {t.get(settings)
            ? 'bg-brand'
            : 'bg-prompt-border'}"
        >
          <span
            class="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform {t.get(settings)
              ? 'translate-x-5'
              : ''}"
          ></span>
        </button>
      </div>
    {/each}
    <div class="flex items-center justify-between gap-4 px-5 py-4">
      <div>
        <div class="text-sm font-semibold">Editor</div>
        <div class="text-xs text-brand-light">Which editor Editmamei drives. Auto picks what it finds.</div>
      </div>
      <select
        aria-label="Editor"
        value={settings.editor}
        disabled={saving !== ''}
        onchange={(e) => setEditor(e.currentTarget.value)}
        class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
      >
        <option value="auto">Auto</option>
        <option value="photoshop">Photoshop</option>
        <option value="gimp">GIMP</option>
      </select>
    </div>
  {:else}
    <p class="px-5 py-4 text-sm text-brand-light">Loading...</p>
  {/if}
</section>

<AiModelsSettings />

<h2 class="mt-10 text-xl font-bold tracking-tight">About and updates</h2>
<section class="mt-4 rounded-xl border border-prompt-border bg-prompt p-5" data-testid="about">
  <dl class="grid grid-cols-2 gap-y-1 text-sm">
    <dt class="text-brand-light">Editmamei Desktop</dt>
    <dd class="font-medium" data-testid="app-version">{version || '...'}</dd>
  </dl>
  <div class="mt-4 flex flex-wrap items-center gap-2">
    <button
      type="button"
      disabled={checking || installing}
      onclick={check}
      class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
    >
      {checking ? 'Checking...' : 'Check for updates'}
    </button>
    {#if update}
      <button
        type="button"
        disabled={installing}
        onclick={askInstall}
        data-testid="update-install"
        class="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-brand hover:brightness-95 disabled:opacity-40"
      >
        Install version {update.version} and restart
      </button>
    {/if}
  </div>
  {#if confirmingInstall}
    <div class="mt-3 rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="update-confirm">
      <p>This closes your chat. The conversation is not saved. Install and restart anyway?</p>
      <div class="mt-2 flex gap-2">
        <button
          type="button"
          data-testid="update-confirm-yes"
          onclick={install}
          class="rounded-lg bg-terracotta-ink px-3 py-1.5 text-xs font-semibold text-white">Install and restart</button
        >
        <button
          type="button"
          onclick={() => (confirmingInstall = false)}
          class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold">Not now</button
        >
      </div>
    </div>
  {/if}
  {#if update}
    <p class="mt-3 text-sm" data-testid="update-available">
      Version {update.version} is available (you have {update.current}).
    </p>
    {#if update.notes}<p class="mt-1 text-xs text-brand-light">{update.notes}</p>{/if}
  {/if}
  {#if updateNote}<p class="mt-3 text-sm text-brand-light" data-testid="update-note">{updateNote}</p>{/if}
</section>

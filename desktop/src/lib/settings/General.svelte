<script lang="ts">
  import { errorText } from '../errors';
  import { onMount } from 'svelte';
  import {
    getSettings,
    setConfig,
    type SettingsFile
  } from '../cli';
  import { openPrivacyPage } from '../telemetry';
  import { chat } from '../chat/chat.svelte';
  import { chatsDeleteAll, historyPrefs, setKeepHistory } from '../chat/history.svelte';

  let confirmDelete = $state(false);
  let historyMsg = $state('');

  async function deleteAllChats() {
    chat.detachHistory();
    try {
      await chatsDeleteAll();
      historyMsg = 'Saved chats deleted.';
    } catch (e) {
      historyMsg = errorText(e);
    }
    confirmDelete = false;
  }

  let settings = $state<SettingsFile | null>(null);
  let error = $state('');
  let saving = $state('');

  async function load() {
    try {
      settings = await getSettings();
      error = '';
    } catch (e) {
      error = errorText(e);
    }
  }
  onMount(() => {
    void load();
  });

  type Toggle = {
    key: string;
    label: string;
    hint: string;
    link?: boolean;
    /** Kept off while offline mode is on. */
    offline?: boolean;
    get: (s: SettingsFile) => boolean;
  };
  const toggles: Toggle[] = [
    {
      key: 'offline',
      label: 'Offline mode',
      hint: 'Keeps usage statistics, diagnostic detail and update checks off, so Editmamei contacts nothing on its own. Anything you set up yourself, like an online AI model, Connect or a Pro license, still connects. An engine already running, here or in an AI app, follows it from its next start.',
      get: (s) => s.offline === true
    },
    {
      key: 'telemetry.usage',
      label: 'Usage statistics',
      hint: 'Content-free counts that help find problems. Also covers how this app itself is used, such as screens opened and how chat runs end, never what you type.',
      link: true,
      offline: true,
      get: (s) => s.telemetry.usage
    },
    {
      key: 'telemetry.diagnostics',
      label: 'Diagnostic detail',
      hint: 'Sanitized error detail. Off unless you turn it on.',
      offline: true,
      get: (s) => s.telemetry.diagnostics
    },
    {
      key: 'update_check',
      label: 'Tell AI apps about new engine versions',
      hint: 'One anonymous request to the public npm registry at startup.',
      offline: true,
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
      error = errorText(e);
    }
    saving = '';
  }

  async function setEditor(value: string) {
    saving = 'editor';
    try {
      await setConfig('editor', value as SettingsFile['editor']);
      await load();
    } catch (e) {
      error = errorText(e);
    }
    saving = '';
  }
</script>

<h2 class="text-xl font-bold tracking-tight">General</h2>
<p class="mt-1 text-sm text-brand-light">Saved to your Editmamei settings file, shared with the engine.</p>

{#if error}<p class="mt-4 text-sm text-terracotta-ink">{error}</p>{/if}

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt" data-testid="settings-list">
  {#if settings}
    {#each toggles as t (t.key)}
      <div class="flex items-center justify-between gap-4 border-b border-prompt-border px-5 py-4 last:border-b-0">
        <div>
          <div class="text-sm font-semibold">{t.label}</div>
          <div class="text-xs text-brand-light">{t.hint}</div>
          {#if t.offline && settings.offline}
            <div class="mt-1 text-xs font-medium text-brand" data-testid="offline-locked">Off while offline mode is on.</div>
          {/if}
          {#if t.link}
            <button
              type="button"
              data-testid="privacy-link"
              onclick={() => void openPrivacyPage().catch(() => {})}
              class="mt-1 text-xs font-medium text-brand underline hover:text-brand-light"
            >
              What is sent: the privacy policy
            </button>
          {/if}
        </div>
        <button
          type="button"
          role="switch"
          aria-label={t.label}
          aria-checked={t.get(settings)}
          data-key={t.key}
          disabled={saving !== '' || (t.offline === true && settings.offline === true)}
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

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt" data-testid="settings-chat-history">
  <div class="flex items-center justify-between gap-4 border-b border-prompt-border px-5 py-4">
    <div>
      <div class="text-sm font-semibold">Keep chat history on this computer</div>
      <div class="text-xs text-brand-light">
        Chats are saved only on this computer. Turning this off stops saving new chats. Chats already saved stay until you delete them.
      </div>
    </div>
    <button
      type="button"
      role="switch"
      aria-label="Keep chat history on this computer"
      aria-checked={historyPrefs.keep}
      data-testid="keep-history"
      onclick={() => setKeepHistory(!historyPrefs.keep)}
      class="relative h-6 w-11 shrink-0 rounded-full transition-colors {historyPrefs.keep ? 'bg-brand' : 'bg-prompt-border'}"
    >
      <span class="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform {historyPrefs.keep ? 'translate-x-5' : ''}"></span>
    </button>
  </div>
  <div class="flex items-center justify-between gap-4 px-5 py-4">
    <div class="text-xs text-brand-light" data-testid="history-message">{historyMsg}</div>
    {#if confirmDelete}
      <div class="flex shrink-0 items-center gap-2 text-xs">
        <span class="text-brand-light">Delete every saved chat?</span>
        <button type="button" onclick={() => void deleteAllChats()} data-testid="delete-chats-confirm" class="rounded-lg bg-terracotta-ink px-3 py-1.5 font-semibold text-white hover:brightness-95">Delete</button>
        <button type="button" onclick={() => (confirmDelete = false)} class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 font-semibold hover:bg-sage">Cancel</button>
      </div>
    {:else}
      <button
        type="button"
        onclick={() => ((confirmDelete = true), (historyMsg = ''))}
        data-testid="delete-chats"
        class="shrink-0 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage">Delete all saved chats</button
      >
    {/if}
  </div>
</section>

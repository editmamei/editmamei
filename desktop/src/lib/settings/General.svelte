<script lang="ts">
  import { errorText } from '../errors';
  import { onMount } from 'svelte';
  import {
    getSettings,
    setConfig,
    type SettingsFile
  } from '../cli';
  import { openPrivacyPage } from '../telemetry';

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

  type Toggle = { key: string; label: string; hint: string; link?: boolean; get: (s: SettingsFile) => boolean };
  const toggles: Toggle[] = [
    {
      key: 'telemetry.usage',
      label: 'Usage statistics',
      hint: 'Content-free counts that help find problems. Also covers how this app itself is used, such as screens opened and how chat runs end, never what you type.',
      link: true,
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

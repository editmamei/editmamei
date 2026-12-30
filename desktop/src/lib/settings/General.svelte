<script lang="ts">
  import { errorText } from '../errors';
  import { onMount } from 'svelte';
  import {
    getSettings,
    resetSettings,
    setConfig,
    settingsUnreadable,
    type SettingsFile
  } from '../cli';
  import { isLinux } from '../guidance';
  import EngineTwo from './EngineTwo.svelte';
  import EditorRow from './EditorRow.svelte';
  import { isMissing } from '../default-editor';
  import { editorPinOptions } from '../editor-pin';
  import { engine } from '../engine.svelte';
  import { openPrivacyPage } from '../telemetry';
  import { chat } from '../chat/chat.svelte';
  import { chatsDeleteAll, chatsList, historyPrefs, setKeepHistory } from '../chat/history.svelte';
  import { afterOfflineNote, rememberBeforeOffline, takeBeforeOffline, type OfflineKey } from './offline';
  import { updates } from '../updates.svelte';
  import { launchCheckLock } from './launch-check';
  import { aiSettings, hasHiddenCharacters, isExportDir, saveAiSettings } from '../chat/settings.svelte';
  import { grantableFolder } from '../chat/tools';
  import { checkFolder, chatExportDir, userHome } from '../chat/workdir';

  const linux = isLinux();

  let confirmDelete = $state(false);
  let historyMsg = $state('');
  let savedChats = $state<number | null>(null);

  async function countChats() {
    try {
      savedChats = (await chatsList()).length;
    } catch {
      savedChats = null;
    }
  }
  onMount(() => void countChats());

  /** Off: nothing new is written. When chats are already saved, offer to delete them too (the same confirm as below). */
  function switchSaving(keep: boolean) {
    setKeepHistory(keep);
    historyMsg = '';
    confirmDelete = false;
    if (keep) {
      historyMsg = 'Saving is on. New chats are saved after each reply.';
    } else if (savedChats) {
      historyMsg = 'Saving is off. Delete the chats already saved too?';
      confirmDelete = true;
    } else {
      historyMsg = 'Saving is off. New chats are not saved.';
    }
  }

  async function deleteAllChats() {
    chat.detachHistory();
    try {
      await chatsDeleteAll();
      historyMsg = 'Saved chats deleted.';
    } catch (e) {
      historyMsg = errorText(e);
    }
    confirmDelete = false;
    await countChats();
  }

  let settings = $state<SettingsFile | null>(null);
  let error = $state('');
  /** What the engine or the log said, shown only behind Details. */
  let errorDetail = $state('');
  let saving = $state('');
  let unreadable = $state(false);
  let resetting = $state(false);

  function fail(e: unknown, plain: string) {
    error = plain;
    errorDetail = errorText(e);
  }

  async function checkUnreadable() {
    unreadable = await settingsUnreadable().catch(() => false);
  }

  async function load() {
    try {
      settings = await getSettings();
      // The rest of the app follows the file, also after a reset or a change made elsewhere.
      engine.pinnedEditor = settings.editor;
      engine.defaultEditor = settings.default_editor ?? 'auto';
      error = '';
      errorDetail = '';
    } catch (e) {
      fail(e, 'The settings could not be read. Try again.');
    }
    await checkUnreadable();
    // Offline mode and an unreadable file stop the check for app updates too.
    await updates.refresh();
  }

  async function resetSettingsFile() {
    resetting = true;
    try {
      await resetSettings();
      await load();
    } catch (e) {
      fail(e, 'The settings could not be reset. Try again.');
    }
    resetting = false;
  }

  /** The sentence for a setting that would not change; the raw text goes behind Details. */
  async function failedChange(e: unknown) {
    await checkUnreadable();
    fail(
      e,
      unreadable
        ? "Your settings file can't be read, so nothing could be changed. Use Reset settings above."
        : 'That setting could not be changed. Try again.'
    );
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
      key: 'telemetry.features',
      label: 'Feature names',
      hint: 'Shares the names of the editing features Editmamei uses, so the most used ones get the most care. No files, text or scripts are sent.',
      offline: true,
      get: (s) => s.telemetry.features === true
    },
    {
      key: 'telemetry.diagnostics',
      label: 'Diagnostic detail',
      hint: 'When a tool fails, also sends the error text, with file paths shortened to the file name. The text can name a layer or repeat a value a tool was given. Sent only if you turn this on.',
      link: true,
      offline: true,
      get: (s) => s.telemetry.diagnostics
    },
    {
      key: 'update_check',
      label: 'Tell AI apps about new engine versions',
      hint: 'When the engine starts, it checks once, anonymously, whether a newer version is out, and tells your AI app.',
      offline: true,
      get: (s) => s.update_check
    },
    {
      key: 'privacy.send_previews_to_llm',
      label: 'Let the AI see previews',
      hint: 'Tools can show your AI a small picture of the image, so it can check its own work.',
      get: (s) => s.privacy.send_previews_to_llm
    }
  ];

  let offlineNote = $state('');
  const labelOf = (k: OfflineKey) => toggles.find((t) => t.key === k)?.label ?? k;

  async function flip(t: Toggle) {
    if (!settings) return;
    saving = t.key;
    offlineNote = '';
    try {
      if (t.key === 'offline') {
        if (!settings.offline) {
          rememberBeforeOffline(settings);
          await setConfig('offline', true);
        } else {
          await setConfig('offline', false);
          const before = takeBeforeOffline();
          for (const k of before ?? []) await setConfig(k, true);
          offlineNote = afterOfflineNote(before, labelOf);
        }
      } else {
        await setConfig(t.key, !t.get(settings));
      }
      await load();
    } catch (e) {
      await failedChange(e);
    }
    saving = '';
  }

  /** The export folder as typed; saved when it is a full path (or empty, for Downloads). */
  let exportDraft = $state(aiSettings.exportDir);
  let exportMsg = $state('');
  let downloads = $state('');
  /** The folder was refused by the check (not there, a file, a system folder, a hidden character). */
  let exportRefused = $state(false);
  const exportValid = $derived(isExportDir(exportDraft) && !exportRefused);
  const HIDDEN_TEXT = 'That path has a line break or another hidden character in it. Type it again.';

  function pasteExport(e: ClipboardEvent) {
    if (!hasHiddenCharacters(e.clipboardData?.getData('text/plain') ?? '')) return;
    e.preventDefault();
    exportRefused = true;
    exportMsg = HIDDEN_TEXT;
  }

  onMount(() => {
    void chatExportDir('').then((d) => (downloads = d ?? ''));
  });

  async function saveExportDir(value: string) {
    exportDraft = value;
    exportRefused = false;
    if (!isExportDir(value)) {
      exportMsg = 'Type a full folder path, like C:\\Users\\you\\Pictures or /Users/you/Pictures.';
      return;
    }
    if (value.trim()) {
      try {
        await checkFolder(value.trim());
      } catch (e) {
        exportRefused = true;
        exportMsg = errorText(e);
        return;
      }
    }
    aiSettings.exportDir = value.trim();
    saveAiSettings();
    exportMsg = value.trim() ? 'Saved. The chat saves new files there.' : 'Saved. The chat saves new files in Downloads.';
  }

  /** The working folder as typed; saved when it is empty (none) or a full path below the home folder, never home itself. */
  let workDraft = $state(aiSettings.workFolder);
  let workMsg = $state('');
  let home = $state<string | null>(null);
  let workRefused = $state(false);
  const workValid = $derived(!workRefused && (!workDraft.trim() || (isExportDir(workDraft) && grantableFolder(workDraft.trim(), home))));

  function pasteWork(e: ClipboardEvent) {
    if (!hasHiddenCharacters(e.clipboardData?.getData('text/plain') ?? '')) return;
    e.preventDefault();
    workRefused = true;
    workMsg = HIDDEN_TEXT;
  }

  onMount(() => {
    void userHome().then((h) => (home = h));
  });

  async function saveWorkFolder(value: string) {
    workDraft = value;
    workRefused = false;
    const v = value.trim();
    if (v && !isExportDir(v)) {
      workMsg = 'Type a full folder path, like C:\\Users\\you\\Pictures\\Editing or /Users/you/Pictures/Editing.';
      return;
    }
    if (v && !grantableFolder(v, home)) {
      workMsg = 'Pick a folder inside your home folder, like Pictures or a project folder. Your whole home folder, a drive or a folder above them is too wide.';
      return;
    }
    if (v) {
      try {
        await checkFolder(v);
      } catch (e) {
        workRefused = true;
        workMsg = errorText(e);
        return;
      }
    }
    aiSettings.workFolder = v;
    saveAiSettings();
    workMsg = v
      ? 'Saved. New messages in the chat can open and save files in this folder without asking.'
      : 'Saved. Every file the chat opens now asks first.';
  }

  const pinOptions = $derived(
    editorPinOptions({
      photoshopFound: engine.photoshopFound,
      gimpFound: engine.gimpFound,
      photocraftFound: engine.photocraftFound,
      linux,
      saved: settings?.editor ?? 'auto'
    })
  );

  async function setEditor(value: string) {
    saving = 'editor';
    try {
      await engine.setEditorPin(value as SettingsFile['editor']);
      await load();
    } finally {
      saving = '';
    }
  }
</script>

<h2 class="text-xl font-bold tracking-tight">General</h2>
<p class="mt-1 text-sm text-brand-light">
  Saved on this computer. The editing engine follows them too, here and in your AI apps.
</p>

{#if unreadable}
  <div class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-terracotta/40 bg-terracotta/10 p-3 text-sm text-terracotta-ink" role="alert" data-testid="settings-unreadable">
    <p class="font-medium">Your settings file can't be read, so every option is off. Reset puts the usual settings back, with usage statistics and feature details off; you can turn them on in General.</p>
    <button
      type="button"
      onclick={() => void resetSettingsFile()}
      disabled={resetting}
      data-testid="settings-reset"
      class="shrink-0 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-40"
      >Reset settings</button
    >
  </div>
{/if}
{#if error}
  <div class="mt-4 text-sm text-terracotta-ink" role="alert" data-testid="settings-error">
    <p>{error}</p>
    {#if errorDetail}
      <details class="mt-1">
        <summary class="cursor-pointer text-xs">Details</summary>
        <pre class="mt-1 max-h-40 overflow-auto text-xs whitespace-pre-wrap">{errorDetail}</pre>
      </details>
    {/if}
  </div>
{/if}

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
              onclick={() => void openPrivacyPage('usage').catch(() => {})}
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
    {#if updates.settings}
      {@const lock = launchCheckLock(updates.settings.blocked)}
      <div class="flex items-center justify-between gap-4 border-b border-prompt-border px-5 py-4" data-testid="launch-check">
        <div>
          <div class="text-sm font-semibold">Check for app updates</div>
          <div class="text-xs text-brand-light">
            When this app opens, and once a day while it stays open, it asks downloads.editmamei.com whether a newer version
            of Editmamei Desktop is out, with no install ID. It asks you before it installs anything. With this off, you can still press Check for updates in
            Updates and about.
          </div>
          {#if lock}<div class="mt-1 text-xs font-medium text-brand" data-testid="launch-check-locked">{lock}</div>{/if}
          {#if updates.settingError}
            <div class="mt-1 text-xs text-terracotta-ink" role="alert">{updates.settingError}</div>
          {/if}
        </div>
        <button
          type="button"
          role="switch"
          aria-label="Check for app updates"
          aria-checked={updates.settings.on && !lock}
          data-testid="launch-check-switch"
          disabled={saving !== '' || updates.saving || lock !== ''}
          onclick={() => void updates.choose(!updates.settings?.on)}
          class="relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-60 {updates.settings.on && !lock
            ? 'bg-brand'
            : 'bg-prompt-border'}"
        >
          <span
            class="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform {updates.settings.on && !lock
              ? 'translate-x-5'
              : ''}"
          ></span>
        </button>
      </div>
    {/if}
    <EditorRow
      label="Editors to use"
      help="Which editors Editmamei may work in. The one a photo opens in is the default editor, below. A new choice counts once the engine starts again: Restart engine is under Setup and repair."
      options={pinOptions}
      missing={isMissing(pinOptions, settings.editor) ? 'It is not on this computer now, so nothing can be edited until you choose another one or install it.' : ''}
      value={settings.editor}
      testid="editors-to-use"
      save={setEditor}
    />
  {:else}
    <p class="px-5 py-4 text-sm text-brand-light">Loading...</p>
  {/if}
</section>
{#if offlineNote}
  <p class="mt-2 text-sm text-brand-light" role="status" data-testid="offline-note">{offlineNote}</p>
{/if}

<EngineTwo />

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt" data-testid="settings-chat-history">
  <div class="flex items-center justify-between gap-4 border-b border-prompt-border px-5 py-4">
    <div>
      <div class="text-sm font-semibold">Save chats</div>
      <div class="text-xs text-brand-light">
        Chats are saved only on this computer, the newest 100 with their pictures, so you can open them again. Turning this
        off stops saving new chats; you choose whether the saved ones go too.
      </div>
    </div>
    <button
      type="button"
      role="switch"
      aria-label="Save chats"
      aria-checked={historyPrefs.keep}
      data-testid="keep-history"
      onclick={() => switchSaving(!historyPrefs.keep)}
      class="relative h-6 w-11 shrink-0 rounded-full transition-colors {historyPrefs.keep ? 'bg-brand' : 'bg-prompt-border'}"
    >
      <span class="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform {historyPrefs.keep ? 'translate-x-5' : ''}"></span>
    </button>
  </div>
  <div class="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
    <div class="min-w-0">
      <div class="text-sm font-semibold" data-testid="saved-chats-count">
        {savedChats === null ? 'Saved chats' : savedChats === 0 ? 'No saved chats' : `Saved chats: ${savedChats}`}
      </div>
      {#if historyMsg}<div class="text-xs text-brand-light" data-testid="history-message">{historyMsg}</div>{/if}
    </div>
    {#if confirmDelete}
      <div class="flex shrink-0 items-center gap-2 text-xs">
        <span class="text-brand-light"
          >{savedChats === 1 ? 'Delete the saved chat?' : savedChats ? `Delete all ${savedChats} saved chats?` : 'Delete every saved chat?'}</span
        >
        <button type="button" onclick={() => void deleteAllChats()} data-testid="delete-chats-confirm" class="rounded-lg bg-terracotta-ink px-3 py-1.5 font-semibold text-white hover:brightness-95">Delete</button>
        <button type="button" onclick={() => ((confirmDelete = false), (historyMsg = historyPrefs.keep ? '' : 'Saving is off. The saved chats stay until you delete them.'))} class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 font-semibold hover:bg-sage">Cancel</button>
      </div>
    {:else}
      <button
        type="button"
        onclick={() => ((confirmDelete = true), (historyMsg = ''))}
        disabled={savedChats === 0}
        data-testid="delete-chats"
        class="shrink-0 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:cursor-default disabled:bg-cream disabled:text-brand/45"
        >Delete all saved chats</button
      >
    {/if}
  </div>
</section>

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="settings-export-dir">
  <label for="export-dir" class="text-sm font-semibold">Save exports to</label>
  <div class="text-xs text-brand-light">
    Where the chat saves the files you ask for. It can save new files here without asking, but never opens files from here
    without asking. Leave it empty to use your Downloads folder{downloads ? ` (${downloads})` : ''}. The folder must already
    exist.
  </div>
  <div class="mt-2 flex items-center gap-2">
    <input
      id="export-dir"
      type="text"
      spellcheck="false"
      value={exportDraft}
      placeholder={downloads || 'Downloads'}
      oninput={(e) => ((exportDraft = e.currentTarget.value), (exportMsg = ''), (exportRefused = false))}
      onchange={(e) => void saveExportDir(e.currentTarget.value)}
      onpaste={pasteExport}
      data-testid="export-dir"
      class="min-w-0 flex-1 rounded-lg border bg-white px-3 py-1.5 font-mono text-xs {exportValid
        ? 'border-prompt-border'
        : 'border-terracotta-ink'}"
    />
    <button
      type="button"
      onclick={() => void saveExportDir('')}
      disabled={!aiSettings.exportDir && !exportDraft}
      data-testid="export-dir-reset"
      class="shrink-0 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-40"
      >Use Downloads</button
    >
  </div>
  {#if exportMsg}<div class="mt-1 text-xs {exportValid ? 'text-brand-light' : 'text-terracotta-ink'}" data-testid="export-dir-message">{exportMsg}</div>{/if}
</section>

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt px-5 py-4" data-testid="settings-work-folder">
  <label for="work-folder" class="text-sm font-semibold">Working folder</label>
  <div class="text-xs text-brand-light">
    The chat can open and save files in this folder, and in the folders inside it, without asking. Opening or saving a file
    anywhere else, and replacing a file that already exists, asks you first, whichever approval setting you use. Leave it
    empty to be asked about every file you open. Opening or developing a raw photo can add a settings file (.xmp) beside it.
  </div>
  <div class="mt-2 flex items-center gap-2">
    <input
      id="work-folder"
      type="text"
      spellcheck="false"
      value={workDraft}
      placeholder="None"
      oninput={(e) => ((workDraft = e.currentTarget.value), (workMsg = ''), (workRefused = false))}
      onchange={(e) => void saveWorkFolder(e.currentTarget.value)}
      onpaste={pasteWork}
      data-testid="work-folder"
      class="min-w-0 flex-1 rounded-lg border bg-white px-3 py-1.5 font-mono text-xs {workValid
        ? 'border-prompt-border'
        : 'border-terracotta-ink'}"
    />
    <button
      type="button"
      onclick={() => void saveWorkFolder('')}
      disabled={!aiSettings.workFolder && !workDraft}
      data-testid="work-folder-clear"
      class="shrink-0 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-40"
      >Clear</button
    >
  </div>
  {#if workMsg}<div class="mt-1 text-xs {workValid ? 'text-brand-light' : 'text-terracotta-ink'}" data-testid="work-folder-message">{workMsg}</div>{/if}
</section>

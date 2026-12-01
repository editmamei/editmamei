<script lang="ts">
  import { errorText } from '../errors';
  import { onMount } from 'svelte';
  import { getVersion } from '@tauri-apps/api/app';
  import { chat } from '../chat/chat.svelte';
  import { updateCheck, updateInstall, type UpdateInfo } from '../cli';

  let version = $state('');
  let checking = $state(false);
  let installing = $state(false);
  let update = $state<UpdateInfo | null>(null);
  let updateNote = $state('');

  onMount(() => void getVersion().then((v) => (version = v)));

  async function check() {
    checking = true;
    updateNote = '';
    update = null;
    try {
      update = await updateCheck();
      if (!update) updateNote = 'You are on the latest version.';
    } catch (e) {
      updateNote = errorText(e);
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
      updateNote = errorText(e);
      installing = false;
    }
  }
</script>

<h2 class="text-xl font-bold tracking-tight">Updates and about</h2>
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

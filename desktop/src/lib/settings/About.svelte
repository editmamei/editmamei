<script lang="ts">
  import { errorText } from '../errors';
  import { onMount } from 'svelte';
  import { getVersion } from '@tauri-apps/api/app';
  import { openWebsite } from '../cli';
  import InstallUpdate from '../InstallUpdate.svelte';
  import { updates } from '../updates.svelte';

  let version = $state('');
  let websiteNote = $state('');

  async function website() {
    websiteNote = '';
    try {
      await openWebsite();
    } catch (e) {
      websiteNote = errorText(e);
    }
  }

  onMount(() => void getVersion().then((v) => (version = v)));
</script>

<h2 class="text-xl font-bold tracking-tight">Updates and about</h2>
<section class="mt-4 rounded-xl border border-prompt-border bg-prompt p-5" data-testid="about">
  <dl class="grid grid-cols-2 gap-y-1 text-sm">
    <dt class="text-brand-light">Editmamei Desktop</dt>
    <dd class="font-medium" data-testid="app-version">{version || '...'}</dd>
    <dt class="text-brand-light">Publisher</dt>
    <dd class="font-medium" data-testid="app-publisher">Editmamei</dd>
    <dt class="text-brand-light">Website</dt>
    <dd>
      <button
        type="button"
        onclick={website}
        data-testid="app-website"
        class="font-medium text-brand underline underline-offset-2 hover:text-brand-light">editmamei.com</button
      >
    </dd>
  </dl>
  {#if websiteNote}<p class="mt-2 text-sm text-brand-light">{websiteNote}</p>{/if}
  <div class="mt-4 flex flex-wrap items-center gap-2">
    <button
      type="button"
      disabled={updates.checking || updates.installing}
      onclick={() => void updates.check()}
      data-testid="update-check"
      class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
    >
      {updates.checking ? 'Checking...' : 'Check for updates'}
    </button>
  </div>
  {#if updates.update}
    <p class="mt-3 text-sm" data-testid="update-available">
      Version {updates.update.version} is available (you have {updates.update.current}).
    </p>
    {#if updates.update.notes}<p class="mt-1 text-xs whitespace-pre-line text-brand-light">{updates.update.notes}</p>{/if}
    <div class="mt-3"><InstallUpdate /></div>
  {/if}
  {#if updates.note}<p class="mt-3 text-sm text-brand-light" data-testid="update-note">{updates.note}</p>{/if}
  <p class="mt-4 text-xs text-brand-light" data-testid="app-copyright">© 2026 Editmamei</p>
</section>

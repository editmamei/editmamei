<script lang="ts">
  import { onMount } from 'svelte';
  import { engine } from '../lib/engine.svelte';
  import {
    connectDownload,
    expiryLabel,
    listConnectPhotos,
    sizeLabel,
    type DownloadItem,
    type PhotoLists
  } from '../lib/connect';
  import { connectLinkState as link } from '../lib/connect-state.svelte';
  import { nav } from '../lib/nav.svelte';

  let loading = $state(false);
  let error = $state('');
  let photos = $state<PhotoLists | null>(null);
  /** The url of the download being fetched and opened. */
  let opening = $state<string | null>(null);
  let notice = $state('');

  const sentence = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  async function load() {
    loading = true;
    error = '';
    try {
      photos = await listConnectPhotos();
    } catch (e) {
      error = sentence(e);
      photos = null;
      // A sign-in that ended shows the link prompt again.
      await link.noteFailure();
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void engine.connect();
    void link.refresh().then(() => {
      if (link.status?.linked) void load();
    });
  });

  async function openInEditor(d: DownloadItem) {
    opening = d.url;
    error = '';
    notice = '';
    try {
      const path = await connectDownload(d.url);
      await engine.ready();
      const editor = engine.editor;
      const out = await engine.callTool(editor === 'GIMP' ? 'gimp_open_document' : 'ps_open_document', { file_path: path });
      if (out.isError) throw new Error(out.text || `${editor} could not open the photo. Make sure it is open, then try again.`);
      notice = `Opened ${d.name} in ${editor}. It is saved at ${path}.`;
    } catch (e) {
      error = sentence(e);
    } finally {
      opening = null;
    }
  }

  async function linkNow() {
    await link.link();
    if (link.status?.linked) await load();
  }
</script>

<div class="flex items-center justify-between">
  <h1 class="text-3xl font-bold tracking-tight">From Editmamei Connect</h1>
  {#if link.status?.linked}
    <button
      type="button"
      data-testid="connect-refresh"
      disabled={loading}
      onclick={load}
      class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-50"
    >
      {loading ? 'Loading...' : 'Refresh'}
    </button>
  {/if}
</div>
<p class="mt-1 text-sm text-brand-light">Your edited photos on Editmamei Connect, ready to open in {engine.editor}.</p>

{#if link.status === null}
  {#if link.error}
    <div class="mt-6 max-w-xl" data-testid="connect-check-error">
      <p class="text-sm text-terracotta-ink">Could not check your Editmamei Connect link: {link.error}</p>
      <button
        type="button"
        data-testid="connect-retry"
        onclick={() => void link.refresh().then(() => (link.status?.linked ? load() : undefined))}
        class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light"
      >
        Try again
      </button>
    </div>
  {:else}
    <p class="mt-6 text-sm text-brand-light">Checking...</p>
  {/if}
{:else if !link.status.linked}
  <div class="mt-6 max-w-xl rounded-xl border border-prompt-border bg-prompt p-5" data-testid="connect-link-prompt">
    <p class="text-sm font-medium">Link your Editmamei Connect account to see your photos here.</p>
    {#if link.status.message}
      <p class="mt-1 text-sm text-terracotta-ink" data-testid="connect-message">{link.status.message}</p>
    {/if}
    <div class="mt-4 flex gap-3">
      <button
        type="button"
        data-testid="connect-link"
        disabled={link.linking}
        onclick={linkNow}
        class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
      >
        {link.linking ? 'Waiting for your browser...' : 'Link Editmamei Connect'}
      </button>
      <button
        type="button"
        onclick={() => (nav.current = 'account')}
        class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
      >
        Account
      </button>
    </div>
    {#if link.linking}
      <button
        type="button"
        data-testid="connect-cancel"
        onclick={() => link.cancel()}
        class="mt-3 rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage"
      >
        Cancel
      </button>
    {/if}
    {#if link.error}
      <p class="mt-3 text-sm text-terracotta-ink">{link.error}</p>
    {/if}
  </div>
{:else}
  {#if error}
    <p class="mt-4 text-sm text-terracotta-ink" data-testid="connect-error">{error}</p>
  {/if}
  {#if notice}
    <p class="mt-4 text-sm font-medium" data-testid="connect-notice">{notice}</p>
  {/if}

  {#if photos}
    <section class="mt-6">
      <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Edited photos</div>
      {#if photos.downloads.length === 0}
        <p class="mt-2 text-sm text-brand-light" data-testid="connect-no-downloads">
          None to download right now. Export a photo on Editmamei Connect and it appears here.
        </p>
      {/if}
      <ul class="mt-2 max-w-2xl space-y-2" data-testid="connect-downloads">
        {#each photos.downloads as d (d.url)}
          <li class="flex items-center justify-between gap-3 rounded-xl border border-prompt-border bg-prompt p-3">
            <div class="min-w-0">
              <div class="truncate text-sm font-semibold">{d.name}</div>
              <div class="text-xs text-brand-light">{expiryLabel(d.expiresAt)}</div>
            </div>
            <button
              type="button"
              disabled={opening !== null}
              data-testid="open-in-photoshop"
              onclick={() => openInEditor(d)}
              class="shrink-0 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
            >
              {opening === d.url ? 'Opening...' : `Open in ${engine.editor}`}
            </button>
          </li>
        {/each}
      </ul>
    </section>

    <section class="mt-8">
      <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Originals you uploaded</div>
      <p class="mt-2 text-sm text-brand-light" data-testid="connect-originals-note">
        To bring an original here, export it on Editmamei Connect first.
      </p>
      {#if photos.uploads.length}
        <ul class="mt-2 max-w-2xl space-y-1 text-sm" data-testid="connect-uploads">
          {#each photos.uploads as u, i (i)}
            <li class="flex justify-between gap-3 text-brand-light">
              <span class="truncate">{u.name}</span>
              <span class="shrink-0 text-xs">{u.format}{u.bytes ? ', ' + sizeLabel(u.bytes) : ''}</span>
            </li>
          {/each}
        </ul>
      {:else}
        <p class="mt-1 text-xs text-brand-light">No uploads right now (each lasts 24 hours).</p>
      {/if}
    </section>
  {:else if loading}
    <p class="mt-6 text-sm text-brand-light">Loading...</p>
  {/if}
{/if}

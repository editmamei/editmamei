<script lang="ts">
  import { errorText } from '../lib/errors';
  import { onMount, untrack } from 'svelte';
  import { engine } from '../lib/engine.svelte';
  import type { EditorName } from '../lib/tool-names';
  import {
    connectDownload,
    expiryLabel,
    listConnectPhotos,
    sizeLabel,
    type DownloadItem,
    type PhotoLists
  } from '../lib/connect';
  import { connectLinkState as link } from '../lib/connect-state.svelte';
  import SignIn from '../lib/SignIn.svelte';
  import PlanLink from '../lib/PlanLink.svelte';
  import Preview from '../lib/Preview.svelte';
  import PhotoFolder from '../lib/PhotoFolder.svelte';
  import { remote } from '../lib/remote-state.svelte';
  import { stored, storedFile, type StoredPhoto } from '../lib/stored.svelte';
  import OpenIn from '../lib/OpenIn.svelte';
  import StoredPhotos from '../lib/StoredPhotos.svelte';

  let loading = $state(false);
  let error = $state('');
  let photos = $state<PhotoLists | null>(null);
  /** What is being fetched and opened: the url of a download, or the id of a stored photo. */
  let opening = $state<string | null>(null);

  /** A photo to open: its file on this computer is fetched once the editor is known. */
  interface Wanted {
    key: string;
    name: string;
    file: () => Promise<string>;
    /** What to say after it, about an edit of it. */
    after?: string;
  }
  let asking = $state.raw<{ photo: Wanted; choices: EditorName[] } | null>(null);
  let notice = $state('');

  /** The photos of the account can be a folder on this computer. */
  const hasFolder = $derived(!!remote.status?.photo_folder);
  /** The folder goes on without a sign-in, so it can always be turned off. */
  const folderOn = $derived(hasFolder && remote.status?.photo_folder?.stage !== 'off');

  const sentence = errorText;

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

  function refresh() {
    void load();
    // The folder says when the account has changed. Without one, nothing does.
    if (!hasFolder && remote.shown && remote.status?.linked) void stored.load();
  }

  onMount(() => {
    void engine.connect();
    void link.refresh();
    void remote.ask();
  });

  // The photos load once the account is linked (at start, or when it is linked just now) and clear when it is unlinked.
  let loadedFor = false;
  $effect(() => {
    const linked = !!link.status?.linked;
    if (linked && !loadedFor) {
      loadedFor = true;
      void untrack(load);
    } else if (!linked && link.status !== null) {
      loadedFor = false;
      photos = null;
      notice = '';
      if (asking) opening = asking = null;
    }
  });

  /** Asks which editor, unless there is only one. */
  async function open(photo: Wanted) {
    if (opening !== null) return;
    opening = photo.key;
    error = '';
    notice = '';
    try {
      const choices = await engine.openChoices();
      if (choices.length > 1) asking = { photo, choices };
      else await openWith(photo, choices[0]!);
    } catch (e) {
      error = sentence(e);
    } finally {
      if (!asking) opening = null;
    }
  }

  async function openWith(photo: Wanted, editor: EditorName) {
    asking = null;
    opening = photo.key;
    try {
      const path = await photo.file();
      await engine.openFile(path, editor);
      // Nothing says when GIMP or PhotoCraft has its window up.
      notice = `${editor === 'Photoshop' ? 'Opened' : 'Opening'} ${photo.name} in ${editor}. It is saved at ${path}.${photo.after ? ` ${photo.after}` : ''}`;
    } catch (e) {
      error = sentence(e);
    } finally {
      opening = null;
    }
  }

  const openDownload = (d: DownloadItem) => open({ key: d.url, name: d.name, file: () => connectDownload(d.url) });
  const openStored = (p: StoredPhoto) =>
    open({
      key: p.id,
      name: p.name,
      file: () => storedFile(p.id),
      ...(p.here ? {} : { after: 'This is a copy. To keep your edit in your account, save it, then add it here.' })
    });
</script>

<div class="flex items-center justify-between">
  <h1 class="text-3xl font-bold tracking-tight">Cloud photos</h1>
  {#if link.status?.linked}
    <button
      type="button"
      data-testid="connect-refresh"
      disabled={loading}
      onclick={refresh}
      class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-50"
    >
      {loading ? 'Loading...' : 'Refresh'}
    </button>
  {/if}
</div>
<p class="mt-1 text-sm text-brand-light">
  {#if link.linked && remote.shown && hasFolder}
    The photos in your Editmamei account, on this computer and ready to open in your editor. Opening them here uses no credits.
  {:else}
    The photos you edited with Editmamei in the cloud, in the web chat or an AI app, ready to open in your editor.
    Opening them here uses no credits.
  {/if}
</p>

{#if notice}
  <p class="mt-4 text-sm font-medium" role="status" data-testid="connect-notice">{notice}</p>
{/if}

{#if link.status?.linked && error}
  <p class="mt-4 text-sm text-terracotta-ink" role="alert" data-testid="connect-error">{error}</p>
{/if}
{#if asking}
  {@const { photo, choices } = asking}
  <OpenIn
    name={photo.name}
    {choices}
    onpick={(editor) => void openWith(photo, editor)}
    onclose={() => {
      if (asking) opening = asking = null;
    }}
  />
{/if}

{#if remote.status?.added}
  <p class="mt-4 max-w-2xl text-sm" role="status" data-testid="photos-added">{remote.status.added}</p>
{/if}
{#if folderOn || (link.linked && remote.shown && !remote.storagePreview)}
  <PhotoFolder />
{:else}
  {@const why = remote.folderError || remote.status?.photo_folder?.message}
  {#if why}<p class="mt-4 max-w-2xl text-sm text-terracotta-ink" role="status" data-testid="photo-folder-message">{why}</p>{/if}
{/if}
{#if remote.toAdd}
  <section class="mt-6 max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5" data-testid="photos-add-computer">
    <p class="text-sm">To see the photos you keep in your account here, add this computer to it. Your browser may open so you can sign in.</p>
    <div class="mt-3 flex gap-2">
      <button
        type="button"
        data-testid="photos-add-computer-yes"
        disabled={!!remote.busy}
        onclick={() => void remote.call('remote_folder_sign_in')}
        class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50">Add this computer</button
      >
      {#if remote.busy === 'remote_folder_sign_in'}
        <button
          type="button"
          data-testid="photos-add-computer-cancel"
          onclick={() => void remote.call('remote_folder_sign_in_cancel')}
          class="rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage">Cancel</button
        >
      {/if}
    </div>
    {#if remote.folderError}<p class="mt-3 text-sm text-terracotta-ink" role="alert" data-testid="photos-add-computer-error">{remote.folderError}</p>{/if}
  </section>
{/if}
{#if link.linked && remote.status?.linked}<StoredPhotos open={(p) => void openStored(p)} {opening} tell={(said) => (notice = said)} />{/if}

{#if !link.status}
  <div class="mt-6"><SignIn /></div>
{:else if !link.linked}
  <Preview kind="photos">
    <p class="mb-4 text-sm">Sign in to your Editmamei account to see your cloud photos here.</p>
    <SignIn />
  </Preview>
{/if}

{#if link.status?.linked}
  {#if photos}
    <section class="mt-8">
      <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Exported in the last 24 hours</div>
      {#if photos.downloads.length === 0}
        <p class="mt-2 text-sm text-brand-light" data-testid="connect-no-downloads">
          None to download right now. When you export a photo in the cloud, it appears here.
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
              data-testid="open-download"
              aria-label="Open {d.name} in an editor"
              onclick={() => void openDownload(d)}
              class="shrink-0 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
            >
              {opening === d.url ? 'Opening...' : 'Open in...'}
            </button>
          </li>
        {/each}
      </ul>
    </section>

    {#if !stored.storage}
      <section class="mt-8">
        <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Originals you uploaded</div>
        <p class="mt-2 text-sm text-brand-light" data-testid="connect-originals-note">
          To bring an original here, export it in the cloud first.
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
    {/if}
  {:else if loading}
    <p class="mt-6 text-sm text-brand-light">Loading...</p>
  {/if}
{/if}

{#if remote.storagePreview && (stored.storage === false || !remote.status?.linked)}
  <Preview kind="photos">
    <PlanLink text="Your plan does not include photo storage. With it, photos stay in your account and show up here." />
  </Preview>
{/if}

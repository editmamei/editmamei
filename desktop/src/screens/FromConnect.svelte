<script lang="ts">
  import { errorText } from '../lib/errors';
  import { onMount, untrack } from 'svelte';
  import { account, openAccountPage } from '../lib/account.svelte';
  import { engine } from '../lib/engine.svelte';
  import type { EditorName } from '../lib/tool-names';
  import { connectDownload, expiryLabel, listConnectPhotos, sizeLabel, type DownloadItem, type PhotoLists } from '../lib/connect';
  import { connectLinkState as link } from '../lib/connect-state.svelte';
  import { askLibrary, libraryFile, sentenceOf, whyNot } from '../lib/library';
  import OpenIn from '../lib/OpenIn.svelte';
  import PhotoFolder from '../lib/PhotoFolder.svelte';
  import type { Place } from '../lib/photos-door';
  import PhotosFrame from '../lib/PhotosFrame.svelte';
  import PlanLink from '../lib/PlanLink.svelte';
  import Preview from '../lib/Preview.svelte';
  import { remote } from '../lib/remote-state.svelte';
  import { signIn } from '../lib/sign-in';
  import SignIn from '../lib/SignIn.svelte';

  type Tab = 'photos' | 'exports' | 'folder';
  let chosen = $state<Tab>('photos');

  let loading = $state(false);
  let error = $state('');
  let notice = $state('');
  let photos = $state<PhotoLists | null>(null);
  /** What is being fetched and opened: the url of a download, or the id of a photo. */
  let opening = $state<string | null>(null);
  /** The question which editor opens it. */
  let asking = $state.raw<{ name: string; choices: EditorName[]; answer: (editor: EditorName | null) => void } | null>(null);
  let frame: PhotosFrame | undefined = $state();

  /** The photos of the account can be a folder on this computer. */
  const folder = $derived(remote.status?.photo_folder ?? null);
  /** The folder goes on without a sign-in, so it can always be turned off. */
  const folderOn = $derived(!!folder && folder.stage !== 'off');
  const tabs = $derived<{ id: Tab; label: string }[]>([
    ...(link.linked && remote.hasStorage ? [{ id: 'photos' as const, label: 'Photos' }] : []),
    ...(link.linked ? [{ id: 'exports' as const, label: 'Recent edits' }] : []),
    ...(folder && (folderOn || (link.linked && remote.hasStorage)) ? [{ id: 'folder' as const, label: 'In File Explorer' }] : [])
  ]);
  const tab = $derived(tabs.some((t) => t.id === chosen) ? chosen : tabs[0]?.id);
  /** The folder asks or says something, and another tab is open. */
  const folderWaits = $derived(tab !== 'folder' && tabs.some((t) => t.id === 'folder') && !!(folder?.message || folder?.question || folder?.found || folder?.left_count || remote.folderError));

  async function load() {
    const mine = account.era;
    loading = true;
    error = '';
    try {
      const all = await listConnectPhotos();
      // Someone else is signed in by now, and gets their own.
      if (mine === account.era) photos = all;
    } catch (e) {
      if (mine !== account.era) return;
      error = errorText(e);
      photos = null;
      // A sign-in that ended shows the link prompt again.
      await link.noteFailure();
    } finally {
      loading = false;
      if (mine !== account.era && tab === 'exports') void load();
    }
  }

  function refresh() {
    if (tab === 'exports') void load();
    else frame?.refresh();
  }

  onMount(() => {
    void engine.connect();
    void link.refresh();
    void remote.ask();
  });

  // Read when they are first looked at, and gone with the sign-in.
  $effect(() => {
    if (tab === 'exports' && !photos) untrack(() => void (loading || load()));
  });
  let of = untrack(() => account.era);
  $effect(() => {
    if (account.era === of && link.linked) return;
    of = account.era;
    photos = null;
    notice = '';
    error = '';
    untrack(() => asking?.answer(null));
  });

  const chooseEditor = (name: string, choices: EditorName[]) =>
    new Promise<EditorName | null>((done) => {
      asking = {
        name,
        choices,
        answer: (editor) => {
          asking = null;
          done(editor);
        }
      };
    });

  /** Opens a photo in the editor the person says, unless there is only one. Its file is fetched once that is known. */
  async function open(key: string, name: () => Promise<string>, file: () => Promise<{ path: string; here: boolean }>, after = '') {
    if (opening !== null) return;
    opening = key;
    error = '';
    notice = '';
    try {
      const [called, choices] = await Promise.all([name(), engine.openChoices()]);
      const editor = choices.length > 1 ? await chooseEditor(called, choices) : choices[0]!;
      if (!editor) return;
      const { path, here } = await file();
      await engine.openFile(path, editor);
      // Nothing says when GIMP or PhotoCraft has its window up.
      notice = `${editor === 'Photoshop' ? 'Opened' : 'Opening'} ${called} in ${editor}. It is saved at ${path}.${here ? '' : after}`;
    } catch (e) {
      error = sentenceOf(e);
    } finally {
      opening = null;
    }
  }

  const openDownload = (d: DownloadItem) =>
    open(
      d.url,
      async () => d.name,
      async () => ({ path: await connectDownload(d.url), here: false })
    );

  const openPhoto = (id: string) =>
    open(
      id,
      async () => {
        const said = await askLibrary('photo', { id });
        if (!said.ok) throw new Error(whyNot(said.error));
        return (said.photo as { name?: string } | undefined)?.name ?? 'the photo';
      },
      () => libraryFile(id),
      ' This is a copy. To keep your edit in your account, save it, then add it here.'
    );

  async function visit(to: Place) {
    if (to === 'edits') chosen = 'exports';
    else if (to === 'links') await openAccountPage('photo-links');
    else {
      await link.noteFailure();
      // Signed out, this page asks by itself.
      if (link.linked) await signIn();
    }
  }

  function say(sentence: string) {
    notice = '';
    error = sentence;
  }

  const plain = 'rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-50';
</script>

<div class="flex w-full flex-1 flex-col" data-testid="page">
  <div class="flex items-center justify-between">
    <h1 class="text-3xl font-bold tracking-tight">Cloud photos</h1>
    {#if link.linked && tab !== 'folder'}
      <button type="button" data-testid="connect-refresh" disabled={loading} onclick={refresh} class={plain}>{loading ? 'Loading...' : 'Refresh'}</button>
    {/if}
  </div>
  <p class="mt-1 text-sm text-brand-light">The photos in your Editmamei account, ready to open in your editor. Opening them here uses no credits.</p>

  {#if tabs.length > 1}
    <div role="group" aria-label="Parts of this page" class="mt-4 flex flex-wrap gap-2" data-testid="photo-tabs">
      {#each tabs as t (t.id)}
        <button
          type="button"
          aria-pressed={tab === t.id}
          data-testid="photo-tab-{t.id}"
          onclick={() => (chosen = t.id)}
          class="rounded-full border px-4 py-1.5 text-sm font-semibold {tab === t.id ? 'border-brand bg-brand text-accent' : 'border-prompt-border bg-cream hover:bg-sage'}"
        >
          {t.label}
        </button>
      {/each}
    </div>
  {/if}

  {#if notice}<p class="mt-4 text-sm font-medium" role="status" data-testid="connect-notice">{notice}</p>{/if}
  {#if link.linked && error}<p class="mt-4 text-sm text-terracotta-ink" role="alert" data-testid="connect-error">{error}</p>{/if}
  {#if remote.status?.added}<p class="mt-4 max-w-2xl text-sm" role="status" data-testid="photos-added">{remote.status.added}</p>{/if}
  {#if remote.notAdded?.era === account.era}
    <p class="mt-4 max-w-2xl text-sm text-terracotta-ink" role="status" data-testid="photos-not-added">
      {remote.notAdded.sentence}
      <button type="button" onclick={() => (remote.notAdded = null)} class="ml-1 font-semibold underline">OK</button>
    </p>
  {/if}
  {#if folderWaits}
    <p class="mt-4 text-sm" role="status" data-testid="photo-folder-waits">
      {remote.folderError || folder?.message || 'Your photo folder has a question for you.'}
      <button type="button" onclick={() => (chosen = 'folder')} class="ml-1 font-semibold underline">Look at the folder</button>
    </p>
  {:else if tab !== 'folder' && (remote.folderError || folder?.message)}
    <p class="mt-4 max-w-2xl text-sm text-terracotta-ink" role="status" data-testid="photo-folder-message">{remote.folderError || folder?.message}</p>
  {/if}

  {#if asking}
    <OpenIn name={asking.name} choices={asking.choices} onpick={(editor) => asking?.answer(editor)} onclose={() => asking?.answer(null)} />
  {/if}

  {#if tab === 'folder'}<PhotoFolder />{/if}

  {#if !link.status}
    <div class="mt-6"><SignIn /></div>
  {:else if !link.linked}
    <Preview kind="photos">
      <p class="mb-4 text-sm">Sign in to your Editmamei account to see your cloud photos here.</p>
      <SignIn />
    </Preview>
  {:else if remote.hasStorage}
    <!-- It stays while another part is looked at, so photos on their way and the open album do. Another sign-in begins anew. -->
    <div class="mt-4 flex flex-1 flex-col {tab === 'photos' ? '' : 'hidden'}">
      {#key account.era}
        <PhotosFrame bind:this={frame} active={tab === 'photos'} open={openPhoto} {visit} {say} />
      {/key}
    </div>
  {/if}

  {#if tab === 'exports'}
    {#if photos}
      <section class="mt-6">
        <h2 class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Exported in the last 24 hours</h2>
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

      {#if !remote.hasStorage}
        <section class="mt-8">
          <h2 class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Originals you uploaded</h2>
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

  {#if remote.storagePreview}
    <Preview kind="photos">
      <PlanLink text="Your plan does not include photo storage. With it, photos stay in your account and show up here." />
    </Preview>
  {/if}
</div>

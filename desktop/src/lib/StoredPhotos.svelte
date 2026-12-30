<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { getCurrentWebview } from '@tauri-apps/api/webview';
  import { adding, pickPhotos, takesDrops } from './adding.svelte';
  import { sizeLabel } from './connect';
  import { errorText } from './errors';
  import { remote } from './remote-state.svelte';
  import { saveStored, stored, type StoredPhoto } from './stored.svelte';

  let { open, opening, tell }: {
    open: (p: StoredPhoto) => void;
    /** The id of the photo that is being opened. */
    opening: string | null;
    tell: (notice: string) => void;
  } = $props();

  let saving = $state<string | null>(null);
  let picking = $state(false);
  let dragging = $state(false);
  let error = $state('');

  const folder = $derived(remote.status?.photo_folder ?? null);
  /** While the folder is on, a photo is opened from there, so that an edit of it goes back to the account. */
  const folderOn = $derived(!!folder && folder.stage !== 'off');

  // Read when the page opens, and again whenever the folder has seen the account change or is turned on or off.
  $effect(() => {
    void folder?.rev;
    void folder?.stage;
    untrack(() => void stored.load());
  });

  async function save(p: StoredPhoto) {
    saving = p.id;
    error = '';
    try {
      const at = await saveStored(p);
      if (at) tell(`Downloaded ${p.name}. It is saved at ${at}.`);
    } catch (e) {
      error = errorText(e);
    } finally {
      saving = null;
    }
  }

  async function pick() {
    if (picking) return;
    picking = true;
    error = '';
    let paths: string[] = [];
    try {
      paths = await pickPhotos();
    } catch (e) {
      error = errorText(e);
    } finally {
      picking = false;
    }
    await adding.add(paths);
  }

  onMount(() => {
    stored.shown = true;
    return () => (stored.shown = false);
  });

  onMount(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    const listening = (async () =>
      getCurrentWebview().onDragDropEvent((ev) => {
        const p = ev.payload;
        const can = takesDrops();
        if (p.type === 'enter' || p.type === 'over') dragging = can;
        else {
          dragging = false;
          if (p.type === 'drop' && can) void adding.add(p.paths);
        }
      }))();
    listening
      .then((u) => (gone ? u() : (unlisten = u)))
      .catch(() => {
        // No drop target outside the app window (tests); the button still works.
      });
    return () => {
      gone = true;
      unlisten?.();
    };
  });

  const day = (at: number) => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const plural = (n: number) => (n === 1 ? '1 photo' : `${n} photos`);
</script>

{#if stored.storage !== false || stored.error}
  <section class="mt-8" data-testid="stored">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h2 class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Kept in your account</h2>
      {#if stored.storage}
        <button type="button" data-testid="stored-add" onclick={() => void pick()} class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light">
          Add photos
        </button>
      {/if}
    </div>
    {#if stored.storage}
      <p
        data-testid="stored-drop"
        class="mt-2 rounded-lg border border-dashed px-4 py-3 text-sm {dragging ? 'border-ochre bg-sage font-semibold' : 'border-prompt-border text-brand-light'}"
      >
        {dragging ? 'Drop the photos to add them to your account.' : 'You can also drop photos on this page. Each can be up to 100 MB.'}
      </p>
    {/if}
    {#if adding.busy}
      <p class="mt-2 text-sm" role="status" data-testid="stored-adding">
        Adding {adding.done + 1} of {adding.total}: {adding.name}
        {#if adding.total > adding.done + 1}
          <button type="button" data-testid="stored-adding-stop" onclick={() => adding.stop()} class="ml-2 font-semibold underline">Stop after this one</button>
        {/if}
      </p>
    {:else if adding.added}
      <p class="mt-2 text-sm font-medium" role="status" data-testid="stored-added">Added {plural(adding.added)}.</p>
    {/if}
    {#if adding.failed.length}
      <div class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="stored-add-failed">
        <p class="font-semibold">{plural(adding.failed.length)} could not be added:</p>
        <ul class="mt-1 list-disc pl-5">
          {#each adding.failed as f, i (i)}<li><span class="font-semibold">{f.name}</span>: {f.why}</li>{/each}
        </ul>
      </div>
    {/if}
    {#if error}<p class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="stored-open-error">{error}</p>{/if}
    {#if stored.error}
      <p class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="stored-error">
        {stored.error}
        <button type="button" onclick={() => void stored.load()} class="ml-2 font-semibold underline">Try again</button>
      </p>
    {/if}
    {#if stored.photos.length}
      <ul class="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4" data-testid="stored-photos">
        {#each stored.photos as p (p.id)}
          <li class="flex flex-col overflow-hidden rounded-xl border border-prompt-border bg-prompt">
            <div class="flex aspect-[4/3] items-center justify-center bg-cream">
              {#if stored.pictured(p)}
                {#await stored.picture(p)}
                  {#if !p.small}<span class="text-xs text-brand-light">No picture yet</span>{/if}
                {:then src}
                  {#if src}<img {src} alt="" class="h-full w-full object-contain" />{:else}<span class="text-xs text-brand-light">No picture</span>{/if}
                {/await}
              {:else}
                <span class="text-xs text-brand-light">No picture</span>
              {/if}
            </div>
            <div class="flex flex-1 flex-col gap-2 p-3">
              <div class="min-w-0">
                <div class="truncate text-sm font-semibold" title={p.name}>{p.name}</div>
                <div class="truncate text-xs text-brand-light">
                  {p.original ? 'Edited, ' : ''}{day(p.added_at)}, {sizeLabel(p.bytes)}{p.album ? `, in ${p.album}` : ''}
                </div>
              </div>
              <div class="mt-auto flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="stored-open"
                  aria-label="Open {p.name} in an editor"
                  disabled={(folderOn && !p.here) || opening !== null}
                  title={folderOn && !p.here ? 'It is not in your folder yet' : undefined}
                  onclick={() => open(p)}
                  class="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
                >
                  {opening === p.id ? 'Opening...' : 'Open in...'}
                </button>
                <button
                  type="button"
                  data-testid="stored-save"
                  aria-label="Download {p.name}"
                  disabled={saving !== null}
                  onclick={() => void save(p)}
                  class="rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-50"
                >
                  {saving === p.id ? 'Downloading...' : 'Download'}
                </button>
              </div>
            </div>
          </li>
        {/each}
      </ul>
      {#if stored.next}
        <button
          type="button"
          data-testid="stored-more"
          disabled={stored.loading}
          onclick={() => void stored.more()}
          class="mt-4 rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-50"
        >
          {stored.loading ? 'Loading...' : 'Show more'}
        </button>
      {/if}
    {:else if stored.loading}
      <p class="mt-2 text-sm text-brand-light">Loading...</p>
    {:else if !stored.error}
      <p class="mt-2 text-sm text-brand-light" data-testid="stored-none">
        No photos yet. Add some here, or from your phone in Editmamei Chat{folder ? ', or put them in the folder' : ''}.
      </p>
    {/if}
  </section>
{/if}

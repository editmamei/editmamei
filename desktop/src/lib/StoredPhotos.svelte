<script lang="ts">
  import { untrack } from 'svelte';
  import { sizeLabel } from './connect';
  import { engine } from './engine.svelte';
  import { errorText } from './errors';
  import { remote } from './remote-state.svelte';
  import { stored, storedFile, type StoredPhoto } from './stored.svelte';

  let { open }: { open: (path: string, name: string) => Promise<void> } = $props();

  let opening = $state<string | null>(null);
  let error = $state('');

  const folder = $derived(remote.status?.photo_folder ?? null);

  // Read when the page opens, and again whenever the folder has seen the account change or is turned on or off.
  $effect(() => {
    void folder?.rev;
    void folder?.stage;
    untrack(() => void stored.load());
  });

  async function openHere(p: StoredPhoto) {
    opening = p.id;
    error = '';
    try {
      await open(await storedFile(p.id), p.name);
    } catch (e) {
      error = errorText(e);
    } finally {
      opening = null;
    }
  }

  const day = (at: number) => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  const why = $derived(folder?.stage === 'off' ? 'Turn on the folder above to open it here' : 'It is not in your folder yet');
</script>

{#if stored.storage !== false || stored.error}
  <section class="mt-8" data-testid="stored">
    <h2 class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Kept in your account</h2>
    {#if error}<p class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="stored-open-error">{error}</p>{/if}
    {#if stored.error}
      <p class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="stored-error">
        {stored.error}
        <button type="button" onclick={() => void stored.load()} class="ml-2 font-semibold underline">Try again</button>
      </p>
    {/if}
    {#if stored.photos.length}
      {#if !folder}
        <p class="mt-2 text-sm text-brand-light" data-testid="stored-export-first">To open one here, export it in Editmamei Chat first.</p>
      {/if}
      <ul class="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4" data-testid="stored-photos">
        {#each stored.photos as p (p.id)}
          <li class="flex flex-col overflow-hidden rounded-xl border border-prompt-border bg-prompt">
            <div class="flex aspect-[4/3] items-center justify-center bg-cream">
              {#if p.small}
                {#await stored.picture(p.id) then src}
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
              {#if folder}
                <button
                  type="button"
                  data-testid="stored-open"
                  aria-label="Open {p.name} in {engine.editor}"
                  disabled={!p.here || opening !== null}
                  title={p.here ? undefined : why}
                  onclick={() => void openHere(p)}
                  class="mt-auto rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
                >
                  {opening === p.id ? 'Opening...' : `Open in ${engine.editor}`}
                </button>
              {/if}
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
        No photos yet. Add some from your phone in Editmamei Chat{folder ? ', or put them in the folder' : ''}.
      </p>
    {/if}
  </section>
{/if}

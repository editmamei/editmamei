<script lang="ts">
  // The person's cloud photos, to choose one for the message they are writing: the Photos page of their account, in which there is
  // only looking and choosing.
  import { account } from '../account.svelte';
  import { connectLinkState as link } from '../connect-state.svelte';
  import { libraryFile, sentenceOf } from '../library';
  import PhotosFrame from '../PhotosFrame.svelte';
  import { remote } from '../remote-state.svelte';
  import SignIn from '../SignIn.svelte';

  let { onpick, onclose }: {
    /** The photo is on this computer now, at this path. */
    onpick: (path: string) => void;
    onclose: () => void;
  } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let bringing = $state(false);
  let error = $state('');

  $effect(() => {
    if (dialog && !dialog.open) dialog.showModal();
  });
  $effect(() => {
    if (!link.status) void link.refresh();
  });

  async function pick(id: string) {
    if (bringing) return;
    bringing = true;
    error = '';
    try {
      const { path } = await libraryFile(id);
      // Closed meanwhile: they chose none.
      if (dialog?.open) onpick(path);
    } catch (e) {
      error = sentenceOf(e);
    } finally {
      bringing = false;
    }
  }
</script>

<dialog
  bind:this={dialog}
  {onclose}
  aria-labelledby="cloud-picker-title"
  data-testid="cloud-picker"
  class="m-auto h-[85vh] w-[min(1000px,92vw)] rounded-2xl border border-prompt-border bg-paper p-6 text-brand shadow-xl backdrop:bg-brand-deep/50"
>
  <div class="flex h-full flex-col">
    <div class="flex items-center justify-between gap-4">
      <h2 id="cloud-picker-title" class="text-xl font-bold tracking-tight">Choose a cloud photo</h2>
      <button type="button" data-testid="cloud-picker-cancel" onclick={onclose} class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage">Cancel</button>
    </div>
    {#if bringing}<p class="mt-2 text-sm" role="status" data-testid="cloud-picker-bringing">Bringing the photo to this computer...</p>{/if}
    {#if error}<p class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="cloud-picker-error">{error}</p>{/if}
    <div class="mt-4 flex flex-1 flex-col">
      {#if !link.linked}
        <p class="mb-4 text-sm">Sign in to your Editmamei account to choose from your cloud photos.</p>
        <SignIn />
      {:else if !remote.hasStorage}
        <p class="text-sm">Your plan does not include photo storage, so there are no cloud photos to choose from.</p>
      {:else}
        {#key account.era}
          <PhotosFrame mode="pick" {pick} say={(sentence) => (error = sentence)} />
        {/key}
      {/if}
    </div>
  </div>
</dialog>

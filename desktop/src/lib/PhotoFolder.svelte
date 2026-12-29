<script lang="ts">
  import { folderQuestion, folderText, foundText, LEFT } from './remote';
  import { remote, settle } from './remote-state.svelte';

  const f = $derived(remote.status?.photo_folder ?? null);
  const asks = $derived(f?.question ? folderQuestion(f.question) : null);
  const off = $derived(f?.stage === 'off' || f?.stage === 'sign_in');

  const quiet = 'rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-50';
</script>

{#if f}
  <section class="mt-6 max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5" data-testid="photo-folder" data-stage={f.stage}>
    <div class="flex items-center justify-between gap-4">
      <div class="min-w-0">
        <h2 class="text-xs font-semibold tracking-wide text-brand/70 uppercase">In File Explorer</h2>
        <p class="mt-1 text-lg font-semibold" role="status" data-testid="photo-folder-stage">{folderText(f)}</p>
      </div>
      {#if f.stage === 'off'}
        <button
          type="button"
          data-testid="photo-folder-on"
          disabled={!remote.hasStorage || !!remote.busy || !!f.found}
          onclick={() => void remote.call('remote_folder_on')}
          class="shrink-0 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
        >
          Turn on
        </button>
      {:else if f.stage === 'sign_in'}
        <button type="button" data-testid="photo-folder-cancel" onclick={() => void remote.call('remote_folder_off')} class="{quiet} shrink-0">Cancel</button>
      {:else}
        <button type="button" data-testid="photo-folder-off" disabled={!!remote.busy} onclick={() => void remote.call('remote_folder_off')} class="{quiet} shrink-0">
          Turn off
        </button>
      {/if}
    </div>
    <p class="mt-2 truncate text-sm" title={f.folder} data-testid="photo-folder-path">{f.folder}</p>
    {#if f.stage === 'sign_in'}
      <p class="mt-2 text-sm text-brand-light">Finish signing in in your browser. This waits up to 5 minutes.</p>
    {:else if off}
      <p class="mt-2 text-sm text-brand-light" data-testid="photo-folder-about">
        {#if remote.hasStorage}
          The photos in your Editmamei account show up as files in this folder, with a folder for each album. A photo is downloaded
          when you open it, and a photo you save here goes to your account by itself.
          {remote.status?.linked ? '' : 'Your browser may open, so you can add this computer to your account.'}
        {:else}
          Your plan does not include photo storage, so there is nothing to show here.
        {/if}
      </p>
      <button type="button" data-testid="photo-folder-choose" disabled={!!remote.busy} onclick={() => void remote.call('remote_folder_choose')} class="{quiet} mt-3">
        Choose another place
      </button>
    {:else}
      <p class="mt-2 text-sm text-brand-light">
        It keeps itself up to date, also with this window closed. Photos you put in this folder are kept in your account. Saving over
        a photo keeps the original beside it. Deleting one here moves it to the trash of your account. When one is deleted in your
        account, a downloaded copy goes to the Recycle Bin, or stays if Windows cannot put it there. When you turn this
        off, photos that are only in your account leave the folder, and downloaded ones stay.
      </p>
      <button type="button" data-testid="photo-folder-open" onclick={() => void remote.call('remote_folder_open')} class="{quiet} mt-3">Open the folder</button>
    {/if}
    {#if f.message}
      <p class="mt-3 text-sm text-terracotta-ink" data-testid="photo-folder-message">{f.message}</p>
      {#if f.stage === 'waiting' && !remote.status?.linked}
        <button type="button" data-testid="photo-folder-add-again" disabled={!!remote.busy} onclick={() => void remote.call('remote_folder_sign_in')} class="{quiet} mt-2">
          Add this computer again
        </button>
        {#if remote.busy === 'remote_folder_sign_in'}
          <button type="button" data-testid="photo-folder-add-cancel" onclick={() => void remote.call('remote_folder_sign_in_cancel')} class="{quiet} mt-2">
            Cancel
          </button>
        {/if}
        <p class="mt-2 text-xs text-brand-light">Your browser may open so you can sign in. That waits up to 5 minutes.</p>
      {:else if f.stage === 'waiting'}
        <button type="button" data-testid="photo-folder-again" onclick={() => void remote.call('remote_folder_again')} class="{quiet} mt-2">Try again now</button>
      {/if}
    {/if}
    {#if remote.folderError}<p class="mt-3 text-sm text-terracotta-ink" role="alert" data-testid="photo-folder-error">{remote.folderError}</p>{/if}
    {#if f.found && off}
      {@const found = f.found}
      <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" role="alert" data-testid="photo-folder-found">
        <p>{foundText(found)}</p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="button" data-testid="photo-folder-found-add" disabled={!!remote.busy} onclick={() => void remote.mergeFolder('add', found)} class={quiet}>
            {found.photos === 1 ? 'Add it' : 'Add them'}
          </button>
          <button type="button" data-testid="photo-folder-found-inside" disabled={!!remote.busy} onclick={() => void remote.mergeFolder('inside', found)} class={quiet}>
            Use a new folder inside it
          </button>
          <button type="button" data-testid="photo-folder-found-no" disabled={!!remote.busy} onclick={() => void remote.mergeFolder('no', found)} class={quiet}>Cancel</button>
        </div>
      </div>
    {/if}
    {#if f.question && asks}
      {@const q = f.question}
      <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" role="alert" data-testid="photo-folder-question">
        <p>{asks.ask}</p>
        <div class="mt-3 flex gap-2">
          <button type="button" data-testid="photo-folder-yes" onclick={() => void remote.answerFolder(true, q)} class={quiet}>{asks.yes}</button>
          <button type="button" data-testid="photo-folder-no" onclick={() => void remote.answerFolder(false, q)} class={quiet}>{asks.no}</button>
        </div>
      </div>
    {/if}
    {#if f.left_count}
      <div class="mt-4 text-sm" data-testid="photo-folder-left">
        <div class="flex items-center justify-between gap-4">
          <p class="font-semibold">Only on this computer, not in your account:</p>
          <button type="button" data-testid="photo-folder-left-again" onclick={() => void remote.call('remote_folder_again')} class={quiet}>Try them again</button>
        </div>
        <ul class="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
          {#each f.left as l (l.file)}
            <li>{l.file}<span class="block text-xs text-brand-light">{LEFT[l.why]}</span></li>
          {/each}
        </ul>
        {#if f.left_count > f.left.length}<p class="mt-2 text-xs text-brand-light">And {f.left_count - f.left.length} more.</p>{/if}
      </div>
    {/if}
    {#if !off}
      <label class="mt-4 flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          class="mt-1"
          data-testid="photo-folder-at-login"
          checked={f.at_login}
          disabled={!!remote.busy}
          onchange={(e) =>
            void settle(e.currentTarget, remote.setFolderAtLogin(e.currentTarget.checked), () => remote.status?.photo_folder?.at_login)}
        />
        <span
          >Start when you sign in to Windows<span class="block text-xs text-brand-light"
            >No window opens. Photos that are not downloaded can be opened only while Editmamei Desktop runs.</span
          ></span
        >
      </label>
    {/if}
  </section>
{/if}

<script lang="ts">
  // Above every screen: the question to an install from before the launch check existed, or the update a check found.
  import InstallUpdate from './InstallUpdate.svelte';
  import { updates } from './updates.svelte';

  /** Settings, Updates and about shows the update itself, beside its button. */
  let { showUpdate = true }: { showUpdate?: boolean } = $props();

  const button = 'rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50';
  const box = 'mx-auto mb-6 flex w-full max-w-5xl flex-wrap items-center justify-between gap-4 rounded-xl border border-ochre bg-cream p-3 text-sm';
</script>

{#if updates.offered && showUpdate}
  <div class={box} role="status" data-testid="update-banner">
    <div class="min-w-0 flex-1">
      <p>Editmamei Desktop {updates.offered.version} is available. You have {updates.offered.current}.</p>
      {#if updates.offered.notes}
        <p class="mt-1 max-h-24 overflow-y-auto text-xs whitespace-pre-line text-brand-light" data-testid="update-banner-notes">{updates.offered.notes}</p>
      {/if}
      {#if updates.note}<p class="mt-1 text-xs text-brand-light" data-testid="update-banner-note">{updates.note}</p>{/if}
    </div>
    <InstallUpdate onlater={() => updates.putOff()} />
  </div>
{:else if updates.asking}
  <div class={box} role="status" data-testid="update-question">
    <div class="min-w-0 flex-1">
      <p class="font-medium">Check for new versions of Editmamei?</p>
      <p class="mt-1 text-xs text-brand-light">
        If you say yes, the app asks downloads.editmamei.com for the latest version now, each time it opens,
        and once a day while it stays open, with no install ID. Nothing installs until you say so. You can change this in Settings, then General.
      </p>
      {#if updates.settingError}
        <p class="mt-1 text-xs text-terracotta-ink" role="alert" data-testid="update-question-error">{updates.settingError}</p>
      {/if}
    </div>
    <div class="flex shrink-0 gap-2">
      <button
        type="button"
        data-testid="update-question-yes"
        disabled={updates.saving}
        onclick={() => void updates.answer(true)}
        class="{button} bg-brand text-accent hover:bg-brand-light">Yes, check</button
      >
      <button
        type="button"
        data-testid="update-question-no"
        disabled={updates.saving}
        onclick={() => void updates.answer(false)}
        class="{button} border border-prompt-border bg-paper hover:bg-sage">No</button
      >
    </div>
  </div>
{/if}

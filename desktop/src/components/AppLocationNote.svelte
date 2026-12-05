<script lang="ts">
  import { onMount } from 'svelte';
  import { appLocation } from '../lib/app-location.svelte';

  onMount(() => void appLocation.load());
</script>

{#if appLocation.visible}
  <div
    role="status"
    data-testid="app-location-note"
    class="mt-4 flex items-center justify-between gap-3 rounded-xl border border-prompt-border bg-cream px-4 py-3 text-sm"
  >
    <p>{appLocation.visible}</p>
    <button
      type="button"
      data-testid="app-location-dismiss"
      onclick={() => appLocation.dismiss()}
      class="shrink-0 rounded-lg border border-prompt-border bg-prompt px-3 py-1.5 text-sm font-semibold hover:bg-cream"
    >
      Dismiss
    </button>
  </div>
{/if}

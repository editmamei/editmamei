<script lang="ts">
  import { openSettings } from './nav.svelte';
  let { label = 'Unlock with Pro' }: { label?: string } = $props();
</script>

<div class="flex items-center justify-between gap-3 rounded-lg bg-brand px-3 py-2 text-paper" data-testid="unlock-bar">
  <span class="text-xs text-paper/80">The rest of this mindset is part of Editmamei Pro.</span>
  <button
    type="button"
    data-testid="unlock-pro"
    onclick={() => openSettings('plan')}
    class="shrink-0 rounded-md bg-accent px-3 py-1 text-xs font-semibold text-brand hover:brightness-95">{label}</button
  >
</div>

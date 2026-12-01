<script lang="ts">
  import { openSettings } from './nav.svelte';
  import ProBadge from './ProBadge.svelte';
  let { title = 'This is part of Editmamei Pro', text }: { title?: string; text: string } = $props();
</script>

<section class="rounded-xl border border-ochre bg-cream p-5" data-testid="upgrade-card">
  <div class="flex items-center gap-2">
    <h2 class="text-base font-bold tracking-tight">{title}</h2>
    <ProBadge />
  </div>
  <p class="mt-2 text-sm text-brand-light">{text}</p>
  <button
    type="button"
    data-testid="unlock-pro"
    onclick={() => openSettings('plan')}
    class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light">Unlock with Pro</button
  >
</section>

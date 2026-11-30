<script lang="ts">
  import { onMount } from 'svelte';
  import Sidebar from './lib/Sidebar.svelte';
  import Health from './screens/Health.svelte';
  import Placeholder from './screens/Placeholder.svelte';
  import { screens, type ScreenId } from './lib/nav';
  import { recordTiming } from './lib/tauri-io';

  let current = $state<ScreenId>('home');
  const active = $derived(screens.find((s) => s.id === current)!);

  onMount(() => {
    void recordTiming('window_mounted').catch(() => {});
  });
</script>

<div class="flex h-full">
  <Sidebar {current} onselect={(id) => (current = id)} />
  <main class="flex-1 overflow-y-auto bg-paper p-8">
    {#if current === 'home'}
      <Health />
    {:else}
      <Placeholder title={active.label} blurb={active.blurb} />
    {/if}
  </main>
</div>

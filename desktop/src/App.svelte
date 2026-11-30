<script lang="ts">
  import { onMount } from 'svelte';
  import Sidebar from './lib/Sidebar.svelte';
  import Health from './screens/Health.svelte';
  import Setup from './screens/Setup.svelte';
  import License from './screens/License.svelte';
  import Settings from './screens/Settings.svelte';
  import Mindsets from './screens/Mindsets.svelte';
  import Chat from './screens/Chat.svelte';
  import FromConnect from './screens/FromConnect.svelte';
  import Account from './screens/Account.svelte';
  import Placeholder from './screens/Placeholder.svelte';
  import { listen } from '@tauri-apps/api/event';
  import { screens } from './lib/nav';
  import { nav, wantsSetup } from './lib/nav.svelte';
  import { startupArgs } from './lib/cli';
  import { engine } from './lib/engine.svelte';
  import { recordTiming } from './lib/tauri-io';

  const active = $derived(screens.find((s) => s.id === nav.current)!);

  onMount(() => {
    void recordTiming('window_mounted').catch(() => {});
    // `--setup` on this launch, or forwarded from a second launch by single-instance.
    void startupArgs().then((argv) => {
      if (wantsSetup(argv)) nav.current = 'setup';
    });
    const off = listen<string[]>('app://second-instance', (e) => {
      if (wantsSetup(e.payload)) nav.current = 'setup';
      // A normal launch reached an app that was only showing a Mark up window: the main window is visible now.
      engine.release();
      void engine.connect();
    });
    return () => void off.then((f) => f());
  });
</script>

<div class="flex h-full">
  <Sidebar current={nav.current} onselect={(id) => (nav.current = id)} />
  <main class="flex-1 overflow-y-auto bg-paper p-8">
    {#if nav.current === 'home'}
      <Health />
    {:else if nav.current === 'setup'}
      <Setup />
    {:else if nav.current === 'license'}
      <License />
    {:else if nav.current === 'settings'}
      <Settings />
    {:else if nav.current === 'mindsets'}
      <Mindsets />
    {:else if nav.current === 'chat'}
      <Chat />
    {:else if nav.current === 'connect'}
      <FromConnect />
    {:else if nav.current === 'account'}
      <Account />
    {:else}
      <Placeholder title={active.label} blurb={active.blurb} />
    {/if}
  </main>
</div>

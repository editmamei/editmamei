<script lang="ts">
  import { onMount } from 'svelte';
  import Sidebar from './lib/Sidebar.svelte';
  import Health from './screens/Health.svelte';
  import Settings from './screens/Settings.svelte';
  import Mindsets from './screens/Mindsets.svelte';
  import Chat from './screens/Chat.svelte';
  import FromConnect from './screens/FromConnect.svelte';
  import { listenHere } from './lib/window-events';
  import { nav, openSettings, wantsSetup } from './lib/nav.svelte';
  import { edition } from './lib/edition.svelte';
  import { startupArgs } from './lib/cli';
  import { engine } from './lib/engine.svelte';

  onMount(() => {
    // `--setup` on this launch, or forwarded from a second launch by single-instance.
    void startupArgs().then((argv) => {
      if (wantsSetup(argv)) openSettings('apps');
    });
    const off = listenHere<string[]>('app://second-instance', (e) => {
      if (wantsSetup(e.payload)) openSettings('apps');
      // A normal launch reached an app that was only showing a Mark up window: the main window is visible now.
      engine.release();
      void engine.connect();
    });
    return () => void off.then((f) => f());
  });

  // A new tab or Settings section starts at the top.
  let main: HTMLElement | undefined = $state();
  $effect(() => {
    void nav.current;
    void nav.section;
    main?.scrollTo(0, 0);
  });

  // The plan comes from the engine's tools and the license, so it is read once the engine is up.
  $effect(() => {
    if (engine.status === 'ready') void edition.refresh();
  });
</script>

<div class="flex h-full">
  <Sidebar current={nav.current} onselect={(id) => (nav.current = id)} />
  <main bind:this={main} class="flex-1 overflow-y-auto bg-paper p-8">
    {#if nav.current === 'home'}
      <Health />
    {:else if nav.current === 'settings'}
      <Settings />
    {:else if nav.current === 'mindsets'}
      <Mindsets />
    {:else if nav.current === 'chat'}
      <Chat />
    {:else if nav.current === 'connect'}
      <FromConnect />
    {/if}
  </main>
</div>

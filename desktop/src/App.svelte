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
  import { screenVisit } from './lib/telemetry';
  import { reportLaunch } from './lib/launch-report';

  onMount(() => {
    // `--setup` on this launch, or forwarded from a second launch by single-instance.
    void startupArgs().then((argv) => {
      if (wantsSetup(argv)) openSettings('apps');
    });
    const off = listenHere<string[]>('app://second-instance', (e) => {
      if (wantsSetup(e.payload)) openSettings('apps');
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

  // One visit counted each time a screen is shown (Rust keeps only the five screens it lists).
  $effect(() => {
    screenVisit(nav.current);
  });

  // The set-up snapshot goes once, when the engine's start has an outcome. An engine still starting after
  // 90 seconds counts as timed out.
  let launchReported = false;
  function report(outcome: 'ready' | 'error' | 'timed_out') {
    if (launchReported) return;
    launchReported = true;
    void reportLaunch(outcome);
  }
  $effect(() => {
    if (engine.status === 'ready' || engine.status === 'error') report(engine.status);
  });
  onMount(() => {
    const t = setTimeout(() => report('timed_out'), 90_000);
    return () => clearTimeout(t);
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

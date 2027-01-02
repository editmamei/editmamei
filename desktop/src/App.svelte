<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Sidebar from './lib/Sidebar.svelte';
  import Home from './screens/Home.svelte';
  import Expert from './screens/Expert.svelte';
  import Settings from './screens/Settings.svelte';
  import Chat from './screens/Chat.svelte';
  import FromConnect from './screens/FromConnect.svelte';
  import Remote from './screens/Remote.svelte';
  import { connectLinkState as link } from './lib/connect-state.svelte';
  import { accountModels } from './lib/account-models.svelte';
  import { remote } from './lib/remote-state.svelte';
  import { endAdding } from './lib/library';
  import Account from './screens/Account.svelte';
  import { listenHere } from './lib/window-events';
  import { nav, openScreen, openSettings, wantsSetup } from './lib/nav.svelte';
  import { edition } from './lib/edition.svelte';
  import { startupArgs } from './lib/cli';
  import { engine } from './lib/engine.svelte';
  import { screenVisit } from './lib/telemetry';
  import { reportLaunch } from './lib/launch-report';
  import { chat } from './lib/chat/chat.svelte';
  import ReportDialog from './lib/report/ReportDialog.svelte';
  import UpdateBanner from './lib/UpdateBanner.svelte';
  import ProNotice from './lib/ProNotice.svelte';
  import { pro } from './lib/pro.svelte';
  import { updates } from './lib/updates.svelte';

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

  // On its own, so neither the window nor the engine waits for it.
  onMount(() => void updates.start());

  onMount(() => remote.start());
  onMount(() => void link.refresh().then(() => pro.start()));
  // Whichever screen learned of the sign-in.
  $effect(() => {
    if (link.linked) untrack(() => void accountModels.refresh());
  });
  // Another person may have signed in, with another plan, or this one has just got Pro.
  $effect(() => {
    void link.linked;
    void edition.isPro;
    void remote.ask();
  });

  // Here and not on their page, which may not be the one that is shown when a sign-in ends.
  $effect(() => {
    if (link.status && !link.linked) endAdding();
  });

  onMount(() => {
    void pro.refresh();
    const back = () => pro.back();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  });

  // A new tab, Settings section or expert's page starts at the top.
  let main: HTMLElement | undefined = $state();
  $effect(() => {
    void nav.current;
    void nav.section;
    void nav.expert;
    main?.scrollTo(0, 0);
  });

  // One visit counted each time a screen is shown (Rust keeps only the screens it lists).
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

  // A newer Pro module the engine downloaded loads at its next start: offer that start, never mid-reply.
  let moduleLater = $state<string | null>(null);
  let moduleRestarting = $state(false);
  async function restartForModule() {
    moduleRestarting = true;
    try {
      await engine.restart();
    } finally {
      moduleRestarting = false;
    }
  }

  // The plan comes from the engine's tools and the license, so it is read once the engine is up, or could not start.
  $effect(() => {
    if (!edition.checking) void edition.refresh();
  });
</script>

<div class="flex h-full">
  <Sidebar current={nav.current} onselect={openScreen} />
  <!-- The chat and the photos take the height that the notices above them leave, so what is at their foot stays in the window. -->
  <main bind:this={main} class="relative flex-1 overflow-y-auto bg-paper p-8 {nav.current === 'chat' || nav.current === 'connect' ? 'flex flex-col' : ''}">
    <UpdateBanner showUpdate={!(nav.current === 'settings' && nav.section === 'about')} />
    <ProNotice />
    {#if engine.moduleReady && moduleLater !== engine.moduleReady}
      <div
        class="mx-auto mb-6 flex w-full max-w-5xl items-center justify-between gap-4 rounded-xl border border-ochre bg-cream p-3 text-sm"
        data-testid="module-ready"
      >
        <span>A new Pro module (v{engine.moduleReady}) is downloaded. Restart the engine to start using it.</span>
        <div class="flex shrink-0 gap-2">
          <button
            type="button"
            data-testid="module-ready-restart"
            disabled={chat.busy || moduleRestarting}
            onclick={() => void restartForModule()}
            class="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
          >
            {moduleRestarting ? 'Restarting...' : chat.busy ? 'Waiting for the reply' : 'Restart engine'}
          </button>
          <button
            type="button"
            data-testid="module-ready-later"
            onclick={() => (moduleLater = engine.moduleReady)}
            class="rounded-lg border border-prompt-border bg-paper px-3 py-1.5 text-xs font-semibold hover:bg-sage"
          >
            Later
          </button>
        </div>
      </div>
    {/if}
    {#if nav.current === 'connect'}
      <FromConnect />
    {:else if nav.current !== 'chat'}
      <!-- One page width for the other screens, centred in a large window. -->
      <div class="mx-auto w-full max-w-5xl" data-testid="page">
        {#if nav.current === 'home'}
          {#if nav.expert}
            <Expert id={nav.expert} />
          {:else}
            <Home />
          {/if}
        {:else if nav.current === 'settings'}
          <Settings />
        {:else if nav.current === 'remote'}
          <Remote />
        {:else if nav.current === 'account'}
          <Account />
        {/if}
      </div>
    {/if}
    <!-- Never taken down once it was open: what the person marked in a panel lives in the panel's own page. -->
    {#if nav.chatOpened}
      <Chat visible={nav.current === 'chat'} />
    {/if}
  </main>
</div>
<ReportDialog />

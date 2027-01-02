<script lang="ts">
  import { onMount } from 'svelte';
  import { getVersion } from '@tauri-apps/api/app';
  import { remoteScreen, screens, type ScreenId } from './nav';
  import { account } from './account.svelte';
  import { chat } from './chat/chat.svelte';
  import { shownCredits } from './chat/credits';
  import { connectLinkState as link } from './connect-state.svelte';
  import { edition } from './edition.svelte';
  import { remote } from './remote-state.svelte';
  import { planBadge } from './gating';
  import { openSettings } from './nav.svelte';
  import { openReport } from './report/report-ui.svelte';

  let version = $state('');
  onMount(() => void getVersion().then((v) => (version = v)));

  let { current, onselect }: { current: ScreenId; onselect: (id: ScreenId) => void } = $props();

  const badge = $derived(planBadge(edition.value, edition.checking, remote.plan, edition.notLoaded));
  const item = (active: boolean) =>
    'flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors hover:bg-brand-light ' +
    (active ? 'bg-brand-deep text-accent' : 'text-paper/85');
</script>

<nav class="flex w-56 shrink-0 flex-col bg-brand px-3 py-5 text-paper">
  <div class="mb-6 px-3">
    <div class="font-headline text-lg font-bold tracking-tight text-accent">Editmamei</div>
    <div class="text-xs text-paper/60">Desktop</div>
  </div>
  <ul class="flex flex-col gap-1">
    {#each remote.shown || remote.preview ? [...screens, remoteScreen] : screens as s (s.id)}
      <li>
        <button
          type="button"
          data-testid="nav-{s.id}"
          onclick={() => onselect(s.id)}
          aria-current={current === s.id ? 'page' : undefined}
          class={item(current === s.id)}
        >
          <span>{s.label}</span>
          {#if s.id === 'chat' && (chat.waitingForApproval || chat.busy)}
            <span
              data-testid="chat-badge"
              data-kind={chat.waitingForApproval ? 'asking' : 'busy'}
              class="rounded-full px-2 py-0.5 text-[10px] font-semibold {chat.waitingForApproval
                ? 'bg-ochre text-brand'
                : 'animate-pulse bg-paper/20 text-paper'}"
            >
              {chat.waitingForApproval ? 'Needs you' : 'Working'}
            </span>
          {/if}
          {#if s.id === 'remote' && remote.status && remote.status.phase !== 'off'}
            <span
              data-testid="remote-badge"
              class="rounded-full px-2 py-0.5 text-[10px] font-semibold {remote.status.current
                ? 'animate-pulse bg-ochre text-brand'
                : 'bg-paper/20 text-paper'}">{remote.status.current ? 'Editing' : remote.status.phase === 'on' ? 'On' : '...'}</span
            >
          {/if}
        </button>
      </li>
    {/each}
  </ul>
  <div class="mt-auto">
    <button
      type="button"
      data-testid="nav-account"
      onclick={() => onselect('account')}
      aria-current={current === 'account' ? 'page' : undefined}
      class="mb-1 {item(current === 'account')}"
    >
      <span>Account</span>
      {#if link.linked && account.left !== null}
        <span class="text-xs font-normal text-paper/70" data-testid="nav-credits">{shownCredits(account.left)} credits</span>
      {:else if link.status && !link.linked}
        <span class="text-xs font-normal text-paper/70">Sign in</span>
      {/if}
    </button>
    <button
      type="button"
      data-testid="nav-settings"
      onclick={() => onselect('settings')}
      aria-current={current === 'settings' ? 'page' : undefined}
      class={item(current === 'settings')}
    >
      <span>Settings</span>
    </button>
    {#if badge.upgrade || edition.notLoaded}
      <button
        type="button"
        data-testid="plan-badge"
        data-plan={badge.upgrade ? 'free' : 'not-loaded'}
        onclick={() => openSettings('plan')}
        class="mt-2 flex w-full items-center justify-between rounded-lg bg-brand-deep px-3 py-2 text-left text-sm font-semibold text-paper hover:bg-brand-light"
      >
        {#if badge.upgrade}<span>Free &middot; <span class="text-accent">Upgrade</span></span>{:else}{badge.text}{/if}
      </button>
    {:else}
      <div
        class="mt-2 rounded-lg bg-brand-deep px-3 py-2 text-sm font-semibold {edition.checking ? 'text-paper/70' : 'text-accent'}"
        data-testid="plan-badge"
        data-plan={edition.checking ? 'checking' : edition.value}
      >
        {badge.text}
      </div>
    {/if}
    <button
      type="button"
      data-testid="nav-report"
      onclick={openReport}
      class="mt-2 w-full rounded-lg px-3 py-2 text-left text-sm text-paper/70 transition-colors outline-none hover:bg-brand-light hover:text-paper focus-visible:ring-2 focus-visible:ring-accent"
    >
      Report a problem
    </button>
    <div class="mt-3 px-3 text-xs text-paper/70" data-testid="app-version">v{version} beta</div>
  </div>
</nav>

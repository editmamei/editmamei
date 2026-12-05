<script lang="ts">
  import { errorText } from '../lib/errors';
  import { onMount } from 'svelte';
  import {
    claudeDesktopRunning,
    entryLabels,
    getStatus,
    isClaudeRunningError,
    isCurrentClient,
    launcherPath,
    setExtensionEnabled,
    stopUsingDesktop,
    type ClientReport,
    type StatusReport
  } from '../lib/cli';
  import { isLinux, visibleClients } from '../lib/guidance';
  import { setupRun } from '../lib/setup-state.svelte';
  import AppLocationNote from '../components/AppLocationNote.svelte';

  const linux = isLinux();

  let status = $state<StatusReport | null>(null);
  let launcher = $state('');
  let loadError = $state('');
  let extBusy = $state(false);
  let extNote = $state('');
  let waiting = $state(false);
  let refreshing = $state(false);
  const busy = $derived(setupRun.busy || (extBusy ? 'extension' : ''));
  const result = $derived(setupRun.result);

  async function refresh() {
    loadError = '';
    refreshing = true;
    try {
      launcher = await launcherPath();
      status = await getStatus();
    } catch (e) {
      loadError = errorText(e);
    } finally {
      refreshing = false;
    }
  }
  onMount(() => void refresh());

  async function useDesktop(ids: ClientReport['id'][], label: string) {
    await setupRun.run(ids, label);
    await refresh();
  }

  const isCurrent = (c: ClientReport) => isCurrentClient(c, launcher);

  const clients = $derived(visibleClients(status?.clients ?? [], linux));

  const ext = $derived(status?.claude_desktop_extension);

  /** Claude Desktop cannot be switched over while the Editmamei extension is on in it: it would run two copies. */
  const blocked = (c: ClientReport) => c.id === 'claude_desktop' && !!ext?.present && !!ext.enabled;

  const switchable = $derived(clients.filter((c) => c.detected && !isCurrent(c) && !blocked(c)));

  async function toggleExtension(enabled: boolean) {
    extNote = '';
    extBusy = true;
    try {
      await setExtensionEnabled(enabled);
      extNote = enabled
        ? 'The Editmamei extension is on again. Restart Claude Desktop to apply.'
        : 'The Editmamei extension is off. Restart Claude Desktop to apply.';
    } catch (e) {
      extNote = isClaudeRunningError(e)
        ? 'Claude Desktop is running. Close it, then try again, or wait here and this will finish when it closes.'
        : errorText(e);
    }
    await refresh();
    extBusy = false;
  }

  /** Poll until Claude Desktop closes (up to a minute), then apply the change. */
  async function waitThenToggle(enabled: boolean) {
    waiting = true;
    extNote = 'Waiting for Claude Desktop to close...';
    for (let i = 0; i < 30 && waiting; i++) {
      if (!(await claudeDesktopRunning())) {
        waiting = false;
        await toggleExtension(enabled);
        return;
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (waiting) extNote = 'Claude Desktop is still running. Close it and try again.';
    waiting = false;
  }

  let stopConfirm = $state(false);
  let stopBusy = $state(false);
  let stopNote = $state('');

  async function stopUsing() {
    stopBusy = true;
    stopNote = '';
    try {
      const out = await stopUsingDesktop();
      // The engine prints one line per app either way; a non-zero code means at least one app still needs it.
      const lines = out.stdout.trim() || out.stderr.trim();
      stopNote =
        out.code === 0
          ? `${lines}\nRestart the AI app(s) so they pick up the change.`
          : `${lines || 'That did not work.'}\nSome apps were not changed. Try again.`;
    } catch (e) {
      stopNote = isClaudeRunningError(e) ? 'Claude Desktop is running. Close it, then try again.' : errorText(e);
    }
    stopConfirm = false;
    stopBusy = false;
    await refresh();
  }

  const pillFor = (c: ClientReport) =>
    isCurrent(c)
      ? 'bg-sage text-brand'
      : c.entry === 'none'
        ? 'bg-cream text-brand-light'
        : 'bg-ochre/25 text-brand';
</script>

<div class="flex items-center justify-between gap-3">
  <h2 class="text-xl font-bold tracking-tight">AI apps</h2>
  <button
    type="button"
    data-testid="apps-refresh"
    disabled={refreshing}
    onclick={() => void refresh()}
    class="shrink-0 rounded-lg border border-prompt-border bg-prompt px-4 py-2 text-sm font-semibold hover:bg-cream disabled:cursor-default disabled:text-brand/45"
  >
    {refreshing ? 'Checking...' : 'Refresh'}
  </button>
</div>
<p class="mt-2 text-sm text-brand-light">
  Point your AI apps at Editmamei Desktop, so the app keeps the engine up to date for all of them.
</p>
<AppLocationNote />

{#snippet extensionCard()}
  {#if ext?.present}
    <section class="mt-6 rounded-xl border border-prompt-border bg-cream p-5" data-testid="extension">
      <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">
        Claude Desktop extension
      </div>
      <p class="mt-2 text-sm">
        {ext.enabled
          ? 'The Editmamei extension is installed and on in Claude Desktop. If you also set Claude Desktop up below, it would run two copies of Editmamei, so turn the extension off first.'
          : 'The Editmamei extension is installed in Claude Desktop but turned off.'}
      </p>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        {#if ext.enabled}
          <button
            type="button"
            disabled={busy !== '' || waiting}
            onclick={() => toggleExtension(false)}
            class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
          >
            Turn off the Editmamei extension in Claude Desktop
          </button>
        {:else}
          <button
            type="button"
            disabled={busy !== '' || waiting}
            onclick={() => toggleExtension(true)}
            class="rounded-lg border border-prompt-border bg-prompt px-4 py-2 text-sm font-semibold hover:bg-cream disabled:opacity-40"
          >
            Turn it back on
          </button>
        {/if}
        {#if extNote.includes('is running')}
          <button
            type="button"
            disabled={waiting}
            onclick={() => waitThenToggle(!ext.enabled)}
            class="rounded-lg border border-prompt-border bg-prompt px-4 py-2 text-sm font-semibold hover:bg-cream disabled:opacity-40"
          >
            Wait for Claude Desktop to close
          </button>
        {/if}
      </div>
      {#if extNote}
        <p class="mt-3 text-sm text-brand-light" data-testid="extension-note">{extNote}</p>
      {/if}
    </section>
  {/if}
{/snippet}

{#if loadError}
  <p class="mt-4 text-sm text-terracotta-ink">{loadError}</p>
{/if}

{#if !status && !loadError}
  <p class="mt-6 text-sm text-brand-light" data-testid="setup-loading">Checking your AI apps...</p>
{/if}

{#if !linux}
  {@render extensionCard()}
{/if}

<section class="@container mt-6 flex flex-col gap-3">
  {#each clients as c (c.id)}
    <div
      data-testid="client-{c.id}"
      class="flex flex-col items-start gap-3 rounded-xl border border-prompt-border bg-prompt p-4 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-4"
    >
      <div class="min-w-0 @lg:flex-1">
        <div class="font-semibold">{c.name}</div>
        <div class="mt-1 flex items-center gap-2">
          <span class="rounded-full px-2.5 py-0.5 text-xs font-medium {pillFor(c)}" data-testid="client-{c.id}-state">
            {!c.detected
              ? 'Not found on this computer'
              : c.error
                ? 'Could not check'
                : c.entry === 'desktop-launcher' && !isCurrent(c)
                  ? 'Using another copy of Editmamei Desktop'
                  : entryLabels[c.entry]}
          </span>
        </div>
        {#if c.configPath}
          <div class="mt-1 text-xs break-all text-brand-light" title={c.configPath} data-testid="client-{c.id}-path">
            {c.configPath}
          </div>
        {:else if c.id === 'claude_code' && c.detected}
          <div class="mt-1 text-xs text-brand-light" data-testid="client-{c.id}-path">
            Set up with Claude Code's own command (claude mcp), not a file this app edits.
          </div>
        {/if}
        {#if c.id === 'claude_desktop' && ext?.present && ext.enabled}
          <div class="mt-1 text-xs text-terracotta-ink" data-testid="client-extension-warning">
            The Editmamei extension is also on in Claude Desktop. Turn it off above first, or Claude Desktop runs two copies.
          </div>
        {/if}
      </div>
      <button
        type="button"
        data-testid="client-{c.id}-use"
        disabled={!c.detected || isCurrent(c) || blocked(c) || busy !== ''}
        onclick={() => useDesktop([c.id], c.name)}
        class="shrink-0 rounded-lg border border-brand bg-brand px-4 py-2 text-sm font-semibold text-accent transition-colors hover:bg-brand-light disabled:cursor-default disabled:border-prompt-border disabled:bg-cream disabled:text-brand/45"
      >
        {busy === c.name ? 'Working...' : 'Use Editmamei Desktop'}
      </button>
    </div>
  {/each}
</section>

{#if status}
  <div class="mt-4">
    <button
      type="button"
      disabled={switchable.length === 0 || busy !== ''}
      onclick={() =>
        useDesktop(
          switchable.map((c) => c.id),
          'all'
        )}
      data-testid="apps-use-all"
      class="rounded-lg border border-accent bg-accent px-4 py-2 text-sm font-semibold text-brand transition-colors hover:brightness-95 disabled:cursor-default disabled:border-prompt-border disabled:bg-cream disabled:text-brand/45"
    >
      {busy === 'all' ? 'Working...' : 'Use Editmamei Desktop for all apps'}
    </button>
  </div>
{/if}

{#if result}
  <div
    data-testid="setup-result"
    class="mt-4 rounded-xl border p-4 text-sm {result.outcome === 'ok'
      ? 'border-prompt-border bg-sage/50'
      : 'border-terracotta/40 bg-terracotta/10 text-terracotta-ink'}"
  >
    <div class="font-semibold">
      {result.outcome === 'ok'
        ? 'Done. Restart the AI app(s) so they pick up the change.'
        : result.outcome === 'partial'
          ? 'Some apps could not be changed. The others are set up; restart them to pick up the change.'
          : 'That did not work. Click Refresh and try again; the details are below.'}
    </div>
    <pre class="mt-2 max-h-40 overflow-auto text-xs whitespace-pre-wrap">{result.text}</pre>
  </div>
{/if}

{#if clients.some(isCurrent)}
  <section class="mt-8 rounded-xl border border-prompt-border bg-cream p-5" data-testid="stop-using">
    <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Stop using Editmamei Desktop</div>
    <p class="mt-2 text-sm">
      Gives each AI app back the setup it had before it used Editmamei Desktop, and turns the Claude Desktop extension
      back on if this app turned it off. Uninstalling Editmamei Desktop on Windows does this for you. On a Mac or
      Linux, do it here before you remove the app.
    </p>
    <div class="mt-3 flex flex-wrap items-center gap-2">
      {#if !stopConfirm}
        <button
          type="button"
          disabled={busy !== '' || stopBusy}
          onclick={() => (stopConfirm = true)}
          class="rounded-lg border border-prompt-border bg-prompt px-4 py-2 text-sm font-semibold hover:bg-cream disabled:opacity-40"
        >
          Stop using it in my AI apps
        </button>
      {:else}
        <button
          type="button"
          disabled={stopBusy}
          onclick={() => void stopUsing()}
          data-testid="stop-using-confirm"
          class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
        >
          {stopBusy ? 'Working...' : 'Yes, put my AI apps back'}
        </button>
        <button
          type="button"
          disabled={stopBusy}
          onclick={() => (stopConfirm = false)}
          class="rounded-lg border border-prompt-border bg-prompt px-4 py-2 text-sm font-semibold hover:bg-cream disabled:opacity-40"
        >
          Cancel
        </button>
      {/if}
    </div>
    {#if stopNote}
      <pre class="mt-3 text-xs whitespace-pre-wrap text-brand-light" data-testid="stop-using-note">{stopNote}</pre>
    {/if}
  </section>
{/if}

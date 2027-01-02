<script lang="ts">
  import { errorText } from '../lib/errors';
  import { onMount } from 'svelte';
  import { engine } from '../lib/engine.svelte';
  import { hasMindsets } from '../lib/tool-names';
  import { openSettings } from '../lib/nav.svelte';
  import { edition } from '../lib/edition.svelte';
  import { openReport } from '../lib/report/report-ui.svelte';
  import SetupSteps from '../lib/SetupSteps.svelte';
  import { repair as runRepairCli } from '../lib/cli';
  import { editorConnected, engineErrorSentence, isLinux } from '../lib/guidance';
  import { setup } from '../lib/setup.svelte';

  const linux = isLinux();
  const status = $derived(setup.status);
  const statusError = $derived(setup.statusError);
  const restarting = $derived(setup.restarting);

  let logOpen = $state(false);
  let repair = $state<{ ok: boolean; text: string } | null>(null);
  let repairing = $state(false);

  async function runRepair() {
    repairing = true;
    repair = null;
    try {
      const out = await runRepairCli();
      repair = {
        ok: out.code === 0,
        text: (out.code === 0 ? out.stdout : out.stderr || out.stdout).trim()
      };
    } catch (e) {
      repair = { ok: false, text: errorText(e) };
    }
    repairing = false;
    await setup.load();
  }

  onMount(() => void setup.start());

  const data = $derived((engine.ping?.data ?? null) as Record<string, unknown> | null);

  function fmt(v: unknown): string {
    if (v === null || v === undefined) return 'n/a';
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }
  const rows = $derived(
    data ? Object.entries(data).filter(([, v]) => typeof v !== 'object' || v === null) : []
  );
  const engineWord = $derived(
    restarting
      ? 'Restarting'
      : engine.status === 'ready'
        ? 'Running'
        : engine.status === 'starting'
          ? 'Starting'
          : engine.status === 'error'
            ? 'Stopped'
            : 'Not running'
  );
  /** One form for the Photoshop version everywhere: the release name, then the exact version when both are known. */
  const editorVersion = $derived.by(() => {
    const year = engine.editor === 'Photoshop' ? (status?.editors.photoshop.version ?? '') : '';
    const exact = typeof data?.version === 'string' ? data.version : '';
    if (year && exact && year !== exact) return `${engine.editor} ${year} (${exact})`;
    return year || exact ? `${engine.editor} ${year || exact}` : '';
  });
  const proTools = $derived(
    engine.status !== 'ready'
      ? 'Not checked yet'
      : edition.notLoaded
        ? 'Did not load'
        : edition.isFree
          ? 'Locked (Free plan)'
          : hasMindsets((n) => engine.hasTool(n))
            ? 'Unlocked'
            : 'Not installed'
  );
  const pill = $derived(
    engine.status === 'ready' && !restarting
      ? 'bg-sage text-brand'
      : engine.status === 'error'
        ? 'bg-terracotta/20 text-terracotta-ink'
        : 'bg-cream text-brand-light'
  );
</script>

<h2 class="text-xl font-bold tracking-tight">Setup and repair</h2>
<p class="mt-1 text-sm text-brand-light">What has to be in place before you edit, and the details for when something is wrong.</p>

<SetupSteps />

<div class="mt-6 flex items-center justify-between gap-4 rounded-xl border border-prompt-border bg-prompt p-4" data-testid="home-report">
  <div class="text-sm">
    <div class="font-semibold">Something not working?</div>
    <p class="mt-0.5 text-brand-light">Tell us what happened. You can see exactly what is sent before you send it.</p>
  </div>
  <button
    type="button"
    data-testid="home-report-open"
    onclick={openReport}
    class="shrink-0 rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold outline-none hover:bg-sage focus-visible:ring-2 focus-visible:ring-ochre"
  >
    Report a problem
  </button>
</div>

<details class="group mt-8 rounded-xl border border-prompt-border bg-cream" data-testid="home-details">
  <summary class="cursor-pointer list-none rounded-xl px-5 py-3 text-sm font-medium">Details</summary>
  <div class="space-y-4 border-t border-prompt-border p-5">
    <section class="grid gap-4 md:grid-cols-2">
      <div class="rounded-xl border border-prompt-border bg-prompt p-5">
        <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Editing engine</div>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <span class="rounded-full px-3 py-1 text-sm font-medium {pill}" data-testid="engine-status" data-status={engine.status}
            >{engineWord}</span
          >
          {#if engine.serverVersion}
            <span class="text-sm text-brand-light">Version {engine.serverVersion}</span>
          {/if}
        </div>
        {#if engine.error}
          <p class="mt-3 text-sm text-terracotta-ink">{engineErrorSentence(engine.error)}</p>
        {/if}
        <dl class="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt class="text-brand-light">Editing tools</dt>
          <dd class="font-medium">{engine.status === 'ready' ? engine.toolCount : 'Not checked yet'}</dd>
          <dt class="text-brand-light">Pro tools</dt>
          <dd class="font-medium" data-testid="pro-tools">{proTools}</dd>
          <dt class="text-brand-light">Mark-up panel</dt>
          <dd class="font-medium" data-testid="panels-state">
            {engine.panelsAvailable === null
              ? engine.status === 'ready'
                ? 'Checking...'
                : 'Not checked yet'
              : engine.panelsAvailable
                ? 'Available'
                : 'Not available'}
          </dd>
        </dl>
        {#if engine.status === 'ready' && edition.isFree}
          <button
            type="button"
            onclick={() => openSettings('plan')}
            class="mt-3 rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage"
          >
            Go to Plan and license
          </button>
        {/if}
      </div>

      <div class="rounded-xl border border-prompt-border bg-prompt p-5">
        <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">{engine.editor}</div>
        {#if !engine.ping}
          <p class="mt-3 text-sm text-brand-light">
            {engine.status === 'starting' || restarting ? 'Waiting for the editing engine...' : 'Not checked yet.'}
          </p>
        {:else}
          <div class="mt-3 flex items-center gap-2">
            <span
              class="rounded-full px-3 py-1 text-sm font-medium {editorConnected(engine.ping)
                ? 'bg-sage text-brand'
                : 'bg-terracotta/20 text-terracotta-ink'}"
              data-testid="ping-state"
            >
              {editorConnected(engine.ping) ? 'Connected' : 'Not connected'}
            </span>
          </div>
          {#if editorVersion}
            <dl class="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt class="text-brand-light">Version</dt>
              <dd class="font-medium" data-testid="editor-version">{editorVersion}</dd>
            </dl>
          {/if}
        {/if}
      </div>
    </section>

    <section class="rounded-xl border border-prompt-border bg-prompt p-5" data-testid="editors-modules">
      <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Editors and add-ons</div>
      {#if statusError}
        <p class="mt-3 text-sm text-terracotta-ink">Could not read the setup details: {statusError}</p>
        <button
          type="button"
          onclick={() => void setup.load()}
          class="mt-2 rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage"
        >
          Try again
        </button>
      {:else if !status}
        <p class="mt-3 text-sm text-brand-light">Checking...</p>
      {:else}
        <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {#if !linux}
            <dt class="text-brand-light">Photoshop</dt>
            <dd class="font-medium">
              {status.editors.photoshop.found
                ? 'Installed' + (engine.editor === 'Photoshop' && editorVersion ? ': ' + editorVersion : '')
                : 'Not found'}
            </dd>
          {/if}
          <dt class="text-brand-light">GIMP</dt>
          <dd class="font-medium" data-testid="gimp-state">
            {status.editors.gimp.found ? 'Installed' : 'Not found'}
          </dd>
          <dt class="text-brand-light">PhotoCraft</dt>
          <dd class="font-medium" data-testid="photocraft-state">
            {status.editors.photocraft?.found ? 'Installed' : 'Not found'}
          </dd>
          <dt class="text-brand-light">Add-ons</dt>
          <dd class="font-medium" data-testid="module-state">
            {status.modules.length
              ? status.modules.map((m) => (m.sku === 'pro' ? 'Pro' : m.sku) + ' ' + m.version).join(', ')
              : 'None installed'}
          </dd>
        </dl>
        <div class="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={repairing}
            onclick={runRepair}
            class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:cursor-default disabled:text-brand/45"
          >
            {repairing ? 'Repairing...' : 'Repair'}
          </button>
          <span class="text-xs text-brand-light">Downloads an installed add-on again when it stopped loading.</span>
        </div>
        {#if repair}
          <pre
            class="mt-3 max-h-32 overflow-auto text-xs whitespace-pre-wrap {repair.ok
              ? ''
              : 'text-terracotta-ink'}">{repair.text}</pre>
        {/if}
      {/if}
    </section>

    <details class="rounded-xl border border-prompt-border bg-prompt" data-testid="tech-details">
      <summary class="cursor-pointer list-none rounded-xl px-5 py-3 text-sm font-medium">Technical details</summary>
      <div class="space-y-4 border-t border-prompt-border px-5 py-4">
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt class="text-brand-light">Engine</dt>
          <dd class="font-medium break-all">{engine.serverName ? engine.serverName + ' ' + engine.serverVersion : 'n/a'}</dd>
          <dt class="text-brand-light">Engine status</dt>
          <dd class="font-medium">{engine.status}</dd>
          <dt class="text-brand-light">Initialize round trip</dt>
          <dd class="font-medium">{engine.readyMs !== null ? engine.readyMs + ' ms' : 'n/a'}</dd>
          <dt class="text-brand-light">Ready since app start</dt>
          <dd class="font-medium">{engine.startupMs !== null ? engine.startupMs + ' ms' : 'n/a'}</dd>
          <dt class="text-brand-light">Editor check</dt>
          <dd class="font-medium">{engine.pingMs !== null ? engine.pingMs + ' ms' : 'n/a'}</dd>
          {#if status}
            <dt class="text-brand-light">Engine channel</dt>
            <dd class="font-medium">{status.channel}</dd>
            <dt class="text-brand-light">Modules</dt>
            <dd class="font-medium break-all">
              {status.modules.length ? status.modules.map((m) => m.sku + ' v' + m.version).join(', ') : 'none'}
            </dd>
          {/if}
          {#each rows as [k, v] (k)}
            <dt class="text-brand-light">{k}</dt>
            <dd class="font-medium break-all">{fmt(v)}</dd>
          {/each}
        </dl>
        {#if engine.ping && !rows.length && engine.ping.text}
          <pre class="max-h-48 overflow-auto text-xs whitespace-pre-wrap">{engine.ping.text}</pre>
        {/if}
        <div>
          <button
            type="button"
            onclick={() => (logOpen = !logOpen)}
            class="flex w-full items-center justify-between rounded-lg text-left text-sm font-medium"
            aria-expanded={logOpen}
          >
            <span>Engine log ({engine.logs.length})</span>
            <span class="text-brand-light">{logOpen ? 'Hide' : 'Show'}</span>
          </button>
          {#if logOpen}
            <pre
              class="mt-2 max-h-64 overflow-auto rounded-lg border border-prompt-border bg-paper px-3 py-2 text-xs whitespace-pre-wrap">{engine.logs.join(
                '\n'
              ) || '(no stderr output)'}</pre>
          {/if}
        </div>
      </div>
    </details>
  </div>
</details>

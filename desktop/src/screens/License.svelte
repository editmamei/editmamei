<script lang="ts">
  import { onMount } from 'svelte';
  import { activateLicense, deactivateLicense, getLicense, type LicenseReport } from '../lib/cli';

  let lic = $state<LicenseReport | null>(null);
  let loadError = $state('');
  let key = $state('');
  let busy = $state(false);
  let message = $state<{ ok: boolean; text: string } | null>(null);
  let confirming = $state(false);

  async function refresh() {
    loadError = '';
    try {
      lic = await getLicense();
    } catch (e) {
      loadError = e instanceof Error ? e.message : String(e);
    }
  }
  onMount(() => void refresh());

  async function activate() {
    const k = key.trim();
    if (!k) return;
    busy = true;
    message = null;
    try {
      const out = await activateLicense(k);
      message = {
        ok: out.code === 0,
        text: (out.code === 0 ? out.stdout : out.stderr || out.stdout).trim()
      };
      if (out.code === 0) key = '';
    } catch (e) {
      message = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    busy = false;
    await refresh();
  }

  async function deactivate() {
    confirming = false;
    busy = true;
    message = null;
    try {
      const out = await deactivateLicense();
      message = { ok: out.code === 0, text: (out.stdout + out.stderr).trim() };
    } catch (e) {
      message = { ok: false, text: e instanceof Error ? e.message : String(e) };
    }
    busy = false;
    await refresh();
  }
</script>

<h1 class="text-3xl font-bold tracking-tight">License</h1>
<p class="mt-2 text-brand-light">Your license on this computer.</p>

{#if loadError}<p class="mt-4 text-sm text-terracotta-ink">{loadError}</p>{/if}

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt p-5" data-testid="license-status">
  <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Status</div>
  {#if !lic}
    <p class="mt-3 text-sm text-brand-light">Checking...</p>
  {:else if !lic.activated}
    <p class="mt-3 text-sm">No license is active on this computer.</p>
  {:else}
    <dl class="mt-3 grid grid-cols-2 gap-y-1 text-sm">
      <dt class="text-brand-light">License</dt>
      <dd class="font-medium">{lic.display_key}</dd>
      <dt class="text-brand-light">Status</dt>
      <dd class="font-medium">{lic.status}</dd>
      <dt class="text-brand-light">Expires</dt>
      <dd class="font-medium">{lic.expires_at ?? 'never'}</dd>
      <dt class="text-brand-light">Last checked</dt>
      <dd class="font-medium">{lic.last_validated_at}</dd>
      <dt class="text-brand-light">Unlocked</dt>
      <dd class="font-medium">{lic.entitled ? 'yes' : 'no (' + lic.reason + ')'}</dd>
    </dl>
    {#if lic.offline}
      <p class="mt-2 text-xs text-brand-light">Offline: showing the last saved check.</p>
    {/if}
  {/if}
</section>

<section class="mt-4 rounded-xl border border-prompt-border bg-prompt p-5">
  <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Activate</div>
  <div class="mt-3 flex gap-2">
    <input
      type="text"
      bind:value={key}
      placeholder="Paste your license key"
      autocomplete="off"
      spellcheck="false"
      class="min-w-0 flex-1 rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm outline-none focus:border-brand"
    />
    <button
      type="button"
      disabled={busy || key.trim() === ''}
      onclick={activate}
      class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
    >
      Activate
    </button>
  </div>
</section>

<section class="mt-4 rounded-xl border border-prompt-border bg-cream p-5">
  <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Move to another computer</div>
  {#if !confirming}
    <button
      type="button"
      disabled={busy || !lic?.activated}
      onclick={() => (confirming = true)}
      class="mt-3 rounded-lg border border-terracotta/50 bg-prompt px-4 py-2 text-sm font-semibold text-terracotta-ink hover:bg-terracotta/10 disabled:opacity-40"
    >
      Deactivate this computer
    </button>
  {:else}
    <p class="mt-3 text-sm">
      This frees this computer's seat. Editmamei locks here until you activate again. Continue?
    </p>
    <div class="mt-3 flex gap-2">
      <button
        type="button"
        onclick={() => (confirming = false)}
        class="rounded-lg border border-prompt-border bg-prompt px-4 py-2 text-sm font-semibold hover:bg-cream"
      >
        Cancel
      </button>
      <button
        type="button"
        onclick={deactivate}
        class="rounded-lg bg-terracotta-ink px-4 py-2 text-sm font-semibold text-white hover:brightness-110"
      >
        Yes, deactivate
      </button>
    </div>
  {/if}
</section>

{#if message}
  <div
    class="mt-4 rounded-xl border p-4 text-sm {message.ok
      ? 'border-prompt-border bg-sage/50'
      : 'border-terracotta/40 bg-terracotta/10 text-terracotta-ink'}"
    data-testid="license-message"
  >
    <pre class="max-h-40 overflow-auto text-xs whitespace-pre-wrap">{message.text}</pre>
  </div>
{/if}

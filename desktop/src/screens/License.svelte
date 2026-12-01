<script lang="ts">
  import { errorText } from '../lib/errors';
  import { onMount } from 'svelte';
  import { activateLicense, deactivateLicense, getLicense, type LicenseReport } from '../lib/cli';
  import { chat } from '../lib/chat/chat.svelte';
  import { engine } from '../lib/engine.svelte';
  import { formatDate, licenseReasonSentence, proUnlocked } from '../lib/guidance';

  let lic = $state<LicenseReport | null>(null);
  let loadError = $state('');
  let key = $state('');
  let busy = $state(false);
  let activating = $state(false);
  let message = $state<{ ok: boolean; text: string; detail?: string } | null>(null);
  let confirming = $state(false);

  async function refresh() {
    loadError = '';
    try {
      lic = await getLicense();
    } catch (e) {
      loadError = errorText(e);
    }
  }
  onMount(() => void refresh());

  async function activate(e?: SubmitEvent) {
    e?.preventDefault();
    const k = key.trim();
    if (!k || busy) return;
    busy = true;
    activating = true;
    message = null;
    try {
      const out = await activateLicense(k);
      if (out.code === 0) {
        key = '';
        message = {
          ok: true,
          text: chat.busy
            ? 'Activated. The engine is restarting to load the Pro tools, so the chat turn that is running will stop.'
            : 'Activated. Pro tools are loading.'
        };
        await refresh();
        // The engine only loads Pro tools when it starts, so start it again and say what showed up.
        try {
          await engine.restart();
          if (engine.status !== 'ready') throw new Error('The engine did not start.');
          message = { ok: true, text: 'Activated. ' + proUnlocked((t) => engine.hasTool(t)) };
        } catch {
          message = { ok: true, text: "Activated, but the engine didn't restart. Click Restart engine on Home." };
        }
      } else {
        message = {
          ok: false,
          text: 'The key was not accepted. Check that you pasted all of it, then try again.',
          detail: (out.stderr || out.stdout).trim()
        };
      }
    } catch (err) {
      message = {
        ok: false,
        text: 'Activation did not finish. Check your internet connection, then try again.',
        detail: errorText(err)
      };
    }
    activating = false;
    busy = false;
    await refresh();
  }

  async function deactivate() {
    confirming = false;
    busy = true;
    message = null;
    try {
      const out = await deactivateLicense();
      message = out.code === 0
        ? { ok: true, text: 'This computer is deactivated. You can activate it again, or use your key on another computer.' }
        : { ok: false, text: 'This computer could not be deactivated. Try again in a moment.', detail: (out.stdout + out.stderr).trim() };
    } catch (e) {
      message = { ok: false, text: 'This computer could not be deactivated. Try again in a moment.', detail: errorText(e) };
    }
    busy = false;
    await refresh();
  }
</script>

<h1 class="text-3xl font-bold tracking-tight">License</h1>
<p class="mt-2 text-brand-light">Your license on this computer.</p>
<p class="mt-1 text-sm text-brand-light" data-testid="license-pro-line">
  Editmamei Pro adds mindsets (your own editing styles) and mark-up (draw on a photo to point at what to change).
</p>

{#if loadError}
  <p class="mt-4 text-sm text-terracotta-ink">
    Could not read your license: {loadError}
    <button type="button" onclick={() => void refresh()} class="ml-2 font-semibold underline">Try again</button>
  </p>
{/if}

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
      <dd class="font-medium">{lic.expires_at ? formatDate(lic.expires_at) : 'never'}</dd>
      <dt class="text-brand-light">Last checked</dt>
      <dd class="font-medium">{formatDate(lic.last_validated_at)}</dd>
      <dt class="text-brand-light">Unlocked</dt>
      <dd class="font-medium">{lic.entitled ? 'yes' : 'no'}</dd>
    </dl>
    {#if !lic.entitled}
      <p class="mt-2 text-sm text-terracotta-ink" data-testid="license-reason">{licenseReasonSentence(lic.reason)}</p>
    {/if}
    {#if lic.offline}
      <p class="mt-2 text-xs text-brand-light">Offline: showing the last saved check.</p>
    {/if}
  {/if}
</section>

<form class="mt-4 rounded-xl border border-prompt-border bg-prompt p-5" onsubmit={activate} data-testid="license-form">
  <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Activate</div>
  <label for="license-key" class="mt-3 block text-sm font-medium">License key</label>
  <div class="mt-1 flex gap-2">
    <input
      id="license-key"
      data-testid="license-key"
      type="text"
      bind:value={key}
      placeholder="Paste your license key"
      autocomplete="off"
      spellcheck="false"
      disabled={busy}
      class="min-w-0 flex-1 rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm outline-none focus:border-brand"
    />
    <button
      type="submit"
      data-testid="license-activate"
      disabled={busy || key.trim() === ''}
      class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40"
    >
      {activating ? 'Activating...' : 'Activate'}
    </button>
  </div>
</form>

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
    <p class="font-medium">{message.text}</p>
    {#if message.detail}
      <details class="mt-2">
        <summary class="cursor-pointer text-xs">Details</summary>
        <pre class="mt-1 max-h-40 overflow-auto text-xs whitespace-pre-wrap">{message.detail}</pre>
      </details>
    {/if}
  </div>
{/if}

<script lang="ts">
  // The "Mark up" window: shows the panel a handoff names, feeds it the request's tool result, and
  // answers the engine through response.json when the user sends (Done) or cancels.
  import { onDestroy, onMount } from 'svelte';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import PanelHost from '../lib/PanelHost.svelte';
  import { engine } from '../lib/engine.svelte';
  import { handoffRead, handoffRespond, parseRequest, type HandoffRequest } from '../lib/handoff';
  import { sanitizeBlocks } from '../lib/panel-host';

  let { id }: { id: string } = $props();

  type View = 'loading' | 'panel' | 'sent' | 'message';
  let view = $state<View>('loading');
  let message = $state('');
  let request = $state<HandoffRequest | null>(null);
  let html = $state('');
  let answered = false;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;

  function stop(text: string) {
    message = text;
    view = 'message';
  }

  async function closeWindow() {
    try {
      await getCurrentWindow().close();
    } catch {
      // the window is already going away
    }
  }

  async function send(content: unknown[] | undefined) {
    if (answered) return;
    const blocks = sanitizeBlocks(content);
    if (blocks.length === 0) return; // nothing the engine would accept; the panel stays open
    answered = true;
    try {
      await handoffRespond(id, 'done', blocks);
      view = 'sent';
      setTimeout(() => void closeWindow(), 700);
    } catch (e) {
      answered = false;
      // Rust refuses a late answer with its own sentence; the invoke error arrives as a string.
      stop(typeof e === 'string' ? e : e instanceof Error ? e.message : String(e));
    }
  }

  async function cancel() {
    if (!answered) {
      answered = true;
      await handoffRespond(id, 'cancelled').catch(() => undefined);
    }
    await closeWindow();
  }

  onMount(async () => {
    try {
      const parsed = parseRequest(await handoffRead(id), id);
      if (!parsed.ok) return stop(parsed.message);
      request = parsed.request;
      const left = Date.parse(parsed.request.expires_at) - Date.now();
      if (Number.isFinite(left))
        expiryTimer = setTimeout(
          () => {
            if (!answered) stop('This request expired; ask again in your AI app.');
          },
          Math.max(left, 0)
        );
      await engine.connect();
      if (engine.status !== 'ready') return stop(engine.error || 'The engine did not start.');
      html = await engine.readPanel(parsed.request.panel_uri);
      view = 'panel';
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      stop(typeof e === 'string' ? e : text);
    }
  });

  onDestroy(() => {
    if (expiryTimer) clearTimeout(expiryTimer);
    void engine.stop();
  });
</script>

<div class="flex h-full flex-col bg-paper">
  <header class="flex items-center justify-between border-b border-prompt-border bg-prompt px-5 py-3">
    <div>
      <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Editmamei Desktop</div>
      <h1 class="text-lg font-bold tracking-tight" data-testid="markup-title">Mark up the photo</h1>
    </div>
    <button
      type="button"
      onclick={cancel}
      data-testid="markup-cancel"
      class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
    >
      Cancel
    </button>
  </header>

  <main class="min-h-0 flex-1 p-4">
    {#if view === 'loading'}
      <p class="text-sm text-brand-light" data-testid="markup-loading">Opening the markup panel...</p>
    {:else if view === 'message'}
      <div class="rounded-xl border border-prompt-border bg-prompt p-5" data-testid="markup-message">
        <p class="text-sm text-terracotta-ink">{message}</p>
        <button
          type="button"
          onclick={closeWindow}
          class="mt-4 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light"
        >
          Close
        </button>
      </div>
    {:else if view === 'sent'}
      <p class="text-sm font-medium" data-testid="markup-sent">Marks sent. Closing...</p>
    {:else if request}
      <div class="h-full">
        <PanelHost
          {html}
          fill
          toolResult={request.tool_result}
          onModelContext={(c) => void send(c.content)}
          onError={(m) => stop(m)}
        />
      </div>
    {/if}
  </main>
</div>

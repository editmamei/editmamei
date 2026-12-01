<script lang="ts">
  import { errorText } from '../errors';
  // A tool result that comes with a panel (an MCP Apps page): reads the page from the engine and hosts it inline.
  import { onMount } from 'svelte';
  import PanelHost from '../PanelHost.svelte';
  import { engine } from '../engine.svelte';
  import { chat } from './chat.svelte';
  import type { PanelRef } from './types';

  let { panel }: { panel: PanelRef } = $props();

  /** Tells this panel's questions apart from another panel's. */
  const panelId = crypto.randomUUID();
  let html = $state('');
  let error = $state('');

  // A panel may ask the engine for tools; only its own tool and read-only looks are allowed.
  const ALLOWED = new Set(['ps_get_preview', 'ps_inspect', 'gimp_get_preview', 'gimp_inspect']);

  onMount(async () => {
    try {
      await engine.ready();
      html = await engine.readPanel(panel.uri);
    } catch (e) {
      error = errorText(e);
    }
  });

  async function callTool(params: { name: string; arguments?: Record<string, unknown> }) {
    if (params.name !== panel.toolName && !ALLOWED.has(params.name)) {
      return { isError: true, content: [{ type: 'text', text: `The panel may not call ${params.name}.` }] };
    }
    // Same approval check as a call the model makes; the panel cannot start a companion window or collect a handoff.
    return await chat.panelToolCall(params, panelId);
  }
</script>

<div class="rounded-xl border border-prompt-border bg-prompt p-2" data-testid="chat-panel">
  {#if error}
    <p class="p-2 text-sm text-terracotta-ink">{error}</p>
  {:else if !html}
    <p class="p-2 text-sm text-brand-light">Opening the panel...</p>
  {:else}
    <PanelHost
      {html}
      toolInput={panel.input}
      toolResult={panel.result}
      {callTool}
      onModelContext={(c) => chat.panelModelContext(c.content)}
      onMessage={(m) => void chat.fromPanel(Array.isArray(m.content) ? m.content : [m.content], 'The user sent a message from the panel.')}
      onError={(m) => (error = m)}
    />
  {/if}
</div>

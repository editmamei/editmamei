<script lang="ts">
  import { errorText } from './errors';
  // Hosts one MCP Apps panel (a ui:// page) in a sandboxed iframe, with the host side of the protocol
  // (@modelcontextprotocol/ext-apps AppBridge). Generic: the markup window and the chat both use it.
  import { onDestroy, onMount } from 'svelte';
  import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';
  import { buildSrcdoc, PANEL_CSP } from './panel-host';
  import { version } from '../../package.json';

  type CallParams = { name: string; arguments?: Record<string, unknown> };
  type ToolResultLike = { content?: unknown[]; structuredContent?: unknown; isError?: boolean };
  type ModelContext = { content?: unknown[]; structuredContent?: unknown };

  let {
    html,
    toolInput = {},
    toolResult,
    callTool,
    onModelContext,
    onMessage,
    onClose,
    onError,
    theme = 'light',
    fill = false
  }: {
    /** The panel page (resources/read text). */
    html: string;
    toolInput?: Record<string, unknown>;
    /** The result the panel receives through ontoolresult. */
    toolResult?: ToolResultLike;
    /** Proxies the panel's tools/call. Left out: the panel is told it has no server tools. */
    callTool?: (params: CallParams) => Promise<ToolResultLike>;
    /** ui/update-model-context: what the panel wants the model to know (for markup, its Done). */
    onModelContext?: (context: ModelContext) => void;
    /** ui/message: the panel asks to send a chat message. Left out: declined. */
    onMessage?: (message: { role?: string; content?: unknown }) => void;
    /** The panel asked to be torn down. */
    onClose?: () => void;
    onError?: (message: string) => void;
    theme?: 'light' | 'dark';
    /** Fill the parent's height; otherwise the height follows the panel's own size reports. */
    fill?: boolean;
  } = $props();

  let frame: HTMLIFrameElement;
  let height = $state(420);
  let bridge: AppBridge | null = null;
  let initialized = false;

  async function deliver() {
    if (!bridge || !initialized) return;
    try {
      // Reactive proxies cannot be structured-cloned by postMessage: send plain copies.
      await bridge.sendToolInput({ arguments: $state.snapshot(toolInput) });
      if (toolResult) await bridge.sendToolResult($state.snapshot(toolResult) as never);
    } catch (e) {
      onError?.(errorText(e));
    }
  }

  onMount(() => {
    const win = frame.contentWindow;
    if (!win) {
      onError?.('The panel could not be shown.');
      return;
    }
    const b = new AppBridge(
      null,
      { name: 'editmamei-desktop', version },
      {
        updateModelContext: { text: {}, image: {} },
        ...(onMessage ? { message: { text: {} } } : {}),
        ...(callTool ? { serverTools: {} } : {})
      },
      { hostContext: { theme, displayMode: 'inline', availableDisplayModes: ['inline'], platform: 'desktop' } }
    );
    b.oninitialized = () => {
      initialized = true;
      void deliver();
    };
    b.onsizechange = (p) => {
      if (!fill && typeof p.height === 'number' && p.height > 0) height = Math.min(Math.ceil(p.height), 1400);
    };
    b.onupdatemodelcontext = async (params) => {
      onModelContext?.(params as ModelContext);
      return {};
    };
    if (onMessage) {
      b.onmessage = async (params) => {
        onMessage?.(params as { role?: string; content?: unknown });
        return {};
      };
    }
    if (callTool) {
      b.oncalltool = async (params) => (await callTool(params as CallParams)) as never;
    }
    b.onrequestteardown = () => onClose?.();
    bridge = b;
    // Connect before the page exists: its first message (ui/initialize) must find a listener.
    void b.connect(new PostMessageTransport(win, win)).then(() => {
      frame.srcdoc = buildSrcdoc(html);
    });
  });

  // A new result (the same page, a later call) goes to a panel that is already up.
  $effect(() => {
    void toolResult;
    void deliver();
  });

  onDestroy(() => {
    const b = bridge;
    bridge = null;
    if (b) {
      void b
        .teardownResource({})
        .catch(() => undefined)
        .finally(() => void b.close().catch(() => undefined));
    }
  });
</script>

<!-- sandbox without allow-same-origin: the page gets an opaque origin and can reach nothing of the app. -->
<iframe
  bind:this={frame}
  title="Panel"
  sandbox="allow-scripts"
  {...{ csp: PANEL_CSP }}
  class="w-full rounded-lg border border-prompt-border bg-white"
  style={fill ? 'height:100%' : `height:${height}px`}
  data-testid="panel-frame"
></iframe>

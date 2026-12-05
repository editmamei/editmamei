import { errorText } from './errors';
import { Client } from '@modelcontextprotocol/client';
import { LineTransport } from './transport';
import { onEngineLog, tauriIO } from './tauri-io';
import { MCP_APPS_EXTENSION, hasPanel, panelHtml } from './panel-host';
import { version } from '../../package.json';
import { bump } from './telemetry';
import { getStatus } from './cli';
import { prefersGimp } from './chat/tools';
import { moduleUpdateIn } from './module-update';

/** What the chat needs to know about one engine tool. */
export interface ToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** `_meta.ui.resourceUri` (or the flat `ui/resourceUri`): the panel page this tool's result is drawn in. */
  panelUri?: string;
  /** The tool's MCP annotations as the engine lists them (a missing flag is not the same as false). */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
}

export type EngineStatus = 'idle' | 'starting' | 'ready' | 'error';

/** A tool call's result, flattened for the screens. */
export interface ToolOutcome {
  isError: boolean;
  text: string;
  data: Record<string, unknown> | null;
}

export interface PingResult {
  isError: boolean;
  text: string;
  data: unknown;
}

/** Shared engine session state (Svelte 5 runes). One engine child per app. */
class EngineSession {
  status = $state<EngineStatus>('idle');
  error = $state('');
  toolCount = $state(0);
  serverName = $state('');
  serverVersion = $state('');
  readyMs = $state<number | null>(null); // initialize round trip
  startupMs = $state<number | null>(null); // ms since the window loaded, when ready
  ping = $state<PingResult | null>(null);
  pingMs = $state<number | null>(null);
  logs = $state<string[]>([]);
  toolNames = $state<string[]>([]);
  tools = $state.raw<ToolInfo[]>([]);
  /** null until resources/list has been asked; then whether the markup panel is among them. */
  panelsAvailable = $state<boolean | null>(null);
  /**
   * null until the status report has answered; then whether Photoshop is installed. In Auto the engine registers the
   * Photoshop tools even without Photoshop (a missed detection must never take them away), so this says which editor to use.
   */
  photoshopFound = $state<boolean | null>(null);
  /** The Pro module version this engine downloaded for its next start, or null. A new start loads it and clears this. */
  moduleReady = $state<string | null>(null);

  private client: Client | null = null;
  private logUnsub: (() => void) | null = null;

  private started(): boolean {
    return this.status === 'starting' || this.status === 'ready';
  }

  async connect(): Promise<void> {
    if (this.started()) return;
    this.status = 'starting';
    this.error = '';
    this.moduleReady = null;
    try {
      this.logUnsub ??= await onEngineLog((l) => {
        this.logs = [...this.logs.slice(-499), l];
        const v = moduleUpdateIn(l);
        if (v) this.moduleReady = v;
      });
      // The app hosts MCP Apps panels itself, so it says so (capabilities.extensions).
      const client = new Client(
        { name: 'editmamei-desktop', version },
        { capabilities: { extensions: { [MCP_APPS_EXTENSION]: {} } } }
      );
      const transport = new LineTransport(tauriIO);
      transport.onclose = () => {
        if (this.status === 'ready' || this.status === 'starting') {
          // The engine stopped while the app was open (a stop the app asked for sets 'idle' first).
          if (this.status === 'ready') bump({ name: 'engine_exits' });
          this.status = 'error';
          this.error = 'The engine process exited.';
        }
        this.client = null;
      };
      const t0 = performance.now();
      await client.connect(transport); // starts the engine, runs initialize
      this.readyMs = Math.round(performance.now() - t0);
      this.startupMs = Math.round(performance.now());
      const info = client.getServerVersion();
      this.serverName = info?.name ?? '';
      this.serverVersion = info?.version ?? '';
      const tools = await client.listTools();
      this.toolCount = tools.tools.length;
      this.toolNames = tools.tools.map((t) => t.name);
      this.tools = tools.tools.map((t) => {
        const meta = (t._meta ?? {}) as Record<string, unknown>;
        const ui = meta.ui as { resourceUri?: unknown } | undefined;
        const uri = typeof ui?.resourceUri === 'string' ? ui.resourceUri : meta['ui/resourceUri'];
        return {
          name: t.name,
          description: t.description ?? '',
          inputSchema: (t.inputSchema ?? { type: 'object' }) as Record<string, unknown>,
          ...(typeof uri === 'string' ? { panelUri: uri } : {}),
          annotations: {
            readOnlyHint: t.annotations?.readOnlyHint,
            destructiveHint: t.annotations?.destructiveHint,
            openWorldHint: t.annotations?.openWorldHint
          }
        };
      });
      this.client = client;
      this.status = 'ready';
      void this.checkPanels();
      this.editorsCheck = null;
      void this.checkEditors();
    } catch (e) {
      this.status = 'error';
      this.error = errorText(e);
    }
  }

  hasTool(name: string): boolean {
    return this.toolNames.includes(name);
  }

  /** The editor the engine drives: GIMP when it has GIMP tools and either no Photoshop ones or no Photoshop installed. */
  get editor(): 'Photoshop' | 'GIMP' {
    return prefersGimp(this.toolNames, this.photoshopFound) ? 'GIMP' : 'Photoshop';
  }

  private editorsCheck: Promise<void> | null = null;

  /**
   * Asks the status report whether Photoshop is installed, once per engine start (later calls wait on the same answer).
   * On any failure the answer stays unknown, which keeps Photoshop first.
   */
  checkEditors(): Promise<void> {
    this.editorsCheck ??= getStatus().then(
      (s) => {
        this.photoshopFound = s.editors.photoshop.found;
      },
      () => {
        this.photoshopFound = null;
      }
    );
    return this.editorsCheck;
  }

  /** Asks the engine which panels it serves (resources/list); a build without panels has none. */
  async checkPanels(): Promise<void> {
    if (!this.client) return;
    try {
      this.panelsAvailable = hasPanel(await this.client.listResources(), 'ui://editmamei/markup');
    } catch {
      this.panelsAvailable = false;
    }
  }

  /** The HTML of a ui:// panel page (resources/read). Throws a sentence when there is none. */
  async readPanel(uri: string): Promise<string> {
    if (!this.client) throw new Error('The engine is not running.');
    const html = panelHtml(await this.client.readResource({ uri }));
    if (html === null) throw new Error('The engine served no page for this panel.');
    return html;
  }

  /** Calls a tool and flattens the result (structured data when there is some). */
  async callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolOutcome> {
    if (!this.client) throw new Error('The engine is not running.');
    const res = await this.client.callTool({ name, arguments: args });
    const content = Array.isArray(res.content) ? res.content : [];
    const text = content
      .map((c) => (c.type === 'text' ? c.text : ''))
      .filter(Boolean)
      .join('\n');
    const data = (res.structuredContent ?? null) as Record<string, unknown> | null;
    return { isError: !!res.isError, text, data };
  }

  /** A raw tools/call (a panel's proxied request, or the chat's), with a long timeout and optional cancel. */
  async proxyCall(params: { name: string; arguments?: Record<string, unknown> }, signal?: AbortSignal) {
    if (!this.client) throw new Error('The engine is not running.');
    return this.client.callTool(params, { timeout: 180_000, ...(signal ? { signal } : {}) });
  }

  /** Waits for a connect that is already under way (the Home screen starts it) and starts one if there is none. */
  async ready(timeoutMs = 30_000): Promise<void> {
    if (this.status === 'idle' || this.status === 'error') await this.connect();
    const t0 = Date.now();
    while (this.status === 'starting' && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 150));
    if (this.status !== 'ready') throw new Error(this.error || 'The engine is not running.');
  }

  async runPing(): Promise<void> {
    if (!this.client) return;
    // Which editor to ask depends on whether Photoshop is installed.
    await this.checkEditors();
    if (!this.client) return;
    const t0 = performance.now();
    try {
      const res = await this.client.callTool({ name: this.editor === 'GIMP' ? 'gimp_ping' : 'ps_ping', arguments: {} });
      const content = Array.isArray(res.content) ? res.content : [];
      const text = content
        .map((c) => (c.type === 'text' ? c.text : ''))
        .filter(Boolean)
        .join('\n');
      let data: unknown = res.structuredContent ?? null;
      if (data == null) {
        try {
          data = JSON.parse(text);
        } catch {
          data = null;
        }
      }
      this.ping = { isError: !!res.isError, text, data };
    } catch (e) {
      this.ping = { isError: true, text: errorText(e), data: null };
    }
    this.pingMs = Math.round(performance.now() - t0);
  }

  async restart(): Promise<void> {
    await this.stop();
    await this.connect();
    await this.runPing();
  }

  async stop(): Promise<void> {
    const c = this.client;
    this.client = null;
    this.status = 'idle';
    if (c) await c.close().catch(() => {});
  }
}

export const engine = new EngineSession();

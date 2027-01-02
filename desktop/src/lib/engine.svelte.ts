import { errorText } from './errors';
import { Client } from '@modelcontextprotocol/client';
import { LineTransport } from './transport';
import { onEngineLog, tauriIO } from './tauri-io';
import { MCP_APPS_EXTENSION, hasPanel, panelHtml } from './panel-host';
import { version } from '../../package.json';
import { bump } from './telemetry';
import { getSettings, getStatus, openInWindow, setConfig, type DefaultEditorSetting, type SettingsFile } from './cli';
import { prefersGimp } from './chat/tools';
import { isVerbSurface } from './chat/verbs';
import type { ToolInfo } from './chat/types';
import { EDITOR_ID, drivenEditor, editorAwaitingRestart, openChoices, openTool, pingFromStatus, pingTool, type EditorName } from './tool-names';
import { moduleUpdateIn } from './module-update';
import { editorConnected, editorStarting, noEditorIn, type MissingEditor } from './guidance';
import type { TeamKey, TeamSettings } from '../../../src/core/team-settings';

/** What the chat needs to know about one engine tool; defined with the chat's shared core, which runs outside the app too. */
export type { ToolInfo };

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

/** How long after an answer that did not come in time the editor is asked again. */
const ASK_AGAIN = 15_000;
/** How many times: a few minutes, the longest a first start takes. After that the editor counts as not answering. */
const ASK_TIMES = 16;

/** Tools that leave every photo alone, so a restart after them loses nothing. */
const TOUCHES_NO_PHOTO: ReadonlySet<string> = new Set(['status', 'tool_guide', 'guides', 'my_mindset', 'ps_my_mindset', 'gimp_my_mindset']);

/** What a plan that only answers is asked with. A checklist or a mindset is kept in the engine, which a restart would lose. */
const PLAN_ONLY: ReadonlySet<string> = new Set(['op', 'document', 'job']);

/** Whether a restart after this call may lose something: a photo that is open in the engine, or what it keeps of an edit. */
function leavesWork(name: string, args: Record<string, unknown> = {}): boolean {
  if (name === 'plan_edit' && args.op === 'plan') return Object.keys(args).some((k) => !PLAN_ONLY.has(k));
  return !TOUCHES_NO_PHOTO.has(name);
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
  /** null until the status report has answered; then whether GIMP is installed. */
  gimpFound = $state<boolean | null>(null);
  /** null until the status report has answered (or from an older engine); then whether PhotoCraft is installed. */
  photocraftFound = $state<boolean | null>(null);
  /** The engine build's edition from the status report ('dev' shows tools still being built); null when unknown or an older engine. */
  engineEdition = $state<string | null>(null);
  /** The editors whose tools the engine has loaded, as the last `status` verb call reported them (verb surface only). */
  loadedEditors = $state<string[]>([]);
  /** The loaded ones that the engine did not find on this computer, from the same answer. */
  absentEditors = $state<string[]>([]);
  /** The loaded ones that did not answer, from the same answer. */
  private closedEditors = $state<string[]>([]);
  /** The saved `editor` setting: which editors the engine loads. */
  pinnedEditor = $state<SettingsFile['editor']>('auto');
  /** The saved `default_editor` setting: which loaded editor a verb call goes to when nothing else decides it. */
  defaultEditor = $state<DefaultEditorSetting>('auto');
  /** What the person set for their team; null while it is not known, and on an engine without those settings. */
  team = $state<TeamSettings | null>(null);
  /** The team settings that the Pro module follows itself, as `status` lists them. */
  teamFollowed = $state<readonly string[]>([]);
  /** The Pro module version this engine downloaded for its next start, or null. A new start loads it and clears this. */
  moduleReady = $state<string | null>(null);

  /** Counts the engine's starts. */
  starts = $state(0);
  /** A tool that may have opened or changed a photo ran since the engine started. */
  used = $state(false);

  private client: Client | null = null;
  private logUnsub: (() => void) | null = null;

  private started(): boolean {
    return this.status === 'starting' || this.status === 'ready';
  }

  async connect(): Promise<void> {
    if (this.started()) return;
    this.status = 'starting';
    this.starts++;
    this.used = false;
    this.error = '';
    this.moduleReady = null;
    this.loadedEditors = [];
    this.absentEditors = [];
    this.closedEditors = [];
    // It was about the engine before this start.
    this.ping = null;
    this.teamFollowed = [];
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
          ...(typeof meta['editmamei/family'] === 'string' ? { family: meta['editmamei/family'] } : {}),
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

  /** Whether the engine's tools are the verb surface (Engine 2): one tool per capability, the engine picks the editor. */
  get verbSurface(): boolean {
    return isVerbSurface(this.tools);
  }

  /**
   * The editor the engine drives. Per-editor tools: GIMP when it has GIMP tools and either no Photoshop ones or no
   * Photoshop installed. Verb surface: see `drivenEditor`.
   */
  get editor(): EditorName {
    if (this.verbSurface) {
      return drivenEditor({
        saved: this.defaultEditor,
        loaded: this.loadedEditors,
        absent: this.absentEditors,
        photoshopFound: this.photoshopFound,
        gimpFound: this.gimpFound,
        photocraftFound: this.photocraftFound,
        pinned: this.pinnedEditor
      });
    }
    return prefersGimp(this.toolNames, this.photoshopFound) ? 'GIMP' : 'Photoshop';
  }

  /** The editors a photo can be opened in now, the driven one first. Asks the engine what it has loaded when that is not known. */
  async openChoices(): Promise<EditorName[]> {
    await this.ready();
    if (this.verbSurface && !this.loadedEditors.length) await this.runPing();
    if (!this.verbSurface) return [this.editor];
    return openChoices({
      saved: this.defaultEditor,
      loaded: this.loadedEditors,
      absent: this.absentEditors,
      photoshopFound: this.photoshopFound,
      gimpFound: this.gimpFound,
      photocraftFound: this.photocraftFound,
      pinned: this.pinnedEditor
    });
  }

  /**
   * Opens a photo of this computer for the person, in the window of that editor. Throws a sentence when it did not open.
   * The engine's own GIMP and PhotoCraft may have no window, so it opens only Photoshop's.
   */
  async openFile(path: string, editor: EditorName): Promise<void> {
    if (editor !== 'Photoshop') return openInWindow(path, EDITOR_ID[editor] as 'gimp' | 'photocraft');
    await this.ready();
    const tool = openTool((n) => this.hasTool(n), editor);
    const out = await this.callTool(tool, { file_path: path, ...(tool === 'open_photo' ? { editor: EDITOR_ID[editor] } : {}) });
    if (out.isError) throw new Error(out.text || `${editor} could not open the photo. Make sure it is open, then try again.`);
  }

  /** Saves the default editor to the engine's settings file (`config set default_editor`) and takes it as the driven one. */
  async setDefaultEditor(value: DefaultEditorSetting): Promise<void> {
    await setConfig('default_editor', value);
    this.defaultEditor = value;
  }

  /** Takes over what the settings file says about the editors. Null: it could not be read. */
  followSettings(s: Pick<SettingsFile, 'editor' | 'default_editor'> | null): void {
    this.pinnedEditor = s?.editor ?? 'auto';
    this.defaultEditor = s?.default_editor ?? 'auto';
  }

  /** Saves which editors the engine may load (`config set editor`). */
  async setEditorPin(value: SettingsFile['editor']): Promise<void> {
    await setConfig('editor', value);
    this.pinnedEditor = value;
  }

  /** Saves one setting of the team; 'auto' takes it away. The engine reads it at its next call. */
  async setTeam(key: TeamKey, value: string): Promise<void> {
    await setConfig(`team.${key}`, value);
    const { [key]: _was, ...rest } = this.team ?? {};
    this.team = value === 'auto' ? rest : { ...rest, [key]: value };
  }

  private editorsCheck: Promise<void> | null = null;

  /**
   * Asks the status report whether Photoshop is installed, once per engine start (later calls wait on the same answer).
   * On any failure the answer stays unknown, which keeps Photoshop first.
   */
  checkEditors(): Promise<void> {
    this.editorsCheck ??= getStatus().then(
      async (s) => {
        this.photoshopFound = s.editors.photoshop.found;
        this.gimpFound = s.editors.gimp.found;
        this.photocraftFound = s.editors.photocraft?.found ?? null;
        this.engineEdition = s.edition ?? null;
        const settings = await getSettings().catch(() => null);
        this.followSettings(settings);
        this.team = settings?.team ?? null;
      },
      () => {
        this.photoshopFound = null;
      }
    );
    return this.editorsCheck;
  }

  /**
   * An installed editor that the engine has only after a restart. The person restarts it:
   * that closes the photos that are open in GIMP, or in a PhotoCraft without a window. Photoshop needs one only when
   * the engine started without it; else the engine looks for it again by itself.
   */
  get awaitingRestart(): EditorName | null {
    if (this.status !== 'ready') return null;
    return editorAwaitingRestart({
      loaded: this.loadedEditors,
      absent: this.absentEditors,
      photoshopFound: this.photoshopFound,
      gimpFound: this.gimpFound,
      photocraftFound: this.photocraftFound,
      pinned: this.pinnedEditor
    });
  }

  /**
   * What keeps every edit from happening, or null: also while it is not known, because the status report or the engine has
   * not answered, or failed to. An editor that answers wins over a report that missed it, and one that is only closed counts
   * as here.
   */
  get missingEditor(): MissingEditor | null {
    if (!this.ping || this.ping.isError || this.photoshopFound === null || this.gimpFound === null) return null;
    const here = this.loadedEditors.filter((e) => !this.absentEditors.includes(e));
    if (editorConnected(this.ping) || here.some((e) => !this.closedEditors.includes(e))) return null;
    const found = { photoshop: this.photoshopFound, gimp: this.gimpFound, photocraft: this.photocraftFound };
    if (noEditorIn({ photoshop: { found: found.photoshop }, gimp: { found: found.gimp }, photocraft: { found: found.photocraft === true } })) return 'none';
    if (here.length || !this.loadedEditors.length) return null;
    if (this.awaitingRestart) return 'restart';
    return this.pinnedEditor !== 'auto' && found[this.pinnedEditor] === false ? 'left-out' : null;
  }

  /**
   * Finds out whether there is an editor to work in, for a screen that needs one (`missingEditor` has the answer). The
   * engine is asked when the report or the `editor` setting leaves room for there being none.
   */
  async lookForEditor(): Promise<void> {
    await this.checkEditors();
    if ((!this.ping || this.ping.isError) && (this.photoshopFound === false || this.pinnedEditor !== 'auto')) await this.runPing();
  }

  /** Looks for the editors again ("Check again"), and asks the engine about the one it drives. */
  async lookAgain(): Promise<void> {
    if (!this.started()) await this.connect();
    else {
      // A report that is still being made may be from before the install: a fresh one follows it.
      await this.checkEditors();
      this.editorsCheck = null;
    }
    await this.runPing();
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
    this.used ||= leavesWork(name, args);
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
    this.used ||= leavesWork(params.name, params.arguments);
    return this.client.callTool(params, { timeout: 180_000, ...(signal ? { signal } : {}) });
  }

  /** Waits for a connect that is already under way (the Home screen starts it) and starts one if there is none. */
  async ready(timeoutMs = 30_000): Promise<void> {
    const starts = this.status === 'idle' || this.status === 'error';
    if (starts) await this.connect();
    const t0 = Date.now();
    while (this.status === 'starting' && Date.now() - t0 < timeoutMs) await new Promise((r) => setTimeout(r, 150));
    if (this.status !== 'ready') throw new Error(this.error || 'The engine is not running.');
    // The start took away what a screen was told about the editor, and that screen does not ask again by itself.
    if (starts && this.wanted) void this.runPing();
  }

  private again: ReturnType<typeof setTimeout> | undefined;
  private asked = 0;
  /** A screen has asked about the editor since the app opened. */
  private wanted = false;
  /** Counts the questions to the editor. */
  private questions = 0;
  /** The newest question that was answered: the answer to an older one says nothing new. */
  private heard = 0;

  /** An editor that may still be starting is asked again until it answers: nobody has to press Check again for it. */
  private askAgain(): void {
    clearTimeout(this.again);
    if (!editorStarting(this.ping)) return;
    if (this.asked >= ASK_TIMES) {
      this.ping = { ...this.ping!, data: { ...(this.ping!.data as Record<string, unknown>), starting: false } };
      return;
    }
    const client = this.client;
    this.again = setTimeout(() => {
      if (!client || client !== this.client || !editorStarting(this.ping)) return;
      this.asked++;
      void this.askEditor();
    }, ASK_AGAIN);
  }

  /** Asks the editor now, and again for a while if it does not answer in time. */
  runPing(): Promise<void> {
    this.asked = 0;
    return this.askEditor();
  }

  private async askEditor(): Promise<void> {
    this.wanted = true;
    const client = this.client;
    if (!client) return;
    const question = ++this.questions;
    /** An engine that is gone, or a newer answer, leaves nothing to say. */
    const late = () => client !== this.client || question < this.heard;
    // Which editor to ask depends on whether Photoshop is installed.
    await this.checkEditors();
    if (client !== this.client) return;
    const t0 = performance.now();
    try {
      const tool = pingTool((n) => this.hasTool(n), this.editor);
      const res = await client.callTool({ name: tool, arguments: {} });
      if (late()) return;
      this.heard = question;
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
      if (tool === 'status') {
        // The verb surface has no per-editor ping: the status verb says which editors are loaded and answering.
        const followed = (res.structuredContent as { team_settings_followed?: unknown } | undefined)?.team_settings_followed;
        this.teamFollowed = Array.isArray(followed) ? followed.map(String) : [];
        const editors = (res.structuredContent as { editors?: { editor: string; loaded: boolean; not_running?: string }[] } | undefined)?.editors;
        // First: which editor the ping is about depends on what is loaded.
        if (editors) {
          this.loadedEditors = editors.filter((e) => e.loaded).map((e) => e.editor);
          this.absentEditors = editors.filter((e) => e.not_running === 'absent').map((e) => e.editor);
          const silent = (res.structuredContent as { unreachable?: unknown } | undefined)?.unreachable;
          const names = Array.isArray(silent) ? silent.map(String) : [];
          this.closedEditors = Object.entries(EDITOR_ID)
            .filter(([label]) => names.some((n) => n.startsWith(`${label}:`)))
            .map(([, id]) => id);
        }
        this.ping = pingFromStatus({ isError: !!res.isError, text, data: (res.structuredContent ?? null) as Record<string, unknown> | null }, this.editor);
      } else {
        this.ping = { isError: !!res.isError, text, data };
      }
    } catch (e) {
      if (late()) return;
      this.heard = question;
      this.ping = { isError: true, text: errorText(e), data: null };
    }
    this.pingMs = Math.round(performance.now() - t0);
    this.askAgain();
  }

  private restarts: Promise<void> = Promise.resolve();

  /** One restart at a time: a second one waits for the first. */
  restart(): Promise<void> {
    const next = async () => {
      await this.stop();
      await this.connect();
    };
    this.restarts = this.restarts.then(next, next);
    // An editor that does not answer holds up its own answer, not the next restart.
    return this.restarts.then(() => this.runPing());
  }

  /** When no restart is under way any more. */
  settled(): Promise<void> {
    return this.restarts.catch(() => {});
  }

  async stop(): Promise<void> {
    const c = this.client;
    this.client = null;
    this.status = 'idle';
    if (c) await c.close().catch(() => {});
  }
}

export const engine = new EngineSession();

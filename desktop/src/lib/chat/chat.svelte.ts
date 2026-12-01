// The chat's state: one in-memory conversation (never written to disk), the provider status and the turn runner.
import { engine } from '../engine.svelte';
import { sanitizeBlocks } from '../panel-host';
import {
  anthropicKeyIsSet,
  anthropicProvider,
  tauriAnthropicIO
} from './anthropic';
import { COMPACT_NOTICE, ContextBudget } from './compact';
import { runTurn, type ToolRun } from './loop';
import { ollamaList, ollamaProvider, ollamaShow, setAllowRemote, tauriOllamaIO, type OllamaModelInfo } from './ollama';
import { systemPrompt } from './prompt';
import { outcomeFromResult } from './results';
import { baseName } from './describe';
import { aiSettings, saveAiSettings } from './settings.svelte';
import { gatePanelCall, type ToolCard } from './panel-call';
import { approvalNeed, isChatDenied, selectTools, toToolSpecs, withoutPanelArgs, type ApprovalNeed, type ToolsMode } from './tools';
import type { ChatMsg, Provider, ToolCall } from './types';

/** Local models get shorter tool descriptions (their context is small); hosted ones get the full text. */
const LOCAL_DESCRIPTION_CHARS = 360;
const HOSTED_DESCRIPTION_CHARS = 1200;
/** Each field description inside a local model's tool schemas (hosted models get them whole). */
const LOCAL_FIELD_CHARS = 80;

class ChatStore {
  messages = $state<ChatMsg[]>([]);
  busy = $state(false);
  toolsOverride = $state<ToolsMode | null>(null);
  ollamaModels = $state.raw<OllamaModelInfo[]>([]);
  ollamaError = $state('');
  ollamaLoaded = $state(false);
  keySet = $state(false);
  vision = $state(false);
  thinking = $state(false);
  supportsTools = $state(true);
  /**
   * What a panel last told the model through updateModelContext. It is context for the NEXT user turn: shown as
   * a chip and added to the conversation when the user sends, never a turn by itself. A newer update replaces it.
   */
  panelContext = $state<{ text: string; images: { data: string; mimeType: string }[] } | null>(null);
  /** ui/message that arrived while a turn was running; it joins the conversation when the turn ends (no turn of its own). */
  private queued: ChatMsg[] = [];
  /** Approval cards for calls a panel made (the model's own calls show their card in the conversation). */
  panelCards = $state<ToolCard[]>([]);
  private abort: AbortController | null = null;
  /** Prompt size and shortening state of this chat (local models only). */
  private budget: ContextBudget | null = null;
  /** Tool names the user allowed for the rest of this chat (writes that are not destructive, open-world or path-taking). */
  private allowedForChat = new Set<string>();
  private resolvers = new Map<string, (ok: boolean) => void>();

  /** A visible warning that does not stop the chat, or ''. */
  get warning(): string {
    if (aiSettings.provider === 'ollama' && !this.ollamaError && aiSettings.ollamaModel && !this.supportsTools) {
      return `${aiSettings.ollamaModel} does not support tools, so it can talk but cannot work on your photos. Choose a model that lists tools.`;
    }
    return '';
  }

  /** A tool call is waiting for the user's Allow or Deny. */
  get waitingForApproval(): boolean {
    return this.panelCards.length > 0 || this.messages.some((m) => m.role === 'tool' && m.approval?.state === 'asking');
  }

  /** The turn is running and nothing on screen is moving: the model has not answered yet (or the engine is still starting). */
  get awaitingModel(): boolean {
    if (!this.busy) return false;
    const last = this.messages[this.messages.length - 1];
    return !last || last.role === 'user' || (last.role === 'assistant' && !last.text && !last.error && !last.toolCalls.length);
  }

  /** The file name of the photo opened most recently in this chat, for plain-words cards. */
  get lastOpenedName(): string | undefined {
    for (let i = this.messages.length - 1; i >= 0; i--) {
      const m = this.messages[i];
      if (m.role === 'tool' && /^(ps|gimp)_open_document$/.test(m.name) && typeof m.args.file_path === 'string') {
        return baseName(m.args.file_path);
      }
    }
    return undefined;
  }

  /** Switches the chat to the user's Anthropic key. True when a key is saved, so the chat can send right away. */
  async useAnthropic(): Promise<boolean> {
    aiSettings.provider = 'anthropic';
    saveAiSettings();
    this.toolsOverride = null;
    await this.refresh();
    return this.keySet;
  }

  get toolsMode(): ToolsMode {
    return this.toolsOverride ?? (aiSettings.provider === 'anthropic' ? 'all' : 'focused');
  }

  /** Why the chat cannot send yet, or '' when it can. */
  get blocker(): string {
    if (aiSettings.provider === 'anthropic') return this.keySet ? '' : 'Add your Anthropic API key in Settings.';
    if (this.ollamaError) return this.ollamaError;
    if (!this.ollamaLoaded) return 'Looking for Ollama...';
    if (!this.ollamaModels.length) return 'Ollama has no models yet. Pull one, then refresh.';
    if (!aiSettings.ollamaModel) return 'Choose a model.';
    return '';
  }

  /** Counts refreshes, so a slow earlier one (an address that does not answer) cannot overwrite a later result. */
  private refreshSeq = 0;

  async refresh(): Promise<void> {
    const seq = ++this.refreshSeq;
    let keySet = false;
    try {
      keySet = await anthropicKeyIsSet();
    } catch {
      keySet = false;
    }
    let models: OllamaModelInfo[] = [];
    let error = '';
    try {
      await setAllowRemote(aiSettings.allowRemote);
      models = await ollamaList(aiSettings.ollamaUrl);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    if (seq !== this.refreshSeq) return;
    this.keySet = keySet;
    this.ollamaModels = models;
    this.ollamaError = error;
    if (!error && !models.some((m) => m.name === aiSettings.ollamaModel)) {
      aiSettings.ollamaModel = models[0]?.name ?? '';
    }
    this.ollamaLoaded = true;
    await this.refreshCapabilities();
  }

  async refreshCapabilities(): Promise<void> {
    this.vision = false;
    this.thinking = false;
    this.supportsTools = true;
    if (aiSettings.provider !== 'ollama' || !aiSettings.ollamaModel || this.ollamaError) return;
    try {
      const caps = await ollamaShow(aiSettings.ollamaUrl, aiSettings.ollamaModel);
      this.vision = caps.includes('vision');
      this.thinking = caps.includes('thinking');
      this.supportsTools = caps.includes('tools');
    } catch {
      // an older Ollama without capabilities: assume a text model that can call tools
    }
  }

  private provider(): Provider {
    if (aiSettings.provider === 'anthropic') {
      return anthropicProvider(tauriAnthropicIO(), aiSettings.anthropicModel);
    }
    if (!this.budget || this.budget.numCtx !== aiSettings.numCtx) this.budget = new ContextBudget(aiSettings.numCtx);
    return ollamaProvider(tauriOllamaIO(aiSettings.ollamaUrl), {
      model: aiSettings.ollamaModel,
      numCtx: aiSettings.numCtx,
      vision: this.vision,
      thinking: this.thinking,
      budget: this.budget,
      onCompacted: () => this.messages.splice(Math.max(this.messages.length - 1, 0), 0, { role: 'notice', text: COMPACT_NOTICE })
    });
  }

  needsApproval(call: ToolCall): ApprovalNeed | null {
    const tool = engine.tools.find((t) => t.name === call.name);
    const need = approvalNeed(tool);
    if (need && !need.everyTime && this.allowedForChat.has(call.name)) return null;
    return need;
  }

  approve(call: ToolCall, signal: AbortSignal): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolvers.get(call.id)?.(false);
      this.resolvers.set(call.id, resolve);
      signal.addEventListener('abort', () => this.decide(call.id, call.name, 'deny'), { once: true });
    });
  }

  /** The user's answer on an Allow / Deny card. "allow-chat" is honored only where no everyTime rule applies. */
  decide(callId: string, name: string, answer: 'allow' | 'allow-chat' | 'deny'): void {
    const r = this.resolvers.get(callId);
    if (!r) return;
    this.resolvers.delete(callId);
    if (answer === 'allow-chat') {
      const need = approvalNeed(engine.tools.find((t) => t.name === name));
      if (need && !need.everyTime && !isChatDenied(name)) this.allowedForChat.add(name);
    }
    r(answer !== 'deny');
  }

  private async runTool(call: ToolCall, signal: AbortSignal): Promise<ToolRun> {
    if (isChatDenied(call.name)) throw new Error(`"${call.name}" is not available in the chat.`);
    // The chat renders panels itself, so the companion window and handoff collection never apply here.
    const raw = await engine.proxyCall({ name: call.name, arguments: withoutPanelArgs(call.args) }, signal);
    const outcome = outcomeFromResult(raw);
    const panelUri = engine.tools.find((t) => t.name === call.name)?.panelUri;
    if (!panelUri || outcome.isError) return outcome;
    return {
      ...outcome,
      panel: {
        uri: panelUri,
        toolName: call.name,
        input: withoutPanelArgs(call.args),
        result: { content: raw.content as unknown[], structuredContent: raw.structuredContent }
      }
    };
  }

  /** A tool call from a panel: refused when the chat denies it, asked about like a model call, then sent without panel-only arguments. */
  async panelToolCall(params: { name: string; arguments?: Record<string, unknown> }) {
    if (isChatDenied(params.name)) {
      return { isError: true, content: [{ type: 'text', text: `"${params.name}" is not available in the chat.` }] };
    }
    const call: ToolCall = { id: crypto.randomUUID(), name: params.name, args: params.arguments ?? {} };
    const ok = await gatePanelCall(
      call,
      {
        needsApproval: (c) => this.needsApproval(c),
        approve: (c, s) => this.approve(c, s),
        show: (card) => {
          this.panelCards.push(card);
          return () => {
            this.panelCards = this.panelCards.filter((c) => c.callId !== card.callId);
          };
        }
      },
      new AbortController().signal
    );
    if (!ok) return { isError: true, content: [{ type: 'text', text: 'The user declined this action.' }] };
    return await engine.proxyCall({ name: params.name, arguments: withoutPanelArgs(params.arguments) });
  }

  private async runLoop(): Promise<void> {
    this.busy = true;
    const abort = new AbortController();
    this.abort = abort;
    try {
      await engine.ready();
      const provider = this.provider();
      const hosted = provider.id === 'anthropic';
      // A model without tool support would answer 400 to a request that lists tools: send none.
      const tools = this.warning
        ? []
        : hosted
          ? toToolSpecs(selectTools(engine.tools, this.toolsMode), HOSTED_DESCRIPTION_CHARS)
          : toToolSpecs(selectTools(engine.tools, this.toolsMode), LOCAL_DESCRIPTION_CHARS, LOCAL_FIELD_CHARS);
      await runTurn(
        this.messages,
        {
          provider,
          tools,
          system: systemPrompt({
            canSeeImages: provider.sendsImages,
            editor: engine.hasTool('ps_ping') ? 'Photoshop' : 'GIMP'
          }),
          thinkingModel: !hosted && this.thinking,
          runTool: (c, s) => this.runTool(c, s),
          needsApproval: (c) => this.needsApproval(c),
          approve: (c, s) => this.approve(c, s)
        },
        abort.signal
      );
    } catch (e) {
      this.messages.push({ role: 'notice', text: e instanceof Error ? e.message : String(e) });
    } finally {
      this.abort = null;
      this.busy = false;
      for (const m of this.queued.splice(0)) this.messages.push(m);
    }
  }

  async send(text: string): Promise<void> {
    const t = text.trim();
    if (!t || this.busy || this.blocker) return;
    const ctx = this.panelContext;
    this.panelContext = null;
    if (ctx) this.messages.push({ role: 'user', text: ctx.text, images: ctx.images, fromPanel: true });
    this.messages.push({ role: 'user', text: t });
    await this.runLoop();
  }

  private blocksOf(content: unknown, fallbackText: string) {
    const blocks = sanitizeBlocks(content);
    const text = blocks
      .map((b) => (b.type === 'text' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
    const images = blocks.flatMap((b) => (b.type === 'image' ? [{ data: b.data, mimeType: b.mimeType }] : []));
    return { text: text || fallbackText, images };
  }

  /** updateModelContext: kept for the next user turn (MCP Apps semantics), not a turn by itself. */
  panelModelContext(content: unknown): void {
    this.panelContext = this.blocksOf(content, 'The user sent an update from the panel.');
  }

  /** ui/message: the only panel call that starts a turn (queued, without one, while another turn runs). */
  async fromPanel(content: unknown, fallbackText: string): Promise<void> {
    const { text, images } = this.blocksOf(content, fallbackText);
    const msg: ChatMsg = { role: 'user', text, images, fromPanel: true };
    if (this.busy) {
      this.queued.push(msg);
      return;
    }
    if (this.blocker) {
      this.messages.push(msg);
      return;
    }
    this.messages.push(msg);
    await this.runLoop();
  }

  stop(): void {
    this.abort?.abort();
  }

  clear(): void {
    this.stop();
    this.queued = [];
    this.panelContext = null;
    this.allowedForChat.clear();
    this.budget = null;
    for (const r of this.resolvers.values()) r(false);
    this.resolvers.clear();
    this.panelCards = [];
    this.messages = [];
  }
}

export const chat = new ChatStore();

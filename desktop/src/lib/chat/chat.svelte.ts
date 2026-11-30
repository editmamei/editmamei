// The chat's state: one in-memory conversation (never written to disk), the provider status and the turn runner.
import { engine } from '../engine.svelte';
import { sanitizeBlocks } from '../panel-host';
import {
  anthropicKeyIsSet,
  anthropicProvider,
  tauriAnthropicIO
} from './anthropic';
import { runTurn, type ToolRun } from './loop';
import { ollamaList, ollamaProvider, ollamaShow, tauriOllamaIO, type OllamaModelInfo } from './ollama';
import { systemPrompt } from './prompt';
import { outcomeFromResult } from './results';
import { aiSettings } from './settings.svelte';
import { selectTools, toToolSpecs, type ToolsMode } from './tools';
import type { ChatMsg, Provider, ToolCall } from './types';

/** Local models get shorter tool descriptions (their context is small); hosted ones get the full text. */
const LOCAL_DESCRIPTION_CHARS = 360;
const HOSTED_DESCRIPTION_CHARS = 1200;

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
  /** Panel context that arrived while a turn was running; it joins the conversation when the turn ends. */
  private queued: ChatMsg[] = [];
  private abort: AbortController | null = null;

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

  async refresh(): Promise<void> {
    try {
      this.keySet = await anthropicKeyIsSet();
    } catch {
      this.keySet = false;
    }
    try {
      this.ollamaModels = await ollamaList(aiSettings.ollamaUrl, aiSettings.allowRemote);
      this.ollamaError = '';
      if (!this.ollamaModels.some((m) => m.name === aiSettings.ollamaModel)) {
        aiSettings.ollamaModel = this.ollamaModels[0]?.name ?? '';
      }
    } catch (e) {
      this.ollamaModels = [];
      this.ollamaError = e instanceof Error ? e.message : String(e);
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
      const caps = await ollamaShow(aiSettings.ollamaUrl, aiSettings.allowRemote, aiSettings.ollamaModel);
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
    return ollamaProvider(tauriOllamaIO(aiSettings.ollamaUrl, aiSettings.allowRemote), {
      model: aiSettings.ollamaModel,
      numCtx: aiSettings.numCtx,
      vision: this.vision,
      thinking: this.thinking
    });
  }

  private async runTool(call: ToolCall, signal: AbortSignal): Promise<ToolRun> {
    const raw = await engine.proxyCall({ name: call.name, arguments: call.args }, signal);
    const outcome = outcomeFromResult(raw);
    const panelUri = engine.tools.find((t) => t.name === call.name)?.panelUri;
    if (!panelUri || outcome.isError) return outcome;
    return {
      ...outcome,
      panel: {
        uri: panelUri,
        toolName: call.name,
        input: call.args,
        result: { content: raw.content as unknown[], structuredContent: raw.structuredContent }
      }
    };
  }

  private async runLoop(): Promise<void> {
    this.busy = true;
    const abort = new AbortController();
    this.abort = abort;
    try {
      await engine.ready();
      const provider = this.provider();
      const hosted = provider.id === 'anthropic';
      const tools = toToolSpecs(
        selectTools(engine.tools, this.toolsMode),
        hosted ? HOSTED_DESCRIPTION_CHARS : LOCAL_DESCRIPTION_CHARS
      );
      await runTurn(
        this.messages,
        {
          provider,
          tools,
          system: systemPrompt({
            canSeeImages: provider.sendsImages,
            editor: engine.hasTool('ps_ping') ? 'Photoshop' : 'GIMP'
          }),
          runTool: (c, s) => this.runTool(c, s)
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
    this.messages.push({ role: 'user', text: t });
    await this.runLoop();
  }

  /** What a panel told the model (updateModelContext, or a ui/message): shown as a chip and sent on. */
  async fromPanel(content: unknown, fallbackText: string): Promise<void> {
    const blocks = sanitizeBlocks(content);
    const text = blocks
      .map((b) => (b.type === 'text' ? b.text : ''))
      .filter(Boolean)
      .join('\n');
    const images = blocks.flatMap((b) => (b.type === 'image' ? [{ data: b.data, mimeType: b.mimeType }] : []));
    const msg: ChatMsg = { role: 'user', text: text || fallbackText, images, fromPanel: true };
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
    this.messages = [];
  }
}

export const chat = new ChatStore();

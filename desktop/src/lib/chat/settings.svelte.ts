// AI model settings. Nothing secret lives here (keys are in the OS keychain, behind Rust; the saved provider list is a file Rust owns);
// these are preferences kept in the webview's local storage.
import { DEFAULT_ANTHROPIC_MODEL } from './anthropic';
import type { ApprovalMode } from './approvals';

export type ProviderKind = 'ollama' | 'anthropic' | 'openai-compatible';

export interface AiSettings {
  provider: ProviderKind;
  /** The saved OpenAI-compatible provider the chat uses when `provider` is 'openai-compatible'. */
  providerId: string;
  ollamaUrl: string;
  ollamaModel: string;
  numCtx: number;
  /** Lets the Ollama address be a host other than this computer. */
  allowRemote: boolean;
  /** Ollama has been added as a model in Settings > AI models (it is a card there, and a choice in the chat). */
  ollamaAdded: boolean;
  anthropicModel: string;
  /**
   * 'all' (the default): every tool the chat is offered runs without asking. 'risky': calls that can discard work,
   * reach the web or name a file ask first. Tools the chat is never offered (scripts, actions, batches) stay out either way.
   */
  approvals: ApprovalMode;
  /** Editmamei AI gets the shorter tool list (fewer tokens per call). */
  editmameiAiLightTools: boolean;
  /** Where the chat saves the files the person asks for; '' is the Downloads folder. */
  exportDir: string;
}

export const DEFAULT_SETTINGS: AiSettings = {
  provider: 'ollama',
  providerId: '',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: '',
  numCtx: 16384,
  allowRemote: false,
  ollamaAdded: false,
  anthropicModel: DEFAULT_ANTHROPIC_MODEL,
  approvals: 'all',
  editmameiAiLightTools: true,
  exportDir: ''
};

const KEY = 'editmamei.ai.settings.v1';

/** An export folder the chat can be told: empty (Downloads), or a full path on one line. */
export function isExportDir(v: string): boolean {
  const t = v.trim();
  if (!t) return true;
  // eslint-disable-next-line no-control-regex
  if (t.length > 1024 || /[\u0000-\u001f\u007f]/.test(t)) return false;
  if (/^[\\/]{2}/.test(t)) return false;
  return /^[A-Za-z]:[\\/]/.test(t) || t.startsWith('/');
}

/** Reads stored settings, keeping only values of the right type. */
export function parseSettings(raw: string | null): AiSettings {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (v.provider === 'ollama' || v.provider === 'anthropic' || v.provider === 'openai-compatible') out.provider = v.provider;
    if (typeof v.providerId === 'string' && /^[0-9a-f]{16}$/.test(v.providerId)) out.providerId = v.providerId;
    if (typeof v.ollamaUrl === 'string' && v.ollamaUrl.length < 300) out.ollamaUrl = v.ollamaUrl;
    if (typeof v.ollamaModel === 'string' && v.ollamaModel.length < 200) out.ollamaModel = v.ollamaModel;
    if (typeof v.numCtx === 'number' && v.numCtx >= 2048 && v.numCtx <= 262144) out.numCtx = Math.round(v.numCtx);
    if (typeof v.allowRemote === 'boolean') out.allowRemote = v.allowRemote;
    // Settings saved before Ollama became an explicit card: someone who chose Ollama or picked one of its models had it set up.
    out.ollamaAdded =
      typeof v.ollamaAdded === 'boolean' ? v.ollamaAdded : v.provider === 'ollama' || out.ollamaModel !== '';
    if (typeof v.anthropicModel === 'string' && v.anthropicModel.length < 200 && v.anthropicModel.trim())
      out.anthropicModel = v.anthropicModel.trim();
    if (v.approvals === 'all' || v.approvals === 'risky') out.approvals = v.approvals;
    if (typeof v.editmameiAiLightTools === 'boolean') out.editmameiAiLightTools = v.editmameiAiLightTools;
    if (typeof v.exportDir === 'string' && isExportDir(v.exportDir)) out.exportDir = v.exportDir.trim();
  } catch {
    // keep the defaults
  }
  return out;
}

function load(): AiSettings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export const aiSettings = $state<AiSettings>(load());

export function saveAiSettings(): void {
  try {
    localStorage.setItem(KEY, JSON.stringify($state.snapshot(aiSettings)));
  } catch {
    // storage is not available; the settings last until the app closes
  }
}

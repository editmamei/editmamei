// AI model settings. Nothing secret lives here (keys are in the OS keychain, behind Rust; the saved provider list is a file Rust owns);
// these are preferences kept in the webview's local storage.
import { DEFAULT_ANTHROPIC_MODEL } from './anthropic';
import type { ApprovalMode } from './approvals';

export type ProviderKind = 'ollama' | 'anthropic' | 'openai-compatible';

export interface AiSettings {
  provider: ProviderKind;
  /** The saved OpenAI-compatible provider the chat uses when `provider` is 'openai-compatible'. */
  providerId: string;
  /** The model of that provider the chat uses; '' or one no longer switched on means its first. */
  providerModel: string;
  ollamaUrl: string;
  ollamaModel: string;
  numCtx: number;
  /** Lets the Ollama address be a host other than this computer. */
  allowRemote: boolean;
  /** Ollama has been added in Settings > AI providers (it is a card there, and a choice in the chat). */
  ollamaAdded: boolean;
  /** The Ollama models switched on for the chat's picker. */
  ollamaChosen: string[];
  anthropicModel: string;
  /** The Anthropic models switched on for the chat's picker. */
  anthropicChosen: string[];
  /**
   * 'all' (the default): every tool the chat is offered runs without asking. 'risky': calls that can discard work,
   * reach the web or name a file ask first. Tools the chat is never offered (scripts, actions, batches) stay out either way.
   */
  approvals: ApprovalMode;
  /** Editmamei AI gets the shorter tool list (fewer tokens per call). */
  editmameiAiLightTools: boolean;
  /** Where the chat saves the files the person asks for; '' is the Downloads folder. */
  exportDir: string;
  /** The folder the chat may read anything inside without asking; '' is none. Never the home folder or above it. */
  workFolder: string;
  /** Focused or All, per provider card (`ollama`, `anthropic`, `saved:<id>`), once the person chose one. */
  toolsModes: Record<string, 'focused' | 'all'>;
}

export const DEFAULT_SETTINGS: Readonly<AiSettings> = {
  provider: 'ollama',
  providerId: '',
  providerModel: '',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: '',
  numCtx: 16384,
  allowRemote: false,
  ollamaAdded: false,
  ollamaChosen: [],
  anthropicModel: DEFAULT_ANTHROPIC_MODEL,
  anthropicChosen: [DEFAULT_ANTHROPIC_MODEL],
  approvals: 'all',
  editmameiAiLightTools: true,
  exportDir: '',
  workFolder: '',
  toolsModes: {}
};

const KEY = 'editmamei.ai.settings.v1';

/** A fresh copy of the defaults (the lists are not shared with DEFAULT_SETTINGS). */
const defaults = (): AiSettings => ({
  ...DEFAULT_SETTINGS,
  ollamaChosen: [...DEFAULT_SETTINGS.ollamaChosen],
  anthropicChosen: [...DEFAULT_SETTINGS.anthropicChosen],
  toolsModes: {}
});

/** An export folder the chat can be told: empty (Downloads), or a full path on one line. */
export function isExportDir(v: string): boolean {
  const t = v.trim();
  if (!t) return true;
  // eslint-disable-next-line no-control-regex
  if (t.length > 1024 || /[\u0000-\u001f\u007f]/.test(t)) return false;
  if (/^[\\/]{2}/.test(t)) return false;
  return /^[A-Za-z]:[\\/]/.test(t) || t.startsWith('/');
}

/** Whether pasted text, apart from the ends, holds a control character such as a line break (an input would turn it into a space). */
export function hasHiddenCharacters(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(text.trim());
}

const MAX_CHOSEN = 100;

/** A stored list of model names: strings of a sane length, no repeats, at most MAX_CHOSEN; null when it is not a list. */
function modelList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const t = x.trim();
    if (t && t.length < 200 && !out.includes(t)) out.push(t);
  }
  return out.slice(0, MAX_CHOSEN);
}

/** A stored Focused/All choice per provider: only known provider keys and the two modes, at most 50. */
function toolsModeMap(v: unknown): Record<string, 'focused' | 'all'> {
  const out: Record<string, 'focused' | 'all'> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, m] of Object.entries(v).slice(0, 50)) {
    if ((m === 'focused' || m === 'all') && /^(ollama|anthropic|saved:[0-9a-fA-F]{16})$/.test(k)) out[k] = m;
  }
  return out;
}

/** Reads stored settings, keeping only values of the right type. */
export function parseSettings(raw: string | null): AiSettings {
  const out = defaults();
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (v.provider === 'ollama' || v.provider === 'anthropic' || v.provider === 'openai-compatible') out.provider = v.provider;
    if (typeof v.providerId === 'string' && /^[0-9a-fA-F]{16}$/.test(v.providerId)) out.providerId = v.providerId;
    if (typeof v.ollamaUrl === 'string' && v.ollamaUrl.length < 300) out.ollamaUrl = v.ollamaUrl;
    if (typeof v.ollamaModel === 'string' && v.ollamaModel.length < 200) out.ollamaModel = v.ollamaModel;
    if (typeof v.numCtx === 'number' && v.numCtx >= 2048 && v.numCtx <= 262144) out.numCtx = Math.round(v.numCtx);
    if (typeof v.allowRemote === 'boolean') out.allowRemote = v.allowRemote;
    // Settings saved before Ollama became an explicit card: someone who chose Ollama or picked one of its models had it set up.
    out.ollamaAdded =
      typeof v.ollamaAdded === 'boolean' ? v.ollamaAdded : v.provider === 'ollama' || out.ollamaModel !== '';
    if (typeof v.anthropicModel === 'string' && v.anthropicModel.length < 200 && v.anthropicModel.trim())
      out.anthropicModel = v.anthropicModel.trim();
    if (typeof v.providerModel === 'string' && v.providerModel.length < 200) out.providerModel = v.providerModel;
    // Settings from before models were switched on one by one: the one model each had in use is switched on.
    out.ollamaChosen = modelList(v.ollamaChosen) ?? (out.ollamaModel ? [out.ollamaModel] : []);
    out.anthropicChosen = modelList(v.anthropicChosen) ?? [out.anthropicModel];
    if (v.approvals === 'all' || v.approvals === 'risky') out.approvals = v.approvals;
    if (typeof v.editmameiAiLightTools === 'boolean') out.editmameiAiLightTools = v.editmameiAiLightTools;
    if (typeof v.exportDir === 'string' && isExportDir(v.exportDir)) out.exportDir = v.exportDir.trim();
    if (typeof v.workFolder === 'string' && isExportDir(v.workFolder)) out.workFolder = v.workFolder.trim();
    out.toolsModes = toolsModeMap(v.toolsModes);
  } catch {
    // keep the defaults
  }
  return out;
}

function load(): AiSettings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return defaults();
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

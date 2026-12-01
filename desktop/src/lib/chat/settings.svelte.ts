// AI model settings. Nothing secret lives here (the Anthropic key is in the OS keychain, behind Rust);
// these are preferences kept in the webview's local storage.
import { DEFAULT_ANTHROPIC_MODEL } from './anthropic';

export interface AiSettings {
  provider: 'ollama' | 'anthropic';
  ollamaUrl: string;
  ollamaModel: string;
  numCtx: number;
  /** Lets the Ollama address be a host other than this computer. */
  allowRemote: boolean;
  anthropicModel: string;
}

export const DEFAULT_SETTINGS: AiSettings = {
  provider: 'ollama',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: '',
  numCtx: 16384,
  allowRemote: false,
  anthropicModel: DEFAULT_ANTHROPIC_MODEL
};

const KEY = 'editmamei.ai.settings.v1';

/** Reads stored settings, keeping only values of the right type. */
export function parseSettings(raw: string | null): AiSettings {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (v.provider === 'ollama' || v.provider === 'anthropic') out.provider = v.provider;
    if (typeof v.ollamaUrl === 'string' && v.ollamaUrl.length < 300) out.ollamaUrl = v.ollamaUrl;
    if (typeof v.ollamaModel === 'string' && v.ollamaModel.length < 200) out.ollamaModel = v.ollamaModel;
    if (typeof v.numCtx === 'number' && v.numCtx >= 2048 && v.numCtx <= 262144) out.numCtx = Math.round(v.numCtx);
    if (typeof v.allowRemote === 'boolean') out.allowRemote = v.allowRemote;
    if (typeof v.anthropicModel === 'string' && v.anthropicModel.length < 200 && v.anthropicModel.trim())
      out.anthropicModel = v.anthropicModel.trim();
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

// The rules every "add or edit a provider" form follows, so Anthropic, Ollama and the OpenAI-compatible services
// behave the same: what Save needs, when the model list can be shown, and the line saying where the chat goes.
import { isLocalBase } from './openai';

export interface SaveCheck {
  /** The form has a name field (OpenAI-compatible providers). */
  name?: string;
  /** The form has an address field. */
  baseUrl?: string;
  /** The provider needs a key (every service but one on this computer). */
  keyRequired: boolean;
  keyTyped: boolean;
  keySaved: boolean;
  /** Models ticked. */
  models: number;
}

/** What is still missing before Save, as a sentence; '' when Save can be pressed. */
export function saveBlocker(s: SaveCheck): string {
  if (s.name !== undefined && !s.name.trim()) return 'Give it a name to save.';
  if (s.baseUrl !== undefined && !s.baseUrl.trim()) return 'Enter the address to save.';
  if (s.keyRequired && !s.keyTyped && !s.keySaved) return 'Paste your API key to save.';
  if (s.models < 1) return 'Tick at least one model to save.';
  return '';
}

/** Whether the provider's model list can be asked for: the same fields as Save, without the models. */
export const canListModels = (s: Omit<SaveCheck, 'models'>): boolean => saveBlocker({ ...s, models: 1 }) === '';

/** A key is needed unless the address is this computer. */
export const keyRequiredFor = (baseUrl: string): boolean => !isLocalBase(baseUrl);

/** Where the conversation goes, in one plain sentence beside Save. */
export function destinationNote(baseUrl: string, service?: string): string {
  if (isLocalBase(baseUrl)) return 'Runs on this computer: your conversation stays on it.';
  let host = '';
  try {
    host = new URL(baseUrl).host;
  } catch {
    host = '';
  }
  const where = host ? (service ? `${service} (${host})` : host) : 'the address you enter';
  return `Your conversation, and the images the tools return, go from this computer to ${where}.`;
}

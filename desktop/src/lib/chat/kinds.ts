// The providers offered under "Add an AI provider", and whether each one can be added right now.
import { isEditmameiAiBase } from './openai';

/** Editmamei AI is not offered to new users yet: it shows as Coming soon unless one is already saved. */
export const EDITMAMEI_AI_OPEN = false;

export const KINDS = [
  { id: 'editmamei-ai', label: 'Editmamei AI', hint: 'Hosted by Editmamei. Paste your key.' },
  { id: 'ollama', label: 'Ollama', hint: 'Runs on this computer' },
  { id: 'anthropic', label: 'Anthropic', hint: 'Your own API key' },
  { id: 'openai', label: 'OpenAI', hint: 'Your own API key' },
  { id: 'gemini', label: 'Google Gemini', hint: 'Your own API key' },
  { id: 'openrouter', label: 'OpenRouter', hint: 'Your own API key' },
  { id: 'other', label: 'Other', hint: 'Any service that speaks the OpenAI API' }
] as const;

export type KindId = (typeof KINDS)[number]['id'];
/** open: the form can be opened. added: one is saved already (edit it on its card). soon: not offered yet. */
export type KindState = 'open' | 'added' | 'soon';

export interface KindContext {
  ollamaAdded: boolean;
  anthropicKey: boolean;
  providers: readonly { base_url: string }[];
}

export function kindState(id: KindId, c: KindContext, editmameiAiOpen = EDITMAMEI_AI_OPEN): KindState {
  if (id === 'ollama') return c.ollamaAdded ? 'added' : 'open';
  if (id === 'anthropic') return c.anthropicKey ? 'added' : 'open';
  if (id === 'editmamei-ai') {
    if (c.providers.some((p) => isEditmameiAiBase(p.base_url))) return 'added';
    return editmameiAiOpen ? 'open' : 'soon';
  }
  return 'open';
}

export const kindHint = (k: (typeof KINDS)[number], s: KindState): string =>
  s === 'soon' ? 'Coming soon' : s === 'added' ? 'Already added' : k.hint;

/** The list as shown, in its usual order, with what is not offered yet moved to the end. */
export function kindsInOrder(c: KindContext, editmameiAiOpen = EDITMAMEI_AI_OPEN) {
  const rank: Record<KindState, number> = { open: 0, added: 0, soon: 1 };
  return KINDS.map((k) => ({ ...k, state: kindState(k.id, c, editmameiAiOpen) }))
    .map((k) => ({ ...k, hint: kindHint(k, k.state) }))
    .sort((a, b) => rank[a.state] - rank[b.state]);
}

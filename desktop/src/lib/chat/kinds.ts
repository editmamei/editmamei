// The providers offered under "Add an AI provider", and whether each one can be added right now.
export const KINDS = [
  { id: 'editmamei-ai', label: 'Editmamei AI', hint: 'Sign in with your Editmamei account. No key to paste.' },
  { id: 'ollama', label: 'Ollama', hint: 'Runs on this computer' },
  { id: 'anthropic', label: 'Anthropic', hint: 'Your own API key' },
  { id: 'openai', label: 'OpenAI', hint: 'Your own API key' },
  { id: 'gemini', label: 'Google Gemini', hint: 'Your own API key' },
  { id: 'openrouter', label: 'OpenRouter', hint: 'Your own API key' },
  { id: 'other', label: 'Other', hint: 'Any service that speaks the OpenAI API' }
] as const;

export type KindId = (typeof KINDS)[number]['id'];
/** open: it can be added. added: it is there already (its card is in the list). */
export type KindState = 'open' | 'added';

export interface KindContext {
  /** Signed in to the Editmamei account, which brings Editmamei AI. */
  signedIn: boolean;
  ollamaAdded: boolean;
  anthropicKey: boolean;
}

export function kindState(id: KindId, c: KindContext): KindState {
  if (id === 'ollama') return c.ollamaAdded ? 'added' : 'open';
  if (id === 'anthropic') return c.anthropicKey ? 'added' : 'open';
  if (id === 'editmamei-ai') return c.signedIn ? 'added' : 'open';
  return 'open';
}

export const kindHint = (k: (typeof KINDS)[number], s: KindState): string => (s === 'added' ? 'Already added' : k.hint);

/** The list as shown, in its order. */
export const kindsInOrder = (c: KindContext) =>
  KINDS.map((k) => ({ ...k, state: kindState(k.id, c) })).map((k) => ({ ...k, hint: kindHint(k, k.state) }));

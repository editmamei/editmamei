// The context meter under the chat box: how much of the model's context the conversation fills, from the token counts
// the provider reports. Pure, so it is unit tested; the chat store keeps the last count.
import type { ProviderKind } from './settings.svelte';
import type { Usage } from './types';

/** Anthropic's models take 200k tokens without the long-context option, which the app does not ask for. */
export const ANTHROPIC_CONTEXT = 200_000;

/**
 * The model's context size when the app knows it: Anthropic's standard window, the size the app sets for Ollama, and
 * for a saved provider the size its model list reported or the person set. Without one the meter shows only the count.
 */
export function contextWindow(provider: ProviderKind, numCtx: number, known?: number): number | null {
  if (provider === 'anthropic') return ANTHROPIC_CONTEXT;
  if (provider === 'ollama') return numCtx;
  return known && known > 0 ? known : null;
}

/** What the conversation fills after a request: the prompt the model read plus the reply it wrote. */
export const contextUsed = (u: Usage): number => u.input + u.output;

/** 950, 12.3k, 200k, 1.2M. */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k < 10 ? k.toFixed(1).replace(/\.0$/, '') : Math.round(k)}k`;
  }
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

/** "Conversation memory: 6% used", or the size alone when the model's limit is not known. */
export function meterText(used: number, window: number | null): string {
  if (!window) return `Conversation size: ${formatTokens(used)} tokens`;
  const pct = Math.min(100, Math.round((used / window) * 100));
  return `Conversation memory: ${pct}% used`;
}

/** The exact figures behind the meter, for its tooltip. */
export function meterDetail(used: number, window: number | null): string {
  if (!window) return `${formatTokens(used)} tokens so far. This model does not say how much it can keep in mind.`;
  return `${formatTokens(used)} of the ${formatTokens(window)} tokens this model can keep in mind. Start a new chat when it fills up.`;
}

/**
 * " 92% of the last request came from the provider's cache.", or '' when the provider reported no cache
 * figure. Shown after the meter's detail, so a person can see caching at work.
 */
export function cacheNote(u: Pick<Usage, 'input' | 'cached'>): string {
  if (u.cached === undefined || u.input <= 0) return '';
  if (u.cached <= 0) return " None of the last request came from the provider's cache.";
  const pct = Math.min(100, Math.max(1, Math.round((u.cached / u.input) * 100)));
  return ` ${pct}% of the last request came from the provider's cache.`;
}

/** The share of the window used, 0 to 1, or null when the size is not known. */
export function meterShare(used: number, window: number | null): number | null {
  return window ? Math.min(1, used / window) : null;
}

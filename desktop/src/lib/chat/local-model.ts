// Words about models that run on this computer, which the tool loop needs too.

/** The model Ollama is suggested to pull: vision and tools, no thinking. */
export const RECOMMENDED_MODEL = 'qwen3-vl:4b-instruct';

/** The error for a reply that stopped at the model's limit. A thinking model also gets the alternative named. */
export function lengthStopSentence(thinkingModel: boolean): string {
  const base =
    'The model ran out of room before it answered (its hidden thinking can use a lot of it). Start a new chat, or raise the context size in Settings → AI providers (Ollama).';
  return thinkingModel ? `${base} A model without thinking, such as ${RECOMMENDED_MODEL}, answers faster.` : base;
}

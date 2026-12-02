// The AI models a person has set up: the cards in Settings > AI models and the choices in the chat's pickers.
import { isLocalBase, type SavedProvider } from './openai';

export interface ModelEntry {
  /** What a picker holds: `ollama`, `anthropic` or `saved:<id>`. */
  value: string;
  kind: 'ollama' | 'anthropic' | 'saved';
  /** The saved provider's id, for `saved` entries. */
  id?: string;
  name: string;
  model: string;
  /** The name and model, for the "Chat uses" picker. */
  label: string;
  /** One plain line about whether it can be used now. */
  status: string;
  /** The status is a good one (shown in the stronger colour). */
  ok: boolean;
}

export interface ModelsInput {
  ollamaAdded: boolean;
  ollamaModel: string;
  ollamaLoaded: boolean;
  ollamaError: string;
  ollamaModelCount: number;
  keySet: boolean;
  anthropicModel: string;
  providers: SavedProvider[];
  providerKeys: Record<string, boolean>;
}

const entry = (e: Omit<ModelEntry, 'label'>): ModelEntry => ({ ...e, label: `${e.name} · ${e.model || 'no model chosen'}` });

/** The configured models: Ollama once added, Anthropic once its key is saved, and every saved provider. */
export function configuredModels(i: ModelsInput): ModelEntry[] {
  const out: ModelEntry[] = [];
  if (i.ollamaAdded) {
    let status = 'Ollama is running';
    if (!i.ollamaLoaded) status = 'Checking Ollama...';
    else if (i.ollamaError) status = i.ollamaError;
    else if (!i.ollamaModelCount) status = 'Ollama is running, but has no models yet';
    out.push(
      entry({
        value: 'ollama',
        kind: 'ollama',
        name: 'Ollama',
        model: i.ollamaModel,
        status,
        ok: i.ollamaLoaded && !i.ollamaError && i.ollamaModelCount > 0
      })
    );
  }
  if (i.keySet) {
    out.push(entry({ value: 'anthropic', kind: 'anthropic', name: 'Anthropic', model: i.anthropicModel, status: 'Key saved', ok: true }));
  }
  for (const p of i.providers) {
    const key = !!i.providerKeys[p.id];
    const needsKey = !key && !isLocalBase(p.base_url);
    out.push(
      entry({
        value: `saved:${p.id}`,
        kind: 'saved',
        id: p.id,
        name: p.name,
        model: p.model,
        status: needsKey ? 'Add a key' : key ? 'Key saved' : 'No key needed',
        ok: !needsKey
      })
    );
  }
  return out;
}

/** The value the chat's pickers hold for the current setting. */
export function choiceValue(provider: 'ollama' | 'anthropic' | 'openai-compatible', providerId: string): string {
  return provider === 'openai-compatible' ? `saved:${providerId}` : provider;
}

/** Whether the chosen provider is one of the configured models. A choice that is not is left un-chosen, never swapped. */
export function isConfigured(entries: ModelEntry[], value: string): boolean {
  return entries.some((e) => e.value === value);
}

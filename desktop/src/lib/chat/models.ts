// The AI providers a person has set up (the cards in Settings > AI providers) and the models switched on for each
// (the choices in the chat's model picker).
import { isAccountModelId, type AccountModel } from './account-models';
import { formatTokens } from './context';
import type { ProviderKind } from './settings.svelte';
import { isLocalBase, type ModelInfo, type ProviderModel, type SavedProvider } from './openai';

export type ProviderCardKind = 'editmamei' | 'ollama' | 'anthropic' | 'saved';

/** One provider card in Settings. */
export interface ModelEntry {
  /** The provider: `editmamei`, `ollama`, `anthropic` or `saved:<id>`. */
  value: string;
  kind: ProviderCardKind;
  /** The saved provider's id, for `saved` entries. */
  id?: string;
  name: string;
  /** The models switched on for the chat. */
  models: string[];
  /** Their names, where the provider's own list gives them. */
  labels?: Record<string, string>;
  /** One plain line about whether it can be used now. */
  status: string;
  /** The status is a good one (shown in the stronger colour). */
  ok: boolean;
}

/** One model the chat can use. */
export interface ModelChoice {
  /** What the chat's picker holds: `editmamei:<model>`, `ollama:<model>`, `anthropic:<model>` or `saved:<id>:<model>`. */
  value: string;
  /** The provider card it belongs to (`editmamei`, `ollama`, `anthropic`, `saved:<id>`). */
  provider: string;
  /** The provider's name, the picker's group heading. */
  group: string;
  model: string;
  /** The model's name for people. */
  label: string;
  /** The provider's card says it can be used now. */
  ok: boolean;
}

export interface ModelsInput {
  /** The person is signed in to their Editmamei account. */
  signedIn: boolean;
  /** The models of Editmamei AI, as the service listed them last; null when the app never had the list. */
  accountModels: readonly AccountModel[] | null;
  ollamaAdded: boolean;
  ollamaChosen: string[];
  ollamaLoaded: boolean;
  ollamaError: string;
  ollamaModelCount: number;
  keySet: boolean;
  anthropicChosen: string[];
  providers: SavedProvider[];
  providerKeys: Record<string, boolean>;
}

/** The provider cards: Editmamei AI once signed in, Ollama once added, Anthropic once its key is saved, and every saved provider. */
export function configuredModels(i: ModelsInput): ModelEntry[] {
  const out: ModelEntry[] = [];
  if (i.signedIn) {
    out.push({
      value: 'editmamei',
      kind: 'editmamei',
      name: 'Editmamei AI',
      models: (i.accountModels ?? []).map((m) => m.id),
      labels: Object.fromEntries((i.accountModels ?? []).map((m) => [m.id, m.label])),
      status: i.accountModels ? 'Uses your Editmamei credits' : 'Its models could not be loaded yet',
      ok: !!i.accountModels?.length,
    });
  }
  if (i.ollamaAdded) {
    let status = 'Ollama is running';
    if (!i.ollamaLoaded) status = 'Checking Ollama...';
    else if (i.ollamaError) status = i.ollamaError;
    else if (!i.ollamaModelCount) status = 'Ollama is running, but has no models yet';
    out.push({
      value: 'ollama',
      kind: 'ollama',
      name: 'Ollama',
      models: i.ollamaChosen,
      status,
      ok: i.ollamaLoaded && !i.ollamaError && i.ollamaModelCount > 0,
    });
  }
  if (i.keySet) {
    out.push({
      value: 'anthropic',
      kind: 'anthropic',
      name: 'Anthropic',
      models: i.anthropicChosen,
      status: 'Key saved',
      ok: true,
    });
  }
  for (const p of i.providers) {
    const key = !!i.providerKeys[p.id];
    const needsKey = !key && !isLocalBase(p.base_url);
    out.push({
      value: `saved:${p.id}`,
      kind: 'saved',
      id: p.id,
      name: p.name,
      models: (p.models ?? []).map((m) => m.id),
      status: needsKey ? 'Add a key' : key ? 'Key saved' : 'No key needed',
      ok: !needsKey,
    });
  }
  return out;
}

/** Every model switched on, provider by provider, in the order of the cards. */
export function modelChoices(entries: ModelEntry[]): ModelChoice[] {
  return entries.flatMap((e) =>
    e.models.map((model) => ({
      value: e.kind === 'saved' ? `saved:${e.id}:${model}` : `${e.kind}:${model}`,
      provider: e.value,
      group: e.name,
      model,
      label: modelLabel(model, e.labels?.[model]),
      ok: e.ok,
    }))
  );
}

/** The picker value for the chat's current setting. */
export function choiceValue(
  provider: ProviderKind,
  providerId: string,
  model: string
): string {
  return provider === 'openai-compatible' ? `saved:${providerId}:${model}` : `${provider}:${model}`;
}

/**
 * What a picker value names. Editmamei AI always comes with one of its models. A provider without a model (`ollama`, `saved:<id>`) is accepted too: the chat then
 * takes that provider's first switched-on model. Saved ids are 16 hex characters, so the model is everything after
 * the second colon, colons and all.
 */
export function parseChoice(
  value: string
):
  | { kind: 'editmamei'; model: string }
  | { kind: Exclude<ProviderCardKind, 'editmamei'>; id?: string; model?: string }
  | null {
  const own = /^editmamei:(.+)$/.exec(value)?.[1];
  if (isAccountModelId(own)) return { kind: 'editmamei', model: own };
  const saved = /^saved:([0-9a-fA-F]{16})(?::([\s\S]+))?$/.exec(value);
  if (saved) return { kind: 'saved', id: saved[1], ...(saved[2] ? { model: saved[2] } : {}) };
  const m = /^(ollama|anthropic)(?::([\s\S]+))?$/.exec(value);
  if (m) return { kind: m[1] as 'ollama' | 'anthropic', ...(m[2] ? { model: m[2] } : {}) };
  return null;
}

/** The model to use: the one named, else the current one when it is still switched on, else the first switched on. */
export function pickModel(named: string | undefined, current: string, chosen: string[]): string {
  if (named) return named;
  return chosen.includes(current) ? current : (chosen[0] ?? current);
}

/**
 * The saved provider's model the chat uses: the chosen one, else the provider's first (a model switched off since
 * falls back to another of the same provider, never to another provider).
 */
export function resolveSavedModel(
  models: ProviderModel[] | undefined,
  chosen: string
): ProviderModel | undefined {
  const list = models ?? [];
  return list.find((m) => m.id === chosen) ?? list[0];
}

/** Whether the value is one of the models switched on. A choice that is not is left un-chosen, never swapped. */
export function isConfigured(choices: ModelChoice[], value: string): boolean {
  return choices.some((c) => c.value === value);
}

/** What is known about a model: the person's own settings where they made one, otherwise what the provider reported. */
export function effectiveInfo(m: Pick<ProviderModel, 'reported' | 'own'> | undefined): ModelInfo {
  if (!m) return {};
  const out: ModelInfo = { ...(m.reported ?? {}) };
  for (const [k, v] of Object.entries(m.own ?? {})) {
    if (v !== undefined && v !== null) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** A switched-on model with nothing reported or set yet. */
export function newProviderModel(id: string, reported: ModelInfo = {}): ProviderModel {
  return { id, reported, own: {}, api: 'auto', effort: 'default' };
}

/** Short labels for what is known about a model, for the model lists: "200k context", "tools", "no images". */
export function infoChips(info: ModelInfo): string[] {
  const out: string[] = [];
  if (info.context_window) out.push(`${formatTokens(info.context_window)} context`);
  if (info.max_output) out.push(`${formatTokens(info.max_output)} output`);
  if (info.tools !== undefined) out.push(info.tools ? 'tools' : 'no tools');
  if (info.images !== undefined) out.push(info.images ? 'images' : 'no images');
  if (info.reasoning) out.push('reasoning');
  return out;
}

/** Names a model id can't spell out on its own. */
const KNOWN_LABELS: Record<string, string> = {
  'editmamei-ai': 'Editmamei AI',
};
/** Words written in capitals in a model's name. */
const CAPITALS = new Set(['ai', 'gpt', 'vl', 'oss', 'llm', 'moe', 'hd', 'xl']);

/**
 * A model's name for people: the name the provider's list gave, else one read from the id ("qwen3-vl:4b-instruct" is
 * "Qwen3 VL 4B Instruct", "claude-sonnet-5-5" is "Claude Sonnet 5.5"). The id itself stays the secondary text.
 */
export function modelLabel(id: string, listed?: string): string {
  const name = listed?.trim();
  if (name && name !== id) return name;
  const known = KNOWN_LABELS[id.trim().toLowerCase()];
  if (known) return known;
  let base = id.trim();
  base = base.slice(base.lastIndexOf('/') + 1);
  const colon = base.indexOf(':');
  const tag = colon >= 0 ? base.slice(colon + 1) : '';
  if (colon >= 0) base = base.slice(0, colon);
  const split = (s: string) => s.split(/[-_\s]+/).filter(Boolean);
  const raw = [...split(base), ...(tag === 'latest' ? [] : split(tag))];
  const words: string[] = [];
  for (const w of raw) {
    const prev = words[words.length - 1];
    // "5-5" in "claude-sonnet-5-5" is version 5.5.
    if (/^\d$/.test(w) && prev && /^\d$/.test(prev)) words[words.length - 1] = `${prev}.${w}`;
    else words.push(w);
  }
  const out = words.map((w) => {
    const lower = w.toLowerCase();
    if (CAPITALS.has(lower)) return lower.toUpperCase();
    if (/^[a-z]?\d+(\.\d+)?[bkm]$/i.test(w)) return w.toUpperCase(); // sizes: 4b, e4b, 70b
    if (/^o\d/.test(w)) return w; // OpenAI writes o3, o4-mini in lower case
    return w.charAt(0).toUpperCase() + w.slice(1);
  });
  // GPT is written joined to what follows: GPT-5.2, GPT-OSS.
  if (out[0] === 'GPT' && out.length > 1) out.splice(0, 2, `GPT-${out[1]}`);
  return out.join(' ') || id;
}

/** Switched-on models with what a fresh model list reported; the person's own settings stay. */
export function withReported(
  chosen: ProviderModel[],
  listings: { id: string; info: ModelInfo }[]
): ProviderModel[] {
  return chosen.map((m) => {
    const l = listings.find((x) => x.id === m.id);
    return l ? { ...m, reported: l.info } : m;
  });
}

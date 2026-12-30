// The models of Editmamei AI for a signed-in person, as the service lists them (GET /v1/models). The app names none itself: one that
// is added, renamed or taken away there is so here at the next look, without an update of the app.

/** The kinds of request this app can make. A model that takes another kind is left out of the picker. */
const APIS = ['chat', 'messages', 'responses'] as const;
export type AccountApi = (typeof APIS)[number];

export interface AccountModel {
  /** What the picker and the settings keep, and what a request names the model by. */
  id: string;
  label: string;
  api: AccountApi;
  /** Its name in a request. */
  model: string;
  /** Every tool, or the short list of small ones for a model that fills in only what a tool requires. */
  tools: 'sorted' | 'small';
  /** How many pictures stay in a request. */
  maxImages: number;
  /** How hard it is asked to think; without one, it is left to the shared code or the model's maker. */
  effort?: string;
  /** What it can take in all, in tokens, when that is known. */
  context?: number;
}

export interface AccountMenu {
  /** What someone without a model starts on. */
  start: string | null;
  models: AccountModel[];
}

/** The form of a model's id. Rust checks it as well before it goes into a request (account_ai.rs). */
const ID = /^[a-z][a-z0-9_]{0,27}$/;
export const isAccountModelId = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null;
/** One line of text for a menu. */
const isName = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 80 && !/\p{Cc}/u.test(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function readModel(raw: unknown): AccountModel | null {
  if (!isObj(raw)) return null;
  const { id, label, model, effort, context, max_images: maxImages } = raw;
  const api = APIS.find((a) => a === raw.api);
  if (!api || !isAccountModelId(id) || !isName(label) || !isName(model) || !isCount(maxImages)) return null;
  return {
    id,
    label,
    api,
    model,
    tools: raw.tools === 'small' ? 'small' : 'sorted',
    maxImages,
    ...(isName(effort) ? { effort } : {}),
    ...(isCount(context) && context > 0 ? { context } : {})
  };
}

/** What the service answered, or null when it is not a list, or one this app can read nothing of. */
export function readMenu(raw: unknown): AccountMenu | null {
  if (!isObj(raw) || !Array.isArray(raw.data)) return null;
  const models: AccountModel[] = [];
  for (const entry of raw.data) {
    const m = readModel(entry);
    if (m && !models.some((x) => x.id === m.id)) models.push(m);
  }
  if (raw.data.length && !models.length) return null;
  return { start: (models.find((m) => m.id === raw.start) ?? models[0])?.id ?? null, models };
}

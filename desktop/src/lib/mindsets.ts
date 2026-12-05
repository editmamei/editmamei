// The mindset builder's form logic: pure, so it is unit tested. The questions come from the engine
// (`ps_my_mindset op=questions`); nothing about the options is hard-coded here.

export interface BuilderOption {
  value: string;
  label: string;
}
export interface BuilderQuestion {
  key: string;
  ask: string;
  kind: 'one' | 'many' | 'words';
  max?: number;
  options?: BuilderOption[];
  optional: boolean;
}

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The file name a mindset is saved under, from the name the person typed: "Golden hour streets" is golden-hour-streets. */
export function mindsetSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // accents, once split from their letters
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

export interface Form {
  name: string;
  /** The built-in being tuned, or null for a mindset from scratch. */
  from: string | null;
  /** One answer per question key: a string, a list (kind many) or '' for "not answered". */
  answers: Record<string, string | string[]>;
  isDefault: boolean;
}

/** The built-in mindsets, from the `eye` question's options ("The Name: what it looks at first"). */
export function castFrom(questions: BuilderQuestion[]): { id: string; name: string; line: string }[] {
  const eye = questions.find((q) => q.key === 'eye');
  return (eye?.options ?? []).map((o) => {
    const at = o.label.indexOf(':');
    return {
      id: o.value,
      name: at > 0 ? o.label.slice(0, at) : o.value,
      line: at > 0 ? o.label.slice(at + 1).trim() : ''
    };
  });
}

const optionValues = (q: BuilderQuestion): string[] => (q.options ?? []).map((o) => o.value);

/** A new form. With `base` (the answers a built-in has) each answer that is a real option is pre-filled. */
export function newForm(questions: BuilderQuestion[], from: string | null, base?: Record<string, unknown>): Form {
  const answers: Record<string, string | string[]> = {};
  for (const q of questions) {
    const raw = base?.[q.key];
    if (q.kind === 'many') {
      const valid = Array.isArray(raw) ? raw.filter((v): v is string => optionValues(q).includes(String(v))) : [];
      // A base with more styles than the question takes is kept by leaving the answer blank.
      answers[q.key] = Array.isArray(raw) && q.max !== undefined && raw.length > q.max ? [] : valid;
    } else if (q.kind === 'one') {
      answers[q.key] = typeof raw === 'string' && optionValues(q).includes(raw) ? raw : '';
    } else {
      answers[q.key] = '';
    }
  }
  return { name: '', from, answers, isDefault: false };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The `ps_my_mindset op=save` arguments. When tuning, only the answers that differ from the built-in's are sent. */
export function saveArgs(
  form: Form,
  questions: BuilderQuestion[],
  base?: Record<string, unknown>
): Record<string, unknown> {
  const args: Record<string, unknown> = { op: 'save', name: mindsetSlug(form.name) };
  if (form.from) args.from = form.from;
  for (const q of questions) {
    const v = form.answers[q.key];
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (form.from && q.kind !== 'words' && same(v, base?.[q.key])) continue;
    args[q.key] = q.kind === 'words' ? String(v).trim() : v;
  }
  if (form.isDefault) args.default = true;
  return args;
}

/** What is wrong with the form, as sentences; empty when it can be saved. */
export function formProblems(form: Form, questions: BuilderQuestion[]): string[] {
  const out: string[] = [];
  if (!SLUG_RE.test(mindsetSlug(form.name))) out.push('Give it a name, with at least one letter or digit.');
  for (const q of questions) {
    const v = form.answers[q.key];
    if (q.kind === 'words') {
      if (typeof v === 'string' && q.max !== undefined && v.length > q.max)
        out.push(`"${q.ask}" is longer than ${q.max} characters.`);
    } else if (!form.from && !q.optional) {
      if (v === '' || (Array.isArray(v) && v.length === 0)) out.push(`Answer: ${q.ask}`);
    }
    if (q.kind === 'many' && Array.isArray(v) && q.max !== undefined && v.length > q.max)
      out.push(`Pick at most ${q.max} for: ${q.ask}`);
  }
  return out;
}

/** Toggles a value in a many-choice answer, keeping the order picked and the limit. */
export function toggleMany(current: string[], value: string, max: number | undefined): string[] {
  if (current.includes(value)) return current.filter((v) => v !== value);
  if (max !== undefined && current.length >= max) return current;
  return [...current, value];
}

/**
 * A short chip label for a single-choice option. A long sentence label (the intensity choices) shows its
 * value as a word ("Light"); the sentence stays available as the hint. Short labels are used as they are.
 */
export function chipLabel(o: BuilderOption): string {
  if (o.label.length <= 24) return o.label;
  if (/^[a-z][a-z_]*$/.test(o.value)) {
    const word = o.value.replace(/_/g, ' ');
    return word.charAt(0).toUpperCase() + word.slice(1);
  }
  return optionName(o);
}

/** The option's short name: the part of its label before the colon. */
export function optionName(o: BuilderOption): string {
  const at = o.label.indexOf(':');
  return at > 0 ? o.label.slice(0, at) : o.label;
}

/** The answers of a mindset card, in the order they are shown, with the heading each one gets. */
export const FACET_TITLES: readonly [string, string][] = [
  ['eye', 'Eye'],
  ['frame', 'Frame'],
  ['light', 'Light'],
  ['styles', 'Looks'],
  ['removal', 'Removal'],
  ['skin', 'Skin'],
  ['finish', 'Finish'],
  ['intensity', 'Hand']
];

/** The own-words answers, in the order they are shown. */
export const WORD_TITLES: readonly [string, string][] = [
  ['creed', 'Belief'],
  ['looks_for', 'Looks for'],
  ['never', 'Never'],
  ['finished_when', 'Done when'],
  ['voice', 'Voice']
];

export interface CardRow {
  key: string;
  title: string;
  value: string;
  note: string;
  /** A many-choice answer, one entry per choice (value is the same list joined). */
  items?: string[];
}

const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** One labeled row per answered facet: the option's short name and, under it, what the option means. */
export function facetRows(questions: BuilderQuestion[], answers: Record<string, unknown>): CardRow[] {
  const rows: CardRow[] = [];
  for (const [key, title] of FACET_TITLES) {
    const raw = answers[key];
    if (raw === undefined || raw === null || raw === '' || (Array.isArray(raw) && raw.length === 0)) continue;
    const q = questions.find((x) => x.key === key);
    const option = (v: string) => q?.options?.find((o) => o.value === v);
    if (Array.isArray(raw)) {
      const items = raw.map((v) => (option(String(v)) ? optionName(option(String(v))!) : String(v)));
      rows.push({ key, title, value: items.join(', '), note: '', items });
      continue;
    }
    const o = option(String(raw));
    if (!o) {
      rows.push({ key, title, value: String(raw), note: '' });
      continue;
    }
    const name = o.label.indexOf(':') > 0 ? optionName(o) : chipLabel(o);
    const at = o.label.indexOf(':');
    const note = at > 0 ? o.label.slice(at + 1).trim() : o.label !== name ? o.label : '';
    rows.push({ key, title, value: name, note: sentence(note) });
  }
  return rows;
}

/** The answers a person wrote in their own words. */
export function wordRows(spec: Record<string, unknown>): { key: string; title: string; text: string }[] {
  return WORD_TITLES.filter(([k]) => typeof spec[k] === 'string' && (spec[k] as string).trim()).map(([k, title]) => ({
    key: k,
    title,
    text: String(spec[k]).trim()
  }));
}

/** A tuned mindset keeps only what it changed; the rest is the built-in's. This fills the gaps from the built-in's answers. */
export function withBaseAnswers(spec: Record<string, unknown>, base: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(base ?? {}) };
  for (const [k, v] of Object.entries(spec)) if (v !== undefined && v !== null) out[k] = v;
  return out;
}

/** The answers a mindset can carry: the parameters of `ps_my_mindset op=save` besides the name, `from` and `default`. A test checks the list against the engine. */
export const SAVE_KEYS = [
  'eye',
  'frame',
  'light',
  'styles',
  'removal',
  'skin',
  'finish',
  'intensity',
  'creed',
  'looks_for',
  'never',
  'finished_when',
  'voice'
] as const;

/** The mindsets folder: where the engine keeps `.mindset` files, and what the window shows when it has no path from the app. */
export const MINDSETS_FOLDER = '~/.editmamei/mindsets';

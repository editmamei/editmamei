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
  const args: Record<string, unknown> = { op: 'save', name: form.name.trim().toLowerCase() };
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
  const name = form.name.trim().toLowerCase();
  if (!SLUG_RE.test(name))
    out.push('Name it with lowercase letters, digits and hyphens (1 to 40 characters), for example street-light.');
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

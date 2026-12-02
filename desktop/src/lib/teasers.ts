// The Free user's Mindsets preview. The catalog is made at build time from a Pro engine and bundled with the app;
// it is not in the source tree (scripts/mindset-teasers.mjs). A build without it shows an empty preview.
import { invoke } from '@tauri-apps/api/core';

export interface TeaserAnswer {
  name: string;
  note: string;
}
export interface Teaser {
  id: string;
  name: string;
  /** What it looks for, in one line. */
  line: string;
  eye: TeaserAnswer;
  light: TeaserAnswer;
  /** File names of the before and after pictures; both or neither. */
  before?: string;
  after?: string;
}
export interface TeaserCatalog {
  eyeQuestion: { ask: string; options: { value: string; name: string; note: string }[] };
  mindsets: Teaser[];
}

export const EMPTY_CATALOG: TeaserCatalog = { eyeQuestion: { ask: '', options: [] }, mindsets: [] };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const answer = (v: unknown): TeaserAnswer => {
  const o = (v ?? {}) as Record<string, unknown>;
  return { name: str(o.name), note: str(o.note) };
};
const PICTURE_RE = /^[A-Za-z0-9_-]+\.(png|jpe?g|webp)$/i;

/** The catalog from its JSON text. Anything missing or malformed gives the empty catalog, or skips the one bad entry. */
export function parseCatalog(text: string | null | undefined): TeaserCatalog {
  if (!text) return EMPTY_CATALOG;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return EMPTY_CATALOG;
  }
  const o = (raw ?? {}) as Record<string, unknown>;
  const list = Array.isArray(o.mindsets) ? o.mindsets : [];
  const mindsets: Teaser[] = [];
  for (const item of list) {
    const m = (item ?? {}) as Record<string, unknown>;
    const id = str(m.id);
    const name = str(m.name);
    if (!id || !name) continue;
    const t: Teaser = { id, name, line: str(m.line), eye: answer(m.eye), light: answer(m.light) };
    if (PICTURE_RE.test(str(m.before)) && PICTURE_RE.test(str(m.after))) {
      t.before = str(m.before);
      t.after = str(m.after);
    }
    mindsets.push(t);
  }
  const q = (o.eyeQuestion ?? {}) as Record<string, unknown>;
  const options = (Array.isArray(q.options) ? q.options : [])
    .map((x) => {
      const p = (x ?? {}) as Record<string, unknown>;
      return { value: str(p.value), name: str(p.name), note: str(p.note) };
    })
    .filter((p) => p.value && p.name);
  return { eyeQuestion: { ask: str(q.ask), options }, mindsets };
}

/** Reads the bundled catalog; any failure is the empty catalog, so the screen shows its empty state. */
export async function loadTeasers(): Promise<TeaserCatalog> {
  try {
    return parseCatalog(await invoke<string | null>('mindset_teasers'));
  } catch {
    return EMPTY_CATALOG;
  }
}

/** The first clause of a sentence, for a card's one-line summary: up to the first ';', ':' or ' (' , and at most 70 characters at a word break. */
export function shortLine(text: string): string {
  const first = text.split(/;|:| \(/)[0].trim().replace(/[,.\s]+$/, '');
  if (first.length <= 70) return first;
  const cut = first.slice(0, 70);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 20)).replace(/[,.\s]+$/, '') + '...';
}

const cache = new Map<string, Promise<string | null>>();

/** A bundled before or after picture as a data URL, or null when it is not there. */
export function teaserImage(file: string): Promise<string | null> {
  let p = cache.get(file);
  if (!p) {
    p = invoke<string | null>('mindset_teaser_image', { file }).catch(() => null);
    cache.set(file, p);
  }
  return p;
}

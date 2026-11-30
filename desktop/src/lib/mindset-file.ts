// Mindsets by file: `<slug>.editmamei-mindset.json` = { "editmamei_mindset": 1, "spec": <the spec as `show` returns it> }.
// Rust opens the Save and Open dialogs and reads and writes the file (and checks the wrapper); the window
// only moves the spec between the engine and those two commands.
import { invoke } from '@tauri-apps/api/core';
import { SLUG_RE } from './mindsets';

/** Saves a spec the engine's `show` returned: Rust asks where, writes the file, and returns its path (null: cancelled). */
export async function exportMindsetFile(slug: string, spec: unknown): Promise<string | null> {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('The engine did not return that mindset, so there is nothing to export.');
  }
  return invoke<string | null>('mindset_export_file', { suggestedName: slug, json: JSON.stringify(spec) });
}

/** Asks for a file; returns the spec in it as JSON text (null: cancelled). Throws a sentence when the file is not a mindset. */
export const importMindsetFile = () => invoke<string | null>('mindset_import_file');

/** What importing a mindset does next: save it, ask first (the name is taken), or refuse (the limit is reached). */
export function importDecision(slug: string, mine: { slug: string }[], max: number): 'save' | 'ask' | 'full' {
  if (mine.some((m) => m.slug === slug)) return 'ask';
  return mine.length >= max ? 'full' : 'save';
}

/** The answers a spec can carry; `ps_my_mindset op=save` takes each of them as a parameter of the same name. */
const SAVE_KEYS = [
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

export type ImportPlan = { slug: string; args: Record<string, unknown> } | { problem: string };

/**
 * The `op=save` arguments for an imported spec. Only the answers the builder knows are passed on, so the
 * engine's own check decides whether they are valid. The file's "default" mark is not carried over: an
 * import never changes which mindset is the person's default.
 */
export function importPlan(specJson: string): ImportPlan {
  let spec: unknown;
  try {
    spec = JSON.parse(specJson);
  } catch {
    return { problem: 'That file is not a mindset file.' };
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return { problem: 'That file has no mindset in it.' };
  const s = spec as Record<string, unknown>;
  if (typeof s.slug !== 'string' || !SLUG_RE.test(s.slug)) {
    return { problem: 'That mindset has no usable name (lowercase letters, digits and hyphens, 1 to 40 characters).' };
  }
  const args: Record<string, unknown> = { op: 'save', name: s.slug };
  if (typeof s.from === 'string') args.from = s.from;
  for (const k of SAVE_KEYS) if (s[k] !== undefined && s[k] !== null) args[k] = s[k];
  return { slug: s.slug, args };
}

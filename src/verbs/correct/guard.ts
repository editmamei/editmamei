/**
 * What a correction may not decide. Apps ask the person about a call, and hold it to their rules,
 * before the engine sees it: they read which file it names, whether it overwrites, spends credits
 * or deletes. So the engine never changes those itself. When a correction would, the call is
 * refused with the corrected one to send, and that one passes every check as any call does.
 */
import type { Schema } from '../schema-check.js';
import type { VerbSpec } from '../types.js';
import type { Args } from './work.js';

/** Fields that name a file, a document or an editor, or that allow something. */
export const GUARDED_FIELDS: ReadonlySet<string> = new Set([
  'action_name',
  'action_set_name',
  'audio',
  'atn_path',
  'cl_lut_name',
  'confirm_adobe_credits',
  'destination_folder',
  'discard_hidden',
  'document',
  'documents',
  'editor',
  'editor_options',
  'file',
  'file_path',
  'files',
  'from_document',
  'input_files',
  'lut',
  'map_path',
  'open_after',
  'out',
  'output_folder',
  'output_path',
  'overwrite',
  'photos',
  'preset',
  'raw',
  'raw_setup',
  'recipe',
  'reopen',
  'save',
  'save_as',
  'selected_only',
  'sky_file',
  'slots',
  'source_folder',
  'sources',
  'suppress_dialogs',
  'use_sidecar',
]);

/** Fields an app holds to a rule of its own in one verb only. */
export const GUARDED_IN: Readonly<Record<string, readonly string[]>> = {
  // Looking at a saved selection loads it, which Remote control allows only on its own photos.
  selection_preview: ['name'],
};

/** Ops on a file on the disk rather than on the open photo. */
const FILE_OPS: ReadonlySet<string> = new Set([
  'read_file',
  'adjust_file',
  'open_raw',
  'list_presets',
]);

/** Ops that delete, replace or merge work, or spend something. */
const GUARDED_OP =
  /^(remove|delete|clear|flatten|merge|apply|rasterize|bake|discard|replace|reset|restore|import|play|run|generative|render|in_place|to_selection|ungroup|undo|redo)(_|$)/;

/** Ops an app holds to a rule of its own in one verb only: Remote control reads the person's mindsets and makes none. */
const GUARDED_OPS_IN: Readonly<Record<string, readonly string[]>> = {
  my_mindset: ['questions', 'build', 'save', 'delete'],
  batch: ['export_action'],
};

/** Verbs whose op of such a name only adds: "render" is an effect, "apply" a blend. */
const ADDS: ReadonlySet<string> = new Set(['add_effect', 'apply_image']);

/** Verbs that throw work away unless a field says otherwise. */
const GUARDED_VERBS: ReadonlySet<string> = new Set(['close_photo']);

/** An op that deletes, replaces, spends or reaches a file: the engine leaves nothing out of a call to one. */
export function opIsGuarded(verb: VerbSpec, op: string): boolean {
  return (
    GUARDED_VERBS.has(verb.name) ||
    FILE_OPS.has(op) ||
    GUARDED_OPS_IN[verb.name]?.includes(op) === true ||
    (GUARDED_OP.test(op) && !ADDS.has(verb.name))
  );
}

/**
 * The guarded parts a correction changed: a guarded field added or given another value, or an op
 * that became a guarded one. Leaving a guarded field out gives up a permission, so it may.
 */
export function guardedChanges(
  verb: VerbSpec,
  before: { op: unknown; args: Args },
  after: { op: string; args: Args }
): string[] {
  const props = (verb.input.properties ?? {}) as Record<string, Schema>;
  const own = GUARDED_IN[verb.name] ?? [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(after.args)) {
    if (!(GUARDED_FIELDS.has(k) || own.includes(k)) || v === undefined || props[k]?.enum) continue;
    if (JSON.stringify(v) !== JSON.stringify(before.args[k])) out.push(k);
  }
  for (const k of ['document', 'editor']) {
    if (before.args[k] !== undefined && after.args[k] === undefined) out.push(k);
  }
  if (verb.opField && before.op !== after.op && opIsGuarded(verb, after.op)) out.push(verb.opField);
  return out;
}

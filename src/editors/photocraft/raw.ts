/**
 * PhotoCraft's raw engine commands: run them by id on a document as one unit, and look them up.
 * The verbs never come through here; they run PhotoCraft directly. Commands that touch files,
 * preferences, plug-ins or the app (DENIED_RAW) are refused before anything runs, and hidden from
 * the lookup. Whether raw commands are allowed at all is the caller's check: this library runs
 * whatever passes the denylist.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { DENIED_RAW, step, type Step } from './steps.js';

/** Most commands one call may run. */
export const MAX_RAW_STEPS = 50;

export interface RanRaw {
  document: number;
  name: string;
  label: string;
  results: unknown[];
}

/**
 * Run `steps` ({id, params}) on document `index` (the active one when left out) as one unit: a
 * step that fails puts the document back to how it was, and undo takes the whole unit back in one
 * step.
 */
export async function runRawSteps(
  pc: PhotoCraftBackend,
  index: number | undefined,
  raw: unknown,
  label = 'Editmamei steps'
): Promise<RanRaw> {
  const list = (Array.isArray(raw) ? raw : []) as Array<{ id?: unknown; params?: unknown }>;
  if (!list.length) throw new PhotoCraftError('steps is empty.', 'bad_input');
  if (list.length > MAX_RAW_STEPS) {
    throw new PhotoCraftError(
      `steps holds ${list.length} commands; one call runs at most ${MAX_RAW_STEPS}.`,
      'bad_input'
    );
  }
  const badParams = list.findIndex(
    (s) =>
      s?.params !== undefined &&
      (s.params === null || typeof s.params !== 'object' || Array.isArray(s.params))
  );
  if (badParams >= 0) {
    throw new PhotoCraftError(
      `Step ${badParams + 1} has params that are not an object. Nothing was changed.`,
      'bad_input'
    );
  }
  const steps: Step[] = list.map((s) =>
    step(typeof s?.id === 'string' ? s.id : '', (s?.params ?? {}) as Record<string, unknown>)
  );
  const blank = steps.findIndex((s) => !s.id);
  if (blank >= 0) {
    throw new PhotoCraftError(`Step ${blank + 1} has no id. Nothing was changed.`, 'bad_input');
  }
  const denied = [...new Set(steps.map((s) => s.id).filter((id) => DENIED_RAW.test(id)))];
  if (denied.length) {
    throw new PhotoCraftError(
      `Editmamei does not run ${denied.join(', ')} for you: these touch files, preferences, plug-ins or the app. Nothing was changed.`,
      'bad_input'
    );
  }
  await pc.connect();
  const unknown = [...new Set(steps.map((s) => s.id).filter((id) => !pc.hasCommand(id)))];
  if (unknown.length) {
    throw new PhotoCraftError(
      `PhotoCraft has no command ${unknown.join(', ')}: look the id up first. Nothing was changed.`,
      'bad_input'
    );
  }
  return pc.verbCall(async () => {
    const doc = await pc.editing(index);
    const results = await pc.run(label, steps);
    return { document: doc.index, name: doc.name, label, results };
  });
}

export interface RawCommand {
  id: string;
  label: string;
  /** One command's parameters, when looked up by its exact id. */
  params?: unknown;
}

/** Most commands a search returns. */
const MAX_FOUND = 80;

/**
 * PhotoCraft's commands matching `query` (id, label or keywords: "blur", "sharpen"), or, when
 * `query` is one exact command id, that command with its parameters. Denied commands never show.
 */
export async function findRawCommands(
  pc: PhotoCraftBackend,
  query: string
): Promise<{ exact: boolean; commands: RawCommand[] }> {
  const q = query.trim();
  if (!q)
    throw new PhotoCraftError('The search is empty: give a word or a command id.', 'bad_input');
  await pc.connect();
  if (pc.hasCommand(q)) {
    if (DENIED_RAW.test(q)) {
      throw new PhotoCraftError(`Editmamei does not run ${q} for you.`, 'bad_input');
    }
    const r = await pc.call<Array<{ id: string; label: string; params: unknown }>>('command_list', {
      id: q,
    });
    const row = Array.isArray(r.data) ? r.data[0] : undefined;
    if (row)
      return { exact: true, commands: [{ id: row.id, label: row.label, params: row.params }] };
  }
  const r = await pc.call<Array<{ id: string; label: string }>>('command_list', {
    compact: true,
    filter: q,
  });
  const commands = (Array.isArray(r.data) ? r.data : [])
    .filter((c) => !DENIED_RAW.test(c.id))
    .slice(0, MAX_FOUND)
    .map((c) => ({ id: c.id, label: c.label }));
  return { exact: false, commands };
}

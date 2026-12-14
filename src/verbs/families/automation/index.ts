import type { Conversion } from '../../convert-util.js';
import { only, to } from '../../convert-util.js';
import type { Family } from '../index.js';
import { photocraftAutomation } from './photocraft.js';
import { photoshopAutomation } from './photoshop.js';
import { AUTOMATION_FAMILY_VERBS } from './spec.js';

/** Photoshop's batch: its action names and time budget are its own, so they ride editor_options. */
function psBatch(a: Record<string, unknown>) {
  // Without a save_as_jpeg step its run kept each photo's own format; batch writes one format.
  const savesJpeg =
    Array.isArray(a.recipe) &&
    a.recipe.some((s) => (s as { op?: unknown } | null)?.op === 'save_as_jpeg');
  if (a.op === 'run' && !savesJpeg) return undefined;
  const out: Record<string, unknown> = { ...a, editor: 'photoshop' };
  const options: Record<string, unknown> = {};
  for (const k of ['action_set_name', 'action_name', 'timeout_ms']) {
    if (out[k] === undefined) continue;
    options[k] = out[k];
    delete out[k];
  }
  if (out.destination_folder !== undefined) {
    out.output_folder = out.destination_folder;
    delete out.destination_folder;
  }
  return to('batch', Object.keys(options).length ? { ...out, editor_options: options } : out);
}

/** GIMP's batch: its one resize is the recipe's resize step. */
function gimpBatch(a: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...a, editor: 'gimp' };
  if (out.max_long_edge !== undefined) {
    out.recipe = [{ op: 'resize', long_edge: out.max_long_edge }];
    delete out.max_long_edge;
  }
  return to('batch', out);
}

/** Old calls in verb form. Steps keep their names: old names still run inside run_steps. */
const conversions: Record<string, Conversion> = {
  ps_batch: psBatch,
  gimp_batch: gimpBatch,
  ps_sequence: (a) =>
    Array.isArray(a.steps) && only(a, ['steps', 'on_error'])
      ? to('run_steps', {
          steps: a.steps,
          ...(a.on_error !== undefined ? { on_error: a.on_error } : {}),
        })
      : undefined,
  ps_list_actions: (a) => (only(a, []) ? to('actions', { op: 'list' }) : undefined),
  ps_play_action: (a) =>
    typeof a.action_set_name === 'string' &&
    typeof a.action_name === 'string' &&
    only(a, ['action_set_name', 'action_name'])
      ? to('actions', {
          op: 'play',
          action_set_name: a.action_set_name,
          action_name: a.action_name,
        })
      : undefined,
};

export const automationFamily: Family = {
  verbs: AUTOMATION_FAMILY_VERBS,
  bindings: { photoshop: photoshopAutomation, photocraft: photocraftAutomation },
  conversions,
};

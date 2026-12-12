import type { Conversion } from '../../convert-util.js';
import { only, to } from '../../convert-util.js';
import type { Family } from '../index.js';
import { photocraftAutomation } from './photocraft.js';
import { photoshopAutomation } from './photoshop.js';
import { AUTOMATION_FAMILY_VERBS } from './spec.js';

/** Old calls in verb form. Steps keep their names: old names still run inside run_steps. */
const conversions: Record<string, Conversion> = {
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

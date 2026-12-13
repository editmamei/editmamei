/**
 * PhotoCraft's recorded actions, run directly. Playing one honours the same allow-code switch as
 * scripts, and an action that would run a command Editmamei doesn't run for you is refused.
 */
import { loadSettings } from '../../../core/settings.js';
import { listActions, playAction } from '../../../editors/photocraft/actions.js';
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { direct, docIndex, result } from '../../adapters/photocraft-lib.js';
import { VerbError, type AdapterBindings } from '../../types.js';

export const photocraftAutomation: AdapterBindings = {
  actions: {
    list: direct(async () => {
      const sets = await listActions(photoCraft());
      const count = sets.reduce((n, s) => n + s.actions.length, 0);
      return result(
        count
          ? sets.map((s) => `${s.name}: ${s.actions.join(', ') || '(empty)'}`).join('\n')
          : 'PhotoCraft has no recorded actions.',
        { count, sets }
      );
    }),
    play: direct(async (a, ctx) => {
      if (typeof a.action_set_name !== 'string' || typeof a.action_name !== 'string') {
        throw new VerbError(
          'play needs action_set_name and action_name (op=list gives them).',
          'bad_input'
        );
      }
      if (!loadSettings().settings.automation.allow_execute_script) {
        throw new VerbError(
          'actions play is turned off by the user (automation.allow_execute_script is false). ' +
            'Only the user can turn it back on, with ' +
            '`editmamei config set automation.allow_execute_script true`.',
          'unsupported_field'
        );
      }
      const p = await playAction(photoCraft(), docIndex(ctx), a.action_set_name, a.action_name);
      if (p.failed) {
        throw new VerbError(
          `"${p.action}" stopped at step ${p.failed.step + 1} (${p.failed.id}): ${p.failed.error}. ` +
            'The steps before it were taken back: the document is as it was before the call.',
          'edit_failed'
        );
      }
      return result(`Played "${p.action}" from "${p.set}" (${p.ran} steps).`, {
        action_name: p.action,
        action_set_name: p.set,
        steps_run: p.ran,
      });
    }),
  },
};

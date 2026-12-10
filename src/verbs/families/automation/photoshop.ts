/** Photoshop's recorded actions, through the community action tools. */
import { VerbError, type AdapterBindings } from '../../types.js';
import { pick } from '../../adapters/util.js';

export const photoshopAutomation: AdapterBindings = {
  actions: {
    list: { tool: 'ps_list_actions', run: (_a, ctx) => ctx.invoke('ps_list_actions', {}) },
    play: {
      tool: 'ps_play_action',
      run(a, ctx) {
        if (typeof a.action_set_name !== 'string' || typeof a.action_name !== 'string') {
          throw new VerbError(
            'play needs action_set_name and action_name (op=list gives them).',
            'bad_input'
          );
        }
        return ctx.invoke('ps_play_action', pick(a, 'action_set_name', 'action_name'));
      },
    },
  },
};

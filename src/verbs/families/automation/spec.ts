/**
 * The automation family: run several calls in one round trip, and Photoshop's recorded actions.
 * `batch` (a recipe over many files) is a Pro verb from the Pro module's tools; it joins this
 * family once its schema is rewritten.
 */
import { defineVerb } from '../../define.js';

export const runSteps = defineVerb({
  name: 'run_steps',
  family: 'automation',
  title: 'Run several steps',
  what: 'Run up to 25 calls in order, in one round trip, in any connected editor.',
  when: 'For a sequence you already know. Old per-editor names still run inside steps, and the result says which verb replaces each.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary: 'steps; vars fills their placeholders; on_error says what a failing step does.',
      fields: ['steps', 'vars', 'on_error', 'return'],
      example: {
        steps: [
          { tool: 'select', args: { document: 'ps:1234', mode: 'subject' } },
          {
            tool: 'add_adjustment',
            args: { document: 'ps:1234', type: 'exposure', exposure: 0.3 },
          },
        ],
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: 25,
        description:
          'The calls, 1-25, in order. Each is {tool, args}: tool is a verb name, args its fields.',
        items: {
          type: 'object',
          properties: { tool: { type: 'string' }, args: { type: 'object' } },
          required: ['tool'],
        },
      },
      vars: {
        type: 'object',
        description:
          'Values for {name} placeholders in the steps, like ⟦desktop|{"input": "C:/photos/a.jpg", "output": "C:/out/a"}⟧⟦hosted|{"input": "upload:3", "name": "boat"}⟧.',
      },
      on_error: {
        type: 'string',
        enum: ['stop', 'continue', 'rollback'],
        description:
          'What a failing step does: stop (default), continue, or rollback (Photoshop only: every step is undone; the steps then act on the current document and can\u2019t open, close, export or move history).',
      },
      return: {
        type: 'string',
        enum: ['summary', 'full'],
        description: 'summary (default): one line per step. full: each step\u2019s whole result.',
      },
    },
  },
  scope: 'none',
  activity: 'meta',
  replaces: ['ps_sequence'],
});

export const actions = defineVerb({
  name: 'actions',
  family: 'automation',
  title: 'Recorded actions',
  what: 'Recorded actions (Photoshop, PhotoCraft): list them, or play one on the document.',
  when: 'Playing an action runs whatever it recorded, so it follows the same allow-code setting as scripts.',
  opField: 'op',
  ops: [
    {
      name: 'list',
      consistency: 'n/a',
      scope: 'none',
      summary: 'Every action set and the actions in it.',
      fields: [],
      example: { op: 'list' },
    },
    {
      name: 'play',
      consistency: 'n/a',
      summary:
        'Run one action on the document: action_set_name and action_name, as list gives them.',
      fields: ['action_set_name', 'action_name'],
      requires: ['action_set_name', 'action_name'],
      example: {
        op: 'play',
        action_set_name: 'Default Actions',
        action_name: 'Vignette (selection)',
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      action_set_name: { type: 'string', description: 'The set the action is in.' },
      action_name: { type: 'string', description: 'The action to run.' },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_list_actions', 'ps_play_action'],
});

export const AUTOMATION_FAMILY_VERBS = [runSteps, actions];

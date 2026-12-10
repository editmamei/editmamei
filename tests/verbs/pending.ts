/**
 * Verbs not yet written in the new form (ops listing their fields, each with an example).
 * The surface lint and the binding contract run on every other verb. This list only shrinks:
 * contract.test.ts fails if a verb on it has moved to the new form, so it can't go stale.
 */
export const NOT_YET_IN_NEW_FORM = new Set<string>([
  'plan_edit',
  'my_mindset',
  'edit_set',
  'warp_layer',
]);

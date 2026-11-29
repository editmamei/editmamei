/**
 * Tools with tier and group rows whose registering module is not in this repo yet. Exempt from
 * the orphan check until the module lands; tool-tiers.test.ts pins their rows.
 */
export const MODULE_PENDING_TOOLS: ReadonlySet<string> = new Set([
  'ps_plan_edit',
  'ps_review_edit',
  'ps_find_mindset',
  'ps_edit_set',
  'gimp_plan_edit',
  'gimp_review_edit',
  'gimp_find_mindset',
  'gimp_edit_set',
]);

/**
 * `gimp_*` tool names that have tier and group rows but are registered only by a downloaded
 * module, never by a built-in one. A test that expects every `gimp_*` row to be registered by
 * the built-in GIMP module subtracts these.
 *
 * Pinned from both sides: `tests/integration/tool-tiers.test.ts` checks that each name has its
 * rows and that no built-in module registers it, and its orphan check, which runs where the
 * downloaded module's sources are present, checks that the module does.
 */
export const MODULE_ONLY_GIMP_TOOLS: ReadonlySet<string> = new Set([
  'gimp_look',
  'gimp_preset_look',
  'gimp_batch',
  'gimp_develop_raw',
  'gimp_mark_up',
  'gimp_plan_edit',
  'gimp_review_edit',
  'gimp_find_mindset',
  'gimp_edit_set',
]);

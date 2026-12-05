/**
 * Dev- and beta-tier tools with tier and group rows whose downloaded module does not always register
 * them yet (`gimp_mark_up` needs its panel page, which ships with the desktop app; `make_graphic`,
 * `make_video` and `make_sound`, and the names an older module gave them, are registered only by a beta-track module). Exempt from the orphan check; tool-tiers.test.ts pins their
 * rows.
 */
export const MODULE_PENDING_TOOLS: ReadonlySet<string> = new Set([
  'gimp_mark_up',
  'make_graphic',
  'make_video',
  'make_sound',
  'ps_compose',
  'gimp_compose',
  'ps_make_video',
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
  'gimp_batch',
  'gimp_develop_raw',
  'gimp_mark_up',
  'gimp_plan_edit',
  'gimp_edit_photo_set',
  'gimp_my_mindset',
]);

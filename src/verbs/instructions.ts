/**
 * The server instructions on the verbs surface (transition step B3): sent once at session start,
 * and loaded by clients even when their tool search defers the tool list. Kept far under Claude
 * Code's 4,096-character cap.
 */
export const VERBS_INSTRUCTIONS =
  'Editmamei names each capability once, as a verb that works in every connected editor ' +
  '(Photoshop, GIMP, PhotoCraft). A call to an old per-editor name (ps_*, gimp_*, pc_*) is ' +
  'refused with the same call in verb form, and tool_guide query=<old name> finds the verb. A ' +
  'description that ends with "tool_guide tool=<verb>" is short on purpose: call that before ' +
  'the first use of the verb. Call status first. Document ids carry their editor, like ' +
  '"ps:1234" or "gimp:3".\n' +
  'An open-ended request ("make it better", "fix this photo", "edit it") with plan_edit listed: ' +
  'preview the photo, call plan_edit with no mindset to read what each one suits, and pick the ' +
  'one this photo calls for (the user’s words first; the Family Photographer when nothing ' +
  'calls for another). Say which and why. A specific request gets exactly what was asked.\n' +
  'Keep the edits as layers: export_photo writes a flattened copy from the layered document, ' +
  'so never flatten or merge a document to export it.';

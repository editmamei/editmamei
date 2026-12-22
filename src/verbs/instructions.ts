/**
 * The server instructions on the verbs surface (transition step B3): sent once at session start,
 * and loaded by clients even when their tool search defers the tool list. Kept far under Claude
 * Code's 4,096-character cap.
 */
import { BUILTIN_EDITORS, type EditorSet } from './editors.js';

/** The opening paragraph on the built-in surface: its editors and their old per-editor names. */
const BUILTIN_OPENING =
  'Editmamei names each capability once, as a verb that works in every connected editor ' +
  '(Photoshop, GIMP, PhotoCraft). A call to an old per-editor name (ps_*, gimp_*, pc_*) is ' +
  'refused with the same call in verb form, and tool_guide query=<old name> finds the verb. A ' +
  'description that ends with "tool_guide tool=<verb>" is short on purpose: call that before ' +
  'the first use of the verb. Call status first. Document ids carry their editor, like ' +
  '"ps:1234" or "gimp:3".\n';

/**
 * The opening for a host's own editors, which never had per-editor tool names, then each editor's
 * own paragraph (how photos get in and out of it).
 */
function hostOpening(editors: EditorSet): string {
  const labels = editors.ids.map((id) => editors.label(id)).join(', ');
  const ids = editors.ids.map((id) => `"${editors.prefix(id)}:3"`).join(' or ');
  const own = editors.all.flatMap((d) => (d.instructions ? [`${d.instructions.trim()}\n`] : []));
  return (
    `Editmamei names each capability once, as a verb (${labels}). A description that ends ` +
    'with "tool_guide tool=<verb>" is short on purpose: call that before the first use of the ' +
    `verb. status says what is connected. Document ids carry their editor, like ${ids}.\n` +
    own.join('')
  );
}

const REST =
  'An open-ended request ("make it better", "fix this photo", "edit it") with plan_edit listed: ' +
  'preview the photo, call plan_edit with no mindset to read what each one suits, and pick the ' +
  'one this photo calls for (the user’s words first; the Family Photographer when nothing ' +
  'calls for another). Say which and why. A specific request gets exactly what was asked.\n' +
  'Keep the edits as layers: export_photo writes a flattened copy from the layered document, ' +
  'so never flatten or merge a document to export it.\n' +
  'When done, offer to save (export_photo); never save unasked.';

/** The server instructions for a surface serving `editors` (a host's own list, or the built-ins). */
export function verbsInstructions(editors: EditorSet = BUILTIN_EDITORS): string {
  return (editors.builtinOnly ? BUILTIN_OPENING : hostOpening(editors)) + REST;
}

export const VERBS_INSTRUCTIONS = verbsInstructions();

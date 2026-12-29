/**
 * The server instructions on the verbs surface (transition step B3): sent once at session start,
 * and loaded by clients even when their tool search defers the tool list. The built-in ones stay under
 * 1,024 characters.
 */
import { BUILTIN_EDITORS, type EditorSet } from './editors.js';

/** The opening paragraph on the built-in surface: its editors. */
const BUILTIN_OPENING =
  'Editmamei’s verbs work in every connected editor ' +
  '(Photoshop, GIMP, PhotoCraft). A description that ends with "tool_guide tool=<verb>" is ' +
  'short on purpose: call that before its first use. Call status first. Document ids carry ' +
  'their editor, like "ps:1234".\n';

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
  'Before any edit, big or small: plan_edit op=plan with checklist, a point for each ' +
  'thing the person asked.\n' +
  'When it leaves taste open ("make it better") or names a job with a look of its own (a ' +
  'headshot), add a mindset: preview, call plan_edit alone, pick one (the user’s words ' +
  'first, then the photo, else the Family Photographer), say why. A request that spells ' +
  'out the edits gets exactly those.\n' +
  'A new design (poster, flyer, menu, ad, schedule, book cover), also spelled out or ' +
  'around a photo: plan_edit op=plan job=design, then make_graphic, if listed, with the photo in ' +
  'it. A design already in layers: change its own text and shapes.\n' +
  'Never flatten or merge to export: export_photo writes a flattened copy.\n' +
  'When done, offer to save (export_photo); never save unasked.';

/** The server instructions for a surface serving `editors` (a host's own list, or the built-ins). */
export function verbsInstructions(editors: EditorSet = BUILTIN_EDITORS): string {
  return (editors.builtinOnly ? BUILTIN_OPENING : hostOpening(editors)) + REST;
}

export const VERBS_INSTRUCTIONS = verbsInstructions();

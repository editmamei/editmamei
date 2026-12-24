/**
 * What to say when Photoshop is running out of window objects. Windows gives a process a fixed number of them. A
 * Photoshop that has used them all still answers and still draws, but refuses to copy, preview or export, each time with
 * another reason ("program error", "too many files open", "not enough memory"). Closing documents frees none; only
 * starting Photoshop again does.
 */

/** From here on people are told, while everything still works. */
export const NEARLY_FULL = 0.85;

/** From here on a failure is put down to it. */
export const FULL = 0.97;

/** A new reminder each time this much more is used. */
const REMIND_EVERY = 0.05;

/** `classifyError` finds a failure of this kind by the first sentence. */
export const FULL_NOTE =
  'Photoshop has no room left for its own controls. Previews, copies and exports fail until it is started again, so do ' +
  'not try this again. Tell the person to save their open photos as PSD files, close Photoshop and open it again. ' +
  'Nothing is wrong with the photo.';

export const nearlyFullNote = (full: number): string =>
  `Photoshop is running out of room for its own controls (${Math.floor(full * 100)}% used). Soon previews and exports ` +
  'will fail. Tell the person: at a good moment, save the open photos, close Photoshop and open it again. Until then ' +
  'everything still works.';

/** Which reminder this much use is at. 0: none. Full has one of its own, the last. */
export const reminder = (full: number): number => {
  if (full < NEARLY_FULL) return 0;
  if (full >= FULL) return Number.MAX_SAFE_INTEGER;
  return 1 + Math.floor((full - NEARLY_FULL) / REMIND_EVERY + 1e-9);
};

/** Below this, a Photoshop that was nearly full has been started again, and the reminders begin anew. */
export const STARTED_AGAIN = NEARLY_FULL - REMIND_EVERY;

/** Failures that name what was wrong with the request: true in a full Photoshop too, and no reason to start it again. */
export const NOT_ABOUT_ROOM: ReadonlySet<string> = new Set([
  'bad_input',
  'background_layer',
  'channel_not_found',
  'channel_not_visible',
  'file_not_found',
  'font_not_found',
  'group_not_found',
  'invalid_argument',
  'layer_locked',
  'layer_not_found',
  'no_active_layer',
  'no_document',
  'no_selection',
  'path_not_found',
  'schema_validation',
  'wrong_layer_kind',
]);

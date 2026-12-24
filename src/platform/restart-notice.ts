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

/** Which reminder this much use is at. 0: none. */
export const reminder = (full: number | undefined): number =>
  full === undefined || full < NEARLY_FULL
    ? 0
    : 1 + Math.floor((full - NEARLY_FULL) / REMIND_EVERY + 1e-9);

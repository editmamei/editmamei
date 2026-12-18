/**
 * The PhotoCraft connection the direct bindings use. The PhotoCraft module sets it when
 * PhotoCraft is installed or switched on; the editor counts as present only while it is set
 * and this edition allows the editor (EDITOR_TIERS).
 */
import { EDITION } from '../../edition.js';
import { isEditorAllowedInEdition } from '../../core/op-tiers.js';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { PathArgumentError } from '../../utils/local-path.js';
import { VerbError, type VerbErrorCode } from '../../verbs/types.js';

let current: PhotoCraftBackend | undefined;

export function setPhotoCraft(backend: PhotoCraftBackend | undefined): void {
  current = backend;
}

/** Whether PhotoCraft is switched on and this edition may use it. */
export function photoCraftPresent(): boolean {
  return current !== undefined && isEditorAllowedInEdition('photocraft', EDITION);
}

/** The connection while PhotoCraft is present, else undefined (what a module's host API hands out). */
export function currentPhotoCraft(): PhotoCraftBackend | undefined {
  return photoCraftPresent() ? current : undefined;
}

export function photoCraft(): PhotoCraftBackend {
  if (!current || !photoCraftPresent()) {
    throw new VerbError("PhotoCraft isn't available in this session.", 'editor_unavailable', {
      editor: 'photocraft',
    });
  }
  return current;
}

const CODES: Record<PhotoCraftError['code'], VerbErrorCode> = {
  not_configured: 'editor_unavailable',
  not_connected: 'editor_unavailable',
  contract: 'not_on_this_host',
  dialog_open: 'edit_failed',
  command_failed: 'edit_failed',
  bad_input: 'bad_input',
};

/** A PhotoCraft failure, or a refused path argument, as the verb layer's refusal; anything else unchanged. */
export function asVerbError(e: unknown): unknown {
  if (e instanceof PhotoCraftError) {
    return new VerbError(e.message, CODES[e.code], { editor: 'photocraft' });
  }
  if (e instanceof PathArgumentError) {
    return new VerbError(e.message, 'bad_input', { editor: 'photocraft' });
  }
  return e;
}

/**
 * Run `fn` as one verb call on the PhotoCraft connection, so undo takes it back in one step
 * however many runs it makes. Without a connection it just runs (and refuses as it would).
 */
export function asOneCall<T>(fn: () => Promise<T>): Promise<T> {
  return current ? current.verbCall(fn) : fn();
}

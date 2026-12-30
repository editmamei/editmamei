/**
 * The PhotoCraft connection the direct bindings use. The PhotoCraft module sets it when
 * it loads (installed and allowed by the `editor` pin, or switched on); the editor counts as present only while it is set
 * and this edition allows the editor (EDITOR_TIERS).
 *
 * A host that serves several conversations from one process gives each its own PhotoCraft:
 * it runs each call inside `withPhotoCraft(backend, fn)`, and every binding under that call
 * reaches that backend, however many awaits deep. Outside a scope the module-level connection
 * applies, so a single-user host needs no scope at all.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { EDITION } from '../../edition.js';
import { isEditorAllowedInEdition } from '../../core/op-tiers.js';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { PathArgumentError } from '../../utils/local-path.js';
import { VerbError, type VerbErrorCode } from '../../verbs/types.js';

let current: PhotoCraftBackend | undefined;

/** A conversation's own PhotoCraft; `backend` undefined means this conversation has none. */
interface Scope {
  backend: PhotoCraftBackend | undefined;
}

/**
 * One store per process, not per copy of this file: a downloaded module is a self-contained
 * bundle with its own copy of what it imports, and it must see the scope the host set. The key
 * carries a version so a change to `Scope`'s shape takes a new key.
 */
const STORE_KEY = Symbol.for('editmamei.photoCraftScope.v1');
const processGlobals = globalThis as unknown as Record<
  symbol,
  AsyncLocalStorage<Scope> | undefined
>;
const scopes = (processGlobals[STORE_KEY] ??= new AsyncLocalStorage<Scope>());

export function setPhotoCraft(backend: PhotoCraftBackend | undefined): void {
  current = backend;
}

/**
 * Run `fn` with `backend` as the PhotoCraft every binding under it uses. Undefined means this
 * conversation has no PhotoCraft: the bindings refuse rather than reach the module-level one.
 */
export function withPhotoCraft<T>(backend: PhotoCraftBackend | undefined, fn: () => T): T {
  // Only a headless PhotoCraft is a conversation's own: in the window (auto or bridge) every
  // backend reaches the one PhotoCraft open there, with its documents and folders.
  if (backend && backend.config.mode !== 'headless') {
    throw new Error(
      `A conversation's own PhotoCraft must run headless, not ${backend.config.mode}: ` +
        'in the window every conversation would share one PhotoCraft.'
    );
  }
  return scopes.run({ backend }, fn);
}

/** Whether this call runs inside `withPhotoCraft`, so its documents are its conversation's own. */
export function inPhotoCraftScope(): boolean {
  return scopes.getStore() !== undefined;
}

/** The scoped connection inside `withPhotoCraft`, else the module-level one. */
function active(): PhotoCraftBackend | undefined {
  const scope = scopes.getStore();
  return scope ? scope.backend : current;
}

/** Whether PhotoCraft is switched on and this edition may use it. */
export function photoCraftPresent(): boolean {
  return active() !== undefined && isEditorAllowedInEdition('photocraft', EDITION);
}

/** The connection while PhotoCraft is present, else undefined (what a module's host API hands out). */
export function currentPhotoCraft(): PhotoCraftBackend | undefined {
  return photoCraftPresent() ? active() : undefined;
}

export function photoCraft(): PhotoCraftBackend {
  const pc = active();
  if (!pc || !photoCraftPresent()) {
    throw new VerbError("PhotoCraft isn't available in this session.", 'editor_unavailable', {
      editor: 'photocraft',
    });
  }
  return pc;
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
  const pc = active();
  return pc ? pc.verbCall(fn) : fn();
}

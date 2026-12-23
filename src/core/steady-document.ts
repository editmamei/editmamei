/**
 * Keeps the scripts of one call on one Photoshop document. A verb is often several scripts, and each acts on whatever
 * document is active when it runs: when someone, or another program, makes another document active in between, the rest
 * of the edit lands on that one and still reports success for the first.
 *
 * Inside `steadily`, each script reports which document it left active, and the next one makes that one active again
 * before it does anything. Photoshop runs a script to its end before it takes anything else, so nothing gets in between
 * the check and the work.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface Steady {
  /** The document the last script left active. Undefined until one has said. */
  active?: number;
  /** That document was closed by someone else: nothing more of the call runs. */
  gone?: true;
}

/** One for the process: a module that is bundled apart from the host brings its own copy of this file. */
const KEY = Symbol.for('editmamei.steady-document');
const shared = globalThis as { [KEY]?: AsyncLocalStorage<Steady> };
const calls = (shared[KEY] ??= new AsyncLocalStorage<Steady>());

export function steadily<T>(run: () => Promise<T>): Promise<T> {
  return calls.run({}, run);
}

/** Runs something that is no part of the call it is started in, and so is held to no document. */
export function apart<T>(run: () => T): T {
  return calls.exit(run);
}

/** Said when the document is gone. The script that found out has done nothing. */
export const DOCUMENT_GONE =
  'The photo this step was working on was closed in Photoshop. What was left of the step was not done.';

/**
 * What the next script of this call runs first, or nothing outside `steadily`. Throws once the document is gone: what
 * is left of the call, its clean-up too, would reach another one.
 */
export function holdDocument(): string {
  const call = calls.getStore();
  if (call?.gone) throw new Error(DOCUMENT_GONE);
  const id = call?.active;
  if (id === undefined) return '';
  return `(function(){
      var at = null;
      try { if (app.documents.length) at = app.activeDocument.id; } catch (e) {}
      if (at === ${id}) return;
      for (var i = 0; i < app.documents.length; i++) {
        if (app.documents[i].id === ${id}) { app.activeDocument = app.documents[i]; return; }
      }
      throw new Error(${JSON.stringify(DOCUMENT_GONE)});
    })();`;
}

/** A script of this call found its document gone, and did nothing. */
export function documentGone(): void {
  const call = calls.getStore();
  if (call) call.gone = true;
}

/** A script of this call has ended with this document active. Null or nothing: none is open. */
export function leftActive(id: unknown): void {
  const call = calls.getStore();
  if (call) call.active = typeof id === 'number' && Number.isInteger(id) ? id : undefined;
}

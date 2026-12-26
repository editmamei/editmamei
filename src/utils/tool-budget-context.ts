import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Threads one MCP tool call's ABSOLUTE deadline to every script that call's
 * handler runs, however many, without changing a single handler's signature.
 *
 * The deadline — not a per-script timeout — is what bounds a script that
 * doesn't specify its own: a tool that runs several such scripts must
 * finish all of them within its own budget, not get that budget fresh for
 * each one. An explicit `timeoutMs` a caller passes to `runScript()` always
 * wins over this deadline instead, in both directions — see its doc comment
 * for why.
 *
 * The deadline counts ALL elapsed wall-clock time from dispatch, including
 * time a script spends queued behind an earlier one on the shared
 * `ScriptQueue` — there is no separate carve-out for queue wait. (The
 * per-task WATCHDOG inside `ScriptQueue` is different: it is armed only at
 * exec start, specifically so queue wait doesn't trip THAT timer early. The
 * deadline here is the caller-facing total-time contract; the watchdog is
 * an internal backstop against a single script hanging once it starts.)
 *
 * `ToolRegistry.execute()` sets this once per dispatch, wrapping the handler
 * invocation; `runScript()` reads it as the fallback for a call that didn't
 * pass its own explicit `timeoutMs`. `AsyncLocalStorage` is what lets the
 * value reach a `runScript()` call buried behind several `await`s inside the
 * handler — the context follows the async call chain the same dispatch
 * started, not just its immediate caller.
 */
export interface ToolBudgetContext {
  toolName: string;
  /** This tool's own configured budget, ms — carried for error messages. */
  budgetMs: number;
  /** Absolute epoch-ms instant every script started under this call must finish by. */
  deadline: number;
  /**
   * Optional, epoch ms: how long a GIMP operation, or a call to a headless PhotoCraft, may keep
   * this call waiting, when a host lets the work outlast `deadline` (Connect answers the client by
   * `deadline` and lets the job finish). `deadline` stays the reply's own, which handlers read to
   * skip optional extras. Absent on hosts that don't do this; an optional field, so host and module
   * still read each other.
   */
  waitDeadline?: number;
  /**
   * Optional: whether the caller has asked for this call to end. A call that works through several
   * photos reads it before each next one, and answers with what it has done. Absent on hosts that
   * pass no such wish on; optional for the same reason as `waitDeadline`.
   */
  stopped?: () => boolean;
}

/**
 * One store per process, not per copy of this file. A downloaded module is a
 * self-contained bundle with its own copy of everything it imports, so a plain
 * module-level store would leave its scripts unable to see the deadline the host
 * set, and they would silently fall back to the platform runner's default. The
 * key carries a version because host and module can differ: a change to
 * `ToolBudgetContext`'s shape needs a new key, so neither reads the other's.
 */
const STORE_KEY = Symbol.for('editmamei.toolBudgetStore.v1');
const processGlobals = globalThis as unknown as Record<
  symbol,
  AsyncLocalStorage<ToolBudgetContext> | undefined
>;
const storage = (processGlobals[STORE_KEY] ??= new AsyncLocalStorage<ToolBudgetContext>());

/**
 * Build the budget context for a dispatch, honoring any OUTER tool call
 * already in scope. `Kernel.invokeTool` re-enters `ToolRegistry.execute`
 * while still inside the outer handler's async chain, so this sees the
 * outer context via `storage.getStore()` with no separate nesting mechanism
 * needed. A nested call's deadline is whichever is SOONER: its own budget
 * counted from now, or the outer call's remaining deadline — an inner tool
 * can never run longer than its parent has left, even when its own budget
 * is the larger of the two.
 */
export function budgetContextFor(
  toolName: string,
  budgetMs: number,
  now: number = Date.now()
): ToolBudgetContext {
  const ownDeadline = now + budgetMs;
  const outer = storage.getStore();
  const deadline = outer ? Math.min(ownDeadline, outer.deadline) : ownDeadline;
  // An inner call inherits the outer call's longer wait (the job it runs inside may outlast both deadlines) and its stop.
  return {
    toolName,
    budgetMs,
    deadline,
    ...(outer?.waitDeadline !== undefined ? { waitDeadline: outer.waitDeadline } : {}),
    ...(outer?.stopped !== undefined ? { stopped: outer.stopped } : {}),
  };
}

/** Run `fn` with `context` visible to every `runScript()` call inside it. */
export function runWithToolBudget<T>(context: ToolBudgetContext, fn: () => Promise<T>): Promise<T> {
  return storage.run(context, fn);
}

/** The enclosing tool dispatch's budget, if `fn` is currently running inside one. */
export function currentToolBudget(): ToolBudgetContext | undefined {
  return storage.getStore();
}

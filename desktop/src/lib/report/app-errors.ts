// The window's own recent errors, kept in memory for "Report a problem". Nothing here is written or sent on its own:
// a report includes them only when the person leaves "Include diagnostics" on, after the scrubber has run.

const MAX_ERRORS = 30;
const MAX_LEN = 1_000;

export interface AppError {
  at: string;
  message: string;
}

const recent: AppError[] = [];

function describe(reason: unknown): string {
  if (reason instanceof Error) return `${reason.name}: ${reason.message}`;
  if (typeof reason === 'string') return reason;
  if (reason && typeof reason === 'object' && 'message' in reason && typeof reason.message === 'string') return reason.message;
  try {
    return JSON.stringify(reason) ?? String(reason);
  } catch {
    return String(reason);
  }
}

/** Remembers one error (the oldest falls off past the cap). */
export function noteError(reason: unknown, now = new Date()): void {
  recent.push({ at: now.toISOString(), message: describe(reason).slice(0, MAX_LEN) });
  if (recent.length > MAX_ERRORS) recent.splice(0, recent.length - MAX_ERRORS);
}

export function recentErrors(): AppError[] {
  return recent.map((e) => ({ ...e }));
}

/** Listens for uncaught errors and unhandled rejections in the window. Call once at start. */
export function watchErrors(target: Pick<Window, 'addEventListener'> = window): void {
  target.addEventListener('error', (e) => noteError((e as ErrorEvent).error ?? (e as ErrorEvent).message));
  target.addEventListener('unhandledrejection', (e) => noteError((e as PromiseRejectionEvent).reason));
}

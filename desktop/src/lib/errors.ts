// What a failed app command (or any thrown value) says, for the screens. A Rust command rejects with
// `{ code, message }`; older paths reject with a plain string or an Error.

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** The command's error code ("cancelled", "claude_running", "error"), or undefined for anything else. */
export function errorCode(e: unknown): string | undefined {
  return isRecord(e) && typeof e.code === 'string' ? e.code : undefined;
}

/** A sentence for the person. */
export function errorText(e: unknown): string {
  if (typeof e === 'string') return e;
  if (e instanceof Error) return e.message;
  if (isRecord(e) && typeof e.message === 'string') return e.message;
  return 'Something went wrong. Try again.';
}

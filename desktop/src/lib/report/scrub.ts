// The secret scrubber for "Report a problem". Everything the window puts in a report (the description, the app's
// log and errors, the engine's diagnostics) goes through here before the person sees it in "See exactly what's
// sent", so what they see is what is sent. It removes API keys, license keys, sign-in tokens and long encoded runs,
// and folds file paths down to their file name so folder and user names stay on this machine.

export const REDACTED = '[redacted]';

/** Each pattern a key or token can take. Order matters: the specific prefixes run before the generic runs. */
export const SECRET_PATTERNS: ReadonlyArray<readonly [name: string, re: RegExp]> = [
  ['anthropic', /sk-ant-[A-Za-z0-9_-]{8,}/g],
  ['openrouter', /sk-or-[A-Za-z0-9_-]{8,}/g],
  ['openai', /sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}/g],
  ['gemini', /AIza[0-9A-Za-z_-]{20,}/g],
  ['editmamei-ai', /emai_[A-Za-z0-9_-]{6,}/g],
  ['license', /\bEDIT-[0-9A-Za-z]{4,}(?:-[0-9A-Za-z]{4,}){2,}/gi],
  ['bearer', /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi],
  ['token-field', /("?(?:access_token|refresh_token|id_token|api_key|apikey|x-api-key|authorization|password|secret|token)"?\s*[:=]\s*"?)(?:(?:Basic|Bearer|Token)\s+)?[^"\s,}]{6,}/gi],
  ['jwt', /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g],
  ['hex', /\b[0-9a-fA-F]{32,}\b/g],
  ['base64', /[A-Za-z0-9+/_-]{40,}={0,2}/g]
];

/**
 * Folds a file path to its last part: `C:\Users\ana\Pictures\wedding\IMG_1.jpg` becomes `IMG_1.jpg`. Covers drive
 * paths, UNC paths, file:// addresses, `~/` paths and absolute POSIX paths of two or more parts. A folder name may
 * hold single spaces ("Acme Corp") as long as a separator follows it; the file name itself takes none, so the words
 * after a path are kept. The user's own folder name is replaced first, wherever it appears.
 */
export function foldPaths(text: string): string {
  return (
    text
      // The home folder name, even inside a path the passes below cannot fold whole.
      .replace(/\b(Users|home)([\\/])[^\\/"'<>\r\n]*?(?=[\\/])/g, '$1$2USER')
      .replace(/\b(Users|home)([\\/])[^\s\\/"'<>]+/g, '$1$2USER')
      .replace(/file:\/\/\/?(?:[^\s"'<>]*\/)+([^\s"'<>/]*)/gi, '$1')
      .replace(/(?:\b[A-Za-z]:|\\\\[^\s\\/"'<>|]+)[\\/](?:[^\s\\/"'<>|:*?]+(?: [^\s\\/"'<>|:*?]+)*[\\/])*([^\s\\/"'<>|:*?]*)/g, '$1')
      .replace(/~[\\/](?:[^\s\\/"'<>]+(?: [^\s\\/"'<>]+)*[\\/])*([^\s\\/"'<>]*)/g, '$1')
      .replace(/(^|[\s"'(=:[])\/(?:[^\s/"'<>()]+(?: [^\s/"'<>()]+)*\/)+([^\s/"'<>()]*)/g, '$1$2')
  );
}

/** Removes keys and tokens from one string, then folds paths. */
export function scrubText(text: string): string {
  let out = text;
  for (const [name, re] of SECRET_PATTERNS) {
    out = name === 'token-field' ? out.replace(re, `$1${REDACTED}`) : out.replace(re, REDACTED);
  }
  return foldPaths(out);
}

/** A copy of a JSON value with every string (and key) scrubbed. Depth is capped; deeper parts are dropped. */
export function scrubDeep(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[too deep]';
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[scrubText(k)] = scrubDeep(v, depth + 1);
    return out;
  }
  return value;
}

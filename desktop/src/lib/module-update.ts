/**
 * The engine installs a newer Pro module in the background and loads it at its next start; it says so in its log
 * ("Pro module updated to v1.2.3..., restart to load"). This reads that line, so the app can offer the restart.
 */
const UPDATED_RE = /\bPro module updated to v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/;

/** The module version an engine log line says is ready for the next start, or null. */
export function moduleUpdateIn(line: string): string | null {
  const m = UPDATED_RE.exec(line);
  return m ? m[1]!.replace(/[.-]+$/, '') : null;
}

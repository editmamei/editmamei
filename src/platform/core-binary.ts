/**
 * Where the compiled `editmamei-core` Go binary lives, and how to tell why it
 * would not start. Shared by the snippet client (which builds scripts with it)
 * and the Windows runner (which reaches Photoshop over COM through it), so it
 * sits in the platform layer, below both.
 */
import { chmodSync, statSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Paths already confirmed executable this process — avoids a stat+chmod on
// every per-call spawn.
const ensuredExecutable = new Set<string>();

/**
 * Ensure the core binary has its owner-execute bit set. `npm pack` only
 * preserves `+x` on declared `bin` entries, so our bundled `dist/bin/`
 * binaries ship `0644` and fail to spawn with EACCES / "Permission denied"
 * on macOS + Linux until chmod'd (confirmed on a real Mac, 2026-06-12).
 * Self-heal at first spawn so the binary runs regardless of how it was
 * installed. No-op on Windows (no execute bit) and best-effort on error —
 * a failed chmod just lets the spawn surface its own clear error.
 */
export function ensureExecutable(binaryPath: string): void {
  if (process.platform === 'win32') return;
  if (ensuredExecutable.has(binaryPath)) return;
  try {
    const mode = statSync(binaryPath).mode;
    if ((mode & 0o100) === 0) {
      chmodSync(binaryPath, 0o755);
    }
    ensuredExecutable.add(binaryPath);
  } catch {
    // Ignore — the subsequent spawn will report an actionable error if the
    // binary is genuinely missing/unrunnable.
  }
}

/** Spawn error codes Node reports when Windows refuses to start a program that exists. */
const REFUSED_SPAWN_CODES = new Set(['UNKNOWN', 'EPERM', 'EACCES']);

/**
 * Why the core binary could not start, when Windows refused to run it; otherwise null.
 *
 * An application-control block (Smart App Control) or an antivirus block reaches Node as
 * `spawn UNKNOWN`, a code that names no cause, and the call fails with nothing to act on.
 * The binary is unsigned, which is what those blocks key on.
 */
export function coreBlockedReason(
  err: unknown,
  binaryPath: string,
  os: string = process.platform
): string | null {
  if (os !== 'win32') return null;
  const { code, syscall } = (err ?? {}) as { code?: unknown; syscall?: unknown };
  if (typeof code !== 'string' || !REFUSED_SPAWN_CODES.has(code)) return null;
  if (typeof syscall === 'string' && !syscall.startsWith('spawn')) return null;
  return (
    `Windows would not start Editmamei's helper program (${binaryPath}), so Photoshop ` +
    `tools can't run. Smart App Control or antivirus software blocking it is the usual ` +
    `cause, and a damaged install the other. Check Windows Security > Protection history ` +
    `and your antivirus for a block on this file and allow it, or reinstall Editmamei, ` +
    `then try again. (spawn ${code})`
  );
}

/** Why the core binary could not start when its file is not there: a damaged install. */
export function coreMissingReason(binaryPath: string): string {
  return (
    `Editmamei's helper program is missing (${binaryPath}), so Photoshop tools can't run. ` +
    `Reinstall Editmamei, then try again.`
  );
}

/**
 * Per-platform binary filename. Matches what the build pipeline emits into
 * `dist/bin/`. `win32`→`win`; arch is node's `x64`/`arm64`. Only an x64 Windows
 * build ships, and Windows on ARM runs it under emulation, so arm64 Node on
 * Windows resolves to that one.
 */
export function coreBinaryName(os: string = platform(), cpu: string = arch()): string {
  const osPart = os === 'win32' ? 'win' : os; // 'win' | 'darwin'
  const cpuPart = os === 'win32' && cpu === 'arm64' ? 'x64' : cpu;
  const ext = os === 'win32' ? '.exe' : '';
  return `editmamei-core-${osPart}-${cpuPart}${ext}`;
}

/**
 * Resolve the shipped binary path. `EDITMAMEI_CORE_BIN` overrides (used in dev
 * and tests to point at a locally-built binary). Otherwise resolves to
 * `<dist>/bin/<name>` relative to this compiled module (dist/platform/ → dist/bin/).
 */
export function resolveCoreBinaryPath(): string {
  const override = process.env.EDITMAMEI_CORE_BIN;
  if (override) return override;
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, '..', 'bin', coreBinaryName());
}

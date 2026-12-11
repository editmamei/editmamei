/**
 * Where the render helper (`editmamei-render-*`, built from `desktop/render-helper`) lives.
 * The release bundles one per platform into `dist/bin/` beside the core binary.
 */
import { statSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coreBinaryName, ensureExecutable } from './core-binary.js';
import { preferSystemCopy } from './render-deps.js';

/** The file operations `resolveRenderHelper` needs; tests inject their own. */
export interface RenderHelperFs {
  /** True when `path` exists and is a regular file. */
  isFile(path: string): boolean;
  /** Give the file its execute bit where the platform has one. */
  ensureExecutable(path: string): void;
}

const realFs: RenderHelperFs = {
  isFile: (path) => {
    try {
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  ensureExecutable,
};

/** Per-platform helper filename, with the same os/arch naming as `coreBinaryName`. */
export function renderHelperName(os: string = platform(), cpu: string = arch()): string {
  return coreBinaryName(os, cpu).replace(/^editmamei-core-/, 'editmamei-render-');
}

/**
 * The render helper's absolute path, or undefined when there is none.
 * `EDITMAMEI_RENDER_HELPER` wins when it is an absolute path to an existing file; otherwise the
 * copy bundled at `<dist>/bin/<renderHelperName()>`.
 */
export function resolveRenderHelper(
  env: Record<string, string | undefined> = process.env,
  fs: RenderHelperFs = realFs,
  binDir: string = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin')
): string | undefined {
  const override = env.EDITMAMEI_RENDER_HELPER;
  if (override && isAbsolute(override) && fs.isFile(override)) {
    fs.ensureExecutable(override);
    return platform() === 'linux' ? preferSystemCopy(override) : override;
  }
  const bundled = join(binDir, renderHelperName());
  if (fs.isFile(bundled)) {
    fs.ensureExecutable(bundled);
    // On Linux, the root-owned copy the AppArmor commands make, while it matches this version.
    return platform() === 'linux' ? preferSystemCopy(bundled) : bundled;
  }
  return undefined;
}

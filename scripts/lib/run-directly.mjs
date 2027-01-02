import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Whether Node was started with this module, rather than the module being imported. Pass
 * `import.meta.url`. Both sides are compared as real paths: Node gives `import.meta.url` with links
 * resolved and `argv[1]` as it was typed, so through a linked folder a plain comparison says no,
 * and a check then does nothing and exits 0.
 */
export function runDirectly(moduleUrl) {
  if (!process.argv[1]) return false;
  return realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(moduleUrl));
}

/**
 * Every test file runs with its own empty home folder, so no test reads the developer's own
 * Editmamei files (a license, settings, a downloaded module) or writes into them, and no file's
 * writes reach another file. os.homedir() reads HOME, then USERPROFILE on Windows, at each call.
 *
 * The folder sits under node_modules/.cache, not the system temp folder: some tests check that a
 * path is outside the temp folder.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll } from 'vitest';

const root = resolve(
  fileURLToPath(new URL('../..', import.meta.url)),
  'node_modules',
  '.cache',
  'editmamei-test-homes'
);
mkdirSync(root, { recursive: true });
const home = mkdtempSync(join(root, 'home-'));
process.env.HOME = home;
process.env.USERPROFILE = home;

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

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
// PhotoCraft loads by itself when its CLI is installed, so a server a test boots would start the
// developer's own copy. Tests that need PhotoCraft set this or pass their own config.
process.env.EDITMAMEI_PHOTOCRAFT ??= 'off';

afterAll(() => {
  // A file still held open by a child process (Windows) leaves the folder for the next run to
  // find; it never fails the file's tests.
  try {
    rmSync(home, { recursive: true, force: true });
  } catch {
    /* left in node_modules/.cache */
  }
});

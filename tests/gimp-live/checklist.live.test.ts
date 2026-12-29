/** The checklist and its check on a real headless GIMP, through the built engine. */
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { detectGimp } from '@editmamei/backends/gimp/detect.ts';
import { designWithChecklist, editWithChecklist } from '../fixtures/checklist-live.ts';
import { CALL_TIMEOUT_MS, startEngine, type LiveEngine } from '../photocraft-live/support.ts';

const install = await detectGimp();

it('GIMP must actually be detected when EDITMAMEI_REQUIRE_GIMP=1 (checklist)', () => {
  if (process.env.EDITMAMEI_REQUIRE_GIMP !== '1') return;
  expect(install, 'EDITMAMEI_REQUIRE_GIMP=1 but detectGimp() found no install').not.toBeNull();
});

describe.skipIf(!install)('a checklist in GIMP', () => {
  let engine: LiveEngine;
  let folder: string;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'em-gimp-checklist-'));
    engine = await startEngine('gimp-checklist', {
      EDITMAMEI_EDITOR: 'gimp',
      EDITMAMEI_PHOTOCRAFT: 'off',
      // GIMP keeps its profile, and Flatpak its installs, under the real home.
      ...(process.platform === 'win32' ? { USERPROFILE: homedir() } : { HOME: homedir() }),
    });
    // GIMP starts in the background: the first document waits for it.
    const until = Date.now() + CALL_TIMEOUT_MS;
    for (;;) {
      const made = await engine.call('new_canvas', { width: 64, height: 64 });
      if (!made.isError) return;
      if (Date.now() > until) throw new Error(`GIMP did not start: ${JSON.stringify(made)}`);
      await new Promise((done) => setTimeout(done, 2_000));
    }
  }, CALL_TIMEOUT_MS + 10_000);

  afterAll(async () => {
    await engine?.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it('holds an edit to its points', () => editWithChecklist(engine, folder), CALL_TIMEOUT_MS);
  it(
    'holds a design to its words',
    () => designWithChecklist(engine, folder, false),
    CALL_TIMEOUT_MS
  );
});

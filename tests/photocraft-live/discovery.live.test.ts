/**
 * PhotoCraft is found and loaded with no settings: the engine starts with no EDITMAMEI_* value at
 * all (not even a mode), as on a fresh install, and `status` reports PhotoCraft connected with
 * every command the verbs depend on. This file only reads status and opens nothing.
 *
 * `EDITMAMEI_PC_LIVE_EXPECT_SOURCE` (CI) names how this install must be found: `install` (the
 * Windows and macOS install folders), `path`, or `appimage`, so a job that installs a .deb
 * can't pass by finding something else.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findPhotoCraftCli } from '@editmamei/backends/photocraft/detect.ts';
import { startEngine, START_TIMEOUT_MS, type LiveEngine } from './support.ts';

let engine: LiveEngine;

beforeAll(async () => {
  engine = await startEngine('discovery');
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

describe('PhotoCraft discovery', () => {
  it('finds photocraft-cli where the install put it, with no setting naming it', () => {
    const env = { ...process.env };
    delete env.EDITMAMEI_PHOTOCRAFT_CLI;
    const cli = findPhotoCraftCli({ env, homedir: engine.home });
    expect(cli, 'no PhotoCraft install was found').not.toBeNull();
    const expected = process.env.EDITMAMEI_PC_LIVE_EXPECT_SOURCE?.trim();
    if (expected) expect(cli!.source).toBe(expected);
  });

  it(
    'status reports PhotoCraft connected, with no settings and nothing missing',
    async () => {
      const r = await engine.ok('status');
      const editors = r.structuredContent?.editors as
        | Array<{ editor: string; loaded: boolean; version: string | null; degraded: string[] }>
        | undefined;
      const pc = editors?.find((e) => e.editor === 'photocraft');
      expect(pc, `status listed no PhotoCraft: ${JSON.stringify(editors)}`).toBeDefined();
      expect(pc!.loaded).toBe(true);
      expect(pc!.version).toMatch(/^photocraft \d+\.\d+/i);
      expect(pc!.degraded).toEqual([]);
    },
    START_TIMEOUT_MS
  );
});

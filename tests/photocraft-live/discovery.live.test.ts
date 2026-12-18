/**
 * PhotoCraft is found and loaded with no settings: the engine starts with no EDITMAMEI_* value at
 * all (not even a mode), as on a fresh install, and `status` reports PhotoCraft connected with
 * every command the verbs depend on. This file only reads status and opens nothing. In its default
 * mode the engine connects to an open PhotoCraft window that allows agents, so on a desktop with
 * one open, this status reads that window's session (its document count) and changes nothing.
 *
 * CI names what it installed, so a job can't pass by finding something else:
 * `EDITMAMEI_PC_LIVE_EXPECT_SOURCE` is how it must be found (`install` for the Windows and macOS
 * install folders, `path`, or `appimage`), and `EDITMAMEI_PC_LIVE_EXPECT_VERSION` its version.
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
  it('the engine loads the photocraft-cli the install put there, with no setting naming it', async () => {
    const env = { ...process.env };
    delete env.EDITMAMEI_PHOTOCRAFT_CLI;
    const cli = findPhotoCraftCli({ env, homedir: engine.home });
    expect(cli, 'no PhotoCraft install was found').not.toBeNull();
    const expected = process.env.EDITMAMEI_PC_LIVE_EXPECT_SOURCE?.trim();
    if (expected) expect(cli!.source).toBe(expected);
    // The built engine made the same choice, in its default mode.
    expect(await engine.photoCraftLoad()).toEqual({ mode: 'auto', cli: cli!.command });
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
      // CI names the release it installed, so a job can't pass against another build.
      const version = process.env.EDITMAMEI_PC_LIVE_EXPECT_VERSION?.trim();
      if (version) expect(pc!.version).toBe(`photocraft ${version}`);
      expect(pc!.degraded).toEqual([]);
    },
    START_TIMEOUT_MS
  );
});

/**
 * Text, layer names, saved selections, checkpoints and file names in every language of LANGUAGES,
 * written to real headless GIMP through the verbs and read back.
 *
 * The verbs are reached as an AI app reaches them: a client on the real `EditmameiServer`. As in
 * registry-e2e.test.ts, `homedir()` is a throwaway folder once GIMP has been found, so the
 * server's settings and logs never touch the real ones.
 */
import { vi, describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fx = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => fx.home || actual.homedir() };
});

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/server';
import { detectGimp, type GimpInstall } from '@editmamei/backends/gimp/detect.ts';
import { EditmameiServer } from '@editmamei/core/server.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { LANGUAGES } from '../fixtures/languages.ts';
import { expectedRound, languageRound, type VerbCall } from '../fixtures/language-round.ts';
import { readyGimpRegistry, LIVE_READY_TIMEOUT_MS } from './support.ts';

/** A call gives up well before its test does, so a hang is reported with the verb that hung. */
const CALL_TIMEOUT_MS = 60_000;
const ROUND_TIMEOUT_MS = 3 * CALL_TIMEOUT_MS;
const FONTS_TIMEOUT_MS = 5 * CALL_TIMEOUT_MS;

const install: GimpInstall | null = await detectGimp();
fx.home = mkdtempSync(join(tmpdir(), 'em-gimp-languages-home-'));

/** Windows can hold a file for a moment after GIMP is done with it. */
const remove = (path: string) =>
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });

afterAll(() => remove(fx.home));

it('GIMP must actually be detected when EDITMAMEI_REQUIRE_GIMP=1 (languages)', () => {
  if (process.env.EDITMAMEI_REQUIRE_GIMP !== '1') return;
  expect(install, 'EDITMAMEI_REQUIRE_GIMP=1 but detectGimp() found no install').not.toBeNull();
});

describe.skipIf(!install)('GIMP in every language', () => {
  let folder: string;
  let server: EditmameiServer;
  let client: Client;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'em-gimp-languages-'));
    server = new EditmameiServer({
      editors: {
        registerPhotoshop: false,
        registerGimp: true,
        gimpInstall: install,
        gimpDetectionTimedOut: false,
      },
    });
    const inside = server as unknown as {
      serve(wire: Transport): void;
      toolRegistry: {
        execute(name: string, args: Record<string, unknown>): Promise<ToolResult>;
      };
    };
    await readyGimpRegistry((name, args) => inside.toolRegistry.execute(name, args));
    const [near, far] = InMemoryTransport.createLinkedPair();
    inside.serve(far);
    client = new Client({ name: 'editmamei-gimp-languages', version: '0' });
    await client.connect(near);
    await loadFonts();
  }, LIVE_READY_TIMEOUT_MS + FONTS_TIMEOUT_MS);

  afterAll(async () => {
    await client?.close();
    await server?.stop();
    remove(folder);
  });

  const call: VerbCall = async (verb, args) => {
    const r = await client.callTool({ name: verb, arguments: args }, { timeout: CALL_TIMEOUT_MS });
    if (r.isError) throw new Error(`${verb} failed: ${JSON.stringify(r.content).slice(0, 800)}`);
    return (r.structuredContent ?? {}) as Record<string, unknown>;
  };

  /**
   * Draws every sample once. GIMP loads a font when it is first needed, and on a slow machine the
   * emoji font alone can outlast a call. The engine then says GIMP is still working, and the next
   * call waits for it.
   */
  async function loadFonts(): Promise<void> {
    const deadline = Date.now() + FONTS_TIMEOUT_MS - CALL_TIMEOUT_MS;
    const { document } = await call('new_canvas', { width: 900, height: 200, editor: 'gimp' });
    for (const [language, text] of Object.entries(LANGUAGES)) {
      const start = Date.now();
      let step = () => call('text', { document, op: 'create', text, at: [20, 20] });
      for (;;) {
        try {
          await step();
          break;
        } catch (e) {
          if (!/gimp_still_working/.test(String(e)) || Date.now() > deadline) throw e;
          step = () => call('inspect', { document, what: 'layers' });
        }
      }
      console.log(`[gimp fonts] ${language} drawn in ${Date.now() - start}ms`);
    }
    await call('close_photo', { document });
  }

  it.each(Object.entries(LANGUAGES))(
    '%s comes back as it was written',
    async (_language, value) => {
      const round = await languageRound(call, 'gimp', value, folder);
      expect(round).toEqual(expectedRound(value));
    },
    ROUND_TIMEOUT_MS
  );
});

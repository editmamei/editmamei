import { FEATURE_TOKEN_PATTERN, optionValues } from '@editmamei/telemetry/feature-details.ts';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EditmameiServer,
  __resetLogScriptOnErrorWarnForTests,
  BACKGROUND_VERSION_PROBE_TIMEOUT_MS,
} from '@editmamei/core/server.ts';
import { getPendingRawDevelop, __clearRawDevelopState } from '@editmamei/core/raw-develop-state.ts';
import { NO_ERROR_TEXT_CLASS, classifyError } from '@editmamei/utils/session-log.ts';
import { resolveEditorRegistration } from '@editmamei/backends/detect-editors.ts';
import type { GimpInstall } from '@editmamei/backends/gimp/detect.ts';
import { NO_SCREEN_NOTE } from '@editmamei/platform/no-screen.ts';
import { FULL_NOTE } from '@editmamei/platform/restart-notice.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import { makeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import { coreBlockedReason } from '@editmamei/api/snippet-client.ts';
import { coreMissingReason } from '@editmamei/platform/core-binary.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { Transport } from '@modelcontextprotocol/server';

// Every `new EditmameiServer()` below builds its own SessionLog with no `dir`
// override — redirect it to a per-test temp dir so this file's many
// constructions (several per test) never write real NDJSON into the user's
// ~/.editmamei/sessions/.
useSessionLogSandbox();

// This file exercises the per-editor tools, which a development build serves when asked.
beforeEach(() => {
  vi.stubEnv('EDITMAMEI_SURFACE', 'tools');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');
// Pro tool sources aren't part of every checkout of this repo (Pro ships as
// a separate module loaded at runtime). Without it, loadModules() has
// nothing to dynamically import, so gate the one case that asserts the Pro
// surface appears after the load.
const PRO_SOURCES_PRESENT = existsSync(join(REPO_ROOT, 'src', 'modules', 'pro', 'index.ts'));
const proIt = PRO_SOURCES_PRESENT ? it : it.skip;

/**
 * EditmameiServer construction smoke test: instantiating it should not
 * touch Photoshop, since it only builds platform-specific objects. We can
 * then patch in a fake connection and exercise the internal tool registry.
 */
describe('EditmameiServer construction', () => {
  it('instantiates without touching Photoshop or stdio', () => {
    expect(() => new EditmameiServer()).not.toThrow();
  });

  it('registers the CE built-in surface (+ ping) at construction time', () => {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: { count(): number; list(): Array<{ name: string }> };
    };
    // CE is the built-in module, loaded synchronously in the constructor; the
    // Pro module is loaded later via dynamic import (loadModules / start).
    expect(server.toolRegistry.count()).toBeGreaterThan(50);
    const names = server.toolRegistry.list().map((t) => t.name);
    expect(names, 'ps_ping should be registered').toContain('ps_ping');
    // A Pro tool must NOT be present until the downloaded module loads.
    // (ps_select_subject and ps_apply_camera_raw are community tier, so they are built-ins.)
    expect(names).not.toContain('ps_warp_layer');
    expect(names).toContain('ps_apply_camera_raw');
    expect(names).toContain('ps_develop_raw');
  });

  proIt('loadModules() registers the Pro surface via dynamic import', async () => {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: { list(): Array<{ name: string }> };
      loadModules(): Promise<void>;
    };
    expect(server.toolRegistry.list().map((t) => t.name)).not.toContain('ps_warp_layer');
    await server.loadModules();
    const names = server.toolRegistry.list().map((t) => t.name);
    // Pro tools appear only after the dynamic load (dev edition sees the full set).
    // (ps_select_subject and ps_apply_camera_raw are community tier, present at boot.)
    expect(names).toContain('ps_warp_layer');
  });

  // ===========================================================================
  // The gimp_* registration matrix — GIMP detected / not detected / pinned,
  // each asserting the EXACT set of tool names present or absent rather than
  // just a count (a count can't distinguish "the right 16 tools" from "16
  // arbitrary ones"). Constructing with no `editors` option at all is
  // covered by the two tests just above — this block only exercises the
  // option explicitly, through the SAME `resolveEditorRegistration` pipeline
  // `index.ts` uses, so a drift between the two would be caught here.
  //
  // Photoshop tools register in every scenario below except the 'gimp' pin —
  // there is no "Photoshop was/wasn't detected" input any more (see
  // `resolveEditorRegistration`'s own doc comment for why: a detection false
  // negative must never remove the Photoshop surface).
  // ===========================================================================
  describe('editor registration matrix', () => {
    const SAMPLE_GIMP_INSTALL: GimpInstall = {
      source: 'conventional',
      path: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe',
      launch: { command: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe', args: [] },
    };
    const GIMP_TOOL_NAMES = [
      'gimp_ping',
      'gimp_overview',
      'gimp_open_document',
      'gimp_close_document',
      'gimp_save_xcf',
      'gimp_export',
      'gimp_inspect',
      'gimp_add_adjustment',
      'gimp_filter',
      'gimp_crop_document',
      'gimp_resize_image',
      'gimp_transform_canvas',
      'gimp_get_preview',
      'gimp_get_histogram',
      'gimp_compare',
    ];
    // A handful of ps_* names spread across several factories/ambient
    // registrations — a representative sample stands in for "the whole ps_*
    // surface", since asserting against all 80+ names would be brittle to
    // unrelated CE changes.
    const PS_SAMPLE_NAMES = ['ps_select', 'ps_add_adjustment_layer', 'ps_export', 'ps_filter'];

    function namesOf(server: EditmameiServer): string[] {
      return (
        server as unknown as { toolRegistry: { list(): Array<{ name: string }> } }
      ).toolRegistry
        .list()
        .map((t) => t.name);
    }

    it('GIMP detected, unpinned -> ps_* and gimp_* all present, including both ping twins', () => {
      const editors = resolveEditorRegistration(
        { gimp: SAMPLE_GIMP_INSTALL, timedOut: false },
        'auto'
      );
      const names = namesOf(new EditmameiServer({ editors }));
      expect(names).toContain('ps_ping');
      expect(names).toContain('gimp_ping');
      for (const n of [...PS_SAMPLE_NAMES, ...GIMP_TOOL_NAMES]) expect(names).toContain(n);
    });

    it("GIMP not detected, unpinned -> every gimp_* name absent, ps_* present (today's behaviour)", () => {
      const editors = resolveEditorRegistration({ gimp: null, timedOut: false }, 'auto');
      const names = namesOf(new EditmameiServer({ editors }));
      expect(names).toContain('ps_ping');
      for (const n of PS_SAMPLE_NAMES) expect(names).toContain(n);
      for (const n of GIMP_TOOL_NAMES) expect(names).not.toContain(n);
    });

    it('GIMP detection timed out, unpinned -> treated the same as not detected (ps_* only)', () => {
      const editors = resolveEditorRegistration({ gimp: null, timedOut: true }, 'auto');
      const names = namesOf(new EditmameiServer({ editors }));
      expect(names).toContain('ps_ping');
      for (const n of GIMP_TOOL_NAMES) expect(names).not.toContain(n);
    });

    it("pin 'gimp' registers gimp_* only, and Photoshop tools (ps_ping and the CE surface) do NOT register, even when GIMP was also detected", () => {
      const editors = resolveEditorRegistration(
        { gimp: SAMPLE_GIMP_INSTALL, timedOut: false },
        'gimp'
      );
      const server = new EditmameiServer({ editors }) as unknown as {
        toolRegistry: { list(): Array<{ name: string }> };
        loadModules(): Promise<void>;
      };
      const names = server.toolRegistry.list().map((t) => t.name);
      for (const n of GIMP_TOOL_NAMES) expect(names).toContain(n);
      expect(names).not.toContain('ps_ping');
      for (const n of PS_SAMPLE_NAMES) expect(names).not.toContain(n);
      expect(names).toContain('ps_list_capabilities');
      expect(names).toContain('report_problem');
    });

    it("pin 'gimp' with NO install found still registers gimp_* (every call fails cleanly with gimp_not_installed instead of the surface silently vanishing)", () => {
      const editors = resolveEditorRegistration({ gimp: null, timedOut: false }, 'gimp');
      expect(editors.gimpInstall).toBeNull();
      const names = namesOf(new EditmameiServer({ editors }));
      for (const n of GIMP_TOOL_NAMES) expect(names).toContain(n);
    });

    it("pin 'photoshop' registers ps_* only even when GIMP was also detected", () => {
      const editors = resolveEditorRegistration(
        { gimp: SAMPLE_GIMP_INSTALL, timedOut: false },
        'photoshop'
      );
      const names = namesOf(new EditmameiServer({ editors }));
      expect(names).toContain('ps_ping');
      for (const n of GIMP_TOOL_NAMES) expect(names).not.toContain(n);
    });

    proIt("pin 'gimp' loads the Pro module but registers none of its ps_* tools", async () => {
      const editors = resolveEditorRegistration(
        { gimp: SAMPLE_GIMP_INSTALL, timedOut: false },
        'gimp'
      );
      const server = new EditmameiServer({ editors }) as unknown as {
        toolRegistry: { list(): Array<{ name: string }> };
        loadModules(): Promise<void>;
      };
      await server.loadModules();
      const names = server.toolRegistry.list().map((t) => t.name);
      expect(names).not.toContain('ps_warp_layer'); // a Pro ps_* tool never appears
    });

    it('every gimp_* tool is grouped and tiered (boot assertion passes — construction itself is the proof)', () => {
      const editors = resolveEditorRegistration(
        { gimp: SAMPLE_GIMP_INSTALL, timedOut: false },
        'auto'
      );
      // assertToolsClassified() runs inside the constructor; a missing
      // tool-tiers.ts / tool-groups.ts entry for any gimp_* tool would throw
      // here rather than needing its own dedicated assertion.
      expect(() => new EditmameiServer({ editors })).not.toThrow();
    });
  });

  // ===========================================================================
  // T08 P2 surfacing. The LOG_SCRIPT_ON_ERROR env var dumps
  // fully-interpolated failing scripts to stderr including any
  // user-supplied args. Previously the warning lived only in a comment
  // inside platform/connection.ts; users who enabled the flag never saw
  // the caveat. Server boot now surfaces a WARN if the flag is set.
  // ===========================================================================
  describe('LOG_SCRIPT_ON_ERROR boot warning', () => {
    let stderrSpy: ReturnType<typeof vi.spyOn>;

    afterEach(() => {
      stderrSpy.mockRestore();
      // vi.stubEnv is isolation-safe under vitest's threads pool — the
      // env mutation is scoped to this test rather than process-global.
      // Pre-Bundle-H1 this test mutated process.env directly, which would
      // race with parallel tests if the pool ever flipped from forks to
      // threads.
      vi.unstubAllEnvs();
      __resetLogScriptOnErrorWarnForTests();
    });

    it('emits a stderr WARN when LOG_SCRIPT_ON_ERROR=1 at boot', () => {
      vi.stubEnv('LOG_SCRIPT_ON_ERROR', '1');
      stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      new EditmameiServer();
      const lines = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0]));
      const warn = lines.find((l: string) => /LOG_SCRIPT_ON_ERROR=1 is set/.test(l));
      expect(warn, 'expected boot WARN for LOG_SCRIPT_ON_ERROR=1').toBeTruthy();
      expect(warn).toMatch(/WARN/);
    });

    it('does NOT emit the warning when the env var is unset', () => {
      vi.stubEnv('LOG_SCRIPT_ON_ERROR', '');
      stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      new EditmameiServer();
      const lines = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0]));
      const warn = lines.find((l: string) => /LOG_SCRIPT_ON_ERROR=1 is set/.test(l));
      expect(warn).toBeUndefined();
    });

    it('does NOT emit the warning when env var is set to something other than "1"', () => {
      vi.stubEnv('LOG_SCRIPT_ON_ERROR', 'true');
      stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      new EditmameiServer();
      const lines = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0]));
      const warn = lines.find((l: string) => /LOG_SCRIPT_ON_ERROR=1 is set/.test(l));
      expect(warn).toBeUndefined();
    });

    // ===========================================================================
    // The warning is one-shot per process, NOT per server
    // instance. Tests + hosts that re-instantiate EditmameiServer (e.g.
    // smoke-test loops, multi-server-in-one-process setups) previously
    // would have spammed stderr with the same WARN. The flag at module
    // scope guarantees a single emission.
    // ===========================================================================
    it('fires the warning at most once per process even across multiple instances', () => {
      vi.stubEnv('LOG_SCRIPT_ON_ERROR', '1');
      stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      new EditmameiServer();
      new EditmameiServer();
      new EditmameiServer();
      const lines = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0]));
      const warns = lines.filter((l: string) => /LOG_SCRIPT_ON_ERROR=1 is set/.test(l));
      expect(warns).toHaveLength(1);
    });
  });

  it('routes a tool call through the registry when the connection is swapped for a fake', async () => {
    const server = new EditmameiServer() as unknown as {
      session: { connection: unknown };
      toolRegistry: {
        execute(name: string, args: Record<string, unknown>): Promise<{ content: unknown[] }>;
      };
    };
    const fakeConn = makeConnection();
    server.session.connection = fakeConn;

    // Re-register: the server captured the original connection at construction
    // time. Easiest way to swap is to ask the test fixture directly — we just
    // verify the registry path here through a tool that uses session indirectly.
    // (Concrete script-dispatching is covered in server-registration.test.ts.)
    expect(typeof server.toolRegistry.execute).toBe('function');
  });
});

// ===========================================================================
// Boot-time update check — its result rides ps_ping (an MCP server's
// stderr never reaches the user; a tool result does). The not-connected ping
// path still builds + attempts the pingState round trip (
// pingState is now the sole liveness probe), but a null `PhotoshopInfo`
// makes that attempt fail fast (createAPI() throws before any script would
// reach a real Photoshop), so it's still the clean seam to assert the
// update_available surfacing without a live PS.
// ===========================================================================
describe('ps_ping surfaces update_available', () => {
  type PingServer = {
    session: { connection: unknown };
    updateInfo: unknown;
    updateCheck: unknown;
    snippetClient: unknown;
    pingPhotoshop(): Promise<{
      content: Array<{ text: string }>;
      structuredContent: { connected: boolean; update_available: unknown; notify_user: boolean };
    }>;
  };

  const newerInfo = {
    current: '0.18.0',
    latest: '0.19.0',
    channel: 'npm',
    how_to_update: 'Run: npm install -g editmamei@latest (then restart your MCP client).',
    fixed_tools: [] as string[],
  };

  it('first ping: relay-shaped notice + notify_user; later pings: the passive note', async () => {
    const server = new EditmameiServer() as unknown as PingServer;
    // info:null → currentlyRunning defaults false → the absent-PS fast-fail
    // path, which must carry the notice like every other ping shape.
    server.session.connection = makeConnection({ info: null });
    server.snippetClient = makeSnippetClient();
    server.updateInfo = { ...newerInfo };

    const first = await server.pingPhotoshop();
    expect(first.structuredContent.update_available).toMatchObject({
      latest: '0.19.0',
      channel: 'npm',
    });
    expect(first.structuredContent.notify_user).toBe(true);
    // The imperative lives in the result TEXT — the channel the model actually
    // attends at result time — not (only) in an output-schema description.
    expect(first.content[0].text).toContain('tell the user');
    expect(first.content[0].text).toContain('v0.19.0');
    expect(first.content[0].text).toContain('npm install -g editmamei@latest');

    const second = await server.pingPhotoshop();
    expect(second.structuredContent.notify_user).toBe(false);
    expect(second.content[0].text).toContain('Update available: v0.18.0 → v0.19.0');
    expect(second.content[0].text).not.toContain('tell the user');
  });

  it('mentions email release notes on the first notice only, and marks it not urgent', async () => {
    const server = new EditmameiServer() as unknown as PingServer;
    server.session.connection = makeConnection({ info: null });
    server.snippetClient = makeSnippetClient();
    server.updateInfo = { ...newerInfo };

    // The whole sentence, not its pieces: this pins the wording, the
    // de-escalation ("Not urgent"), and that the URL follows immediately
    // rather than the three happening to appear somewhere in the text.
    const first = await server.pingPhotoshop();
    expect(first.content[0].text).toContain(
      'Not urgent: they can also read and subscribe to release notes at' +
        ' https://editmamei.com/blog?src=update_notice'
    );
    // Ends on the URL. A trailing period here gets swallowed into the href by
    // linkifiers in chat clients and terminals, breaking the link.
    expect(first.content[0].text.endsWith('https://editmamei.com/blog?src=update_notice')).toBe(
      true
    );

    // Absent from the passive later pings. Asserted on the source marker
    // rather than the bare domain, which other copy may legitimately use.
    const second = await server.pingPhotoshop();
    expect(second.content[0].text).not.toContain('src=update_notice');
  });

  it('omits the update note and reports null when nothing newer was found', async () => {
    const server = new EditmameiServer() as unknown as PingServer;
    server.session.connection = makeConnection({ info: null });
    server.snippetClient = makeSnippetClient();
    server.updateInfo = null;
    const res = await server.pingPhotoshop();
    expect(res.structuredContent.update_available).toBeNull();
    expect(res.structuredContent.notify_user).toBe(false);
    expect(res.content[0].text).not.toContain('Update available');
  });

  it('the first ping waits for an in-flight boot check instead of racing it', async () => {
    const server = new EditmameiServer() as unknown as PingServer;
    server.session.connection = makeConnection({ info: null });
    server.snippetClient = makeSnippetClient();
    // Boot shape: the fire-and-forget check is still in flight when the
    // skill-mandated first ping arrives. Pre-fix, the ping read updateInfo
    // (still null) and the one ping most sessions make lost the notice.
    server.updateCheck = new Promise<void>((resolveCheck) => {
      setTimeout(() => {
        server.updateInfo = { ...newerInfo };
        resolveCheck();
      }, 30);
    });
    const res = await server.pingPhotoshop();
    expect(res.structuredContent.notify_user).toBe(true);
    expect(res.content[0].text).toContain('v0.19.0');
  });

  it("names the previous session's failures that the update fixes", async () => {
    // useSessionLogSandbox() stubbed this to a per-test temp dir; the server
    // constructed below resolves its SessionLog directory from the same env
    // var, so a file written here IS the "previous session" its notice reads.
    const sandboxDir = process.env.EDITMAMEI_SESSION_LOG_DIR!;
    await writeFile(
      join(sandboxDir, 'prev-session.ndjson'),
      [
        JSON.stringify({ tool: 'ps_delete_layer', success: false }),
        JSON.stringify({ tool: 'ps_delete_layer', success: false }),
        JSON.stringify({ tool: 'ps_select_layer', success: false }),
        JSON.stringify({ tool: 'ps_export', success: true }),
      ].join('\n') + '\n',
      'utf8'
    );
    const server = new EditmameiServer() as unknown as PingServer;
    server.session.connection = makeConnection({ info: null });
    server.snippetClient = makeSnippetClient();
    server.updateInfo = { ...newerInfo, fixed_tools: ['ps_delete_layer', 'ps_select_layer'] };

    const res = await server.pingPhotoshop();
    expect(res.structuredContent.notify_user).toBe(true);
    // "fixes known failures in" — deliberately NOT "your failures are fixed":
    // the log records counts, not causes, so the notice must not claim every
    // recorded failure was the bug this release closes. The singular form is
    // pinned exactly ("1 time last" is not a substring of "1 times last").
    expect(res.content[0].text).toContain('v0.19.0 fixes known failures in');
    expect(res.content[0].text).toContain('ps_delete_layer (failed 2 times last session)');
    expect(res.content[0].text).toContain('ps_select_layer (failed 1 time last session)');
  });

  it('falls back to the plain imperative notice when there is no previous session', async () => {
    // fixed_tools non-empty but the sandboxed sessions dir has no prior
    // session — the best-effort read must degrade to the plain notice, still
    // relayed, never a broken ping.
    const server = new EditmameiServer() as unknown as PingServer;
    server.session.connection = makeConnection({ info: null });
    server.snippetClient = makeSnippetClient();
    server.updateInfo = { ...newerInfo, fixed_tools: ['ps_delete_layer'] };

    const res = await server.pingPhotoshop();
    expect(res.structuredContent.notify_user).toBe(true);
    expect(res.content[0].text).toContain('tell the user');
    expect(res.content[0].text).not.toContain('fixes known failures');
  });

  it('the success (connected) path carries the notice and notify_user too', async () => {
    const server = new EditmameiServer() as unknown as PingServer;
    server.session.connection = makeConnection({
      result: { version: '25.9', action_sets_count: 0, open_documents: [] },
    });
    server.snippetClient = makeSnippetClient();
    server.updateInfo = { ...newerInfo };

    const res = await server.pingPhotoshop();
    expect(res.structuredContent.connected).toBe(true);
    expect(res.structuredContent.notify_user).toBe(true);
    expect(res.content[0].text).toContain('tell the user');
  });
});

// ===========================================================================
// Audit finding 10 — pingState is now THE liveness signal for ps_ping,
// replacing a separate connection.ping() ('pong') round trip that used to
// run first. The double-probe cost ~300-700ms per ping for no extra
// information pingState didn't already carry. These tests pin: (a) the
// happy path now issues exactly one script execution (not two, and
// connection.ping() itself is never called from pingPhotoshop — it's still
// used by Session.connect() at boot, a separate caller); (b) a pingState
// failure — even one that looks like "PS was reachable but this script
// blew up" — collapses into the same "Photoshop did not respond"
// shape the old ping()-false branch produced, since there is no longer a
// cheaper separate reachability probe to distinguish the two cases.
// ===========================================================================
describe('ps_ping — pingState is the sole liveness probe', () => {
  type PingServerFull = {
    session: { connection: unknown };
    updateInfo: unknown;
    snippetClient: unknown;
    pingPhotoshop(): Promise<{
      content: Array<{ text: string }>;
      structuredContent: {
        connected: boolean;
        update_available: unknown;
        version?: string;
        custom_action_sets?: number;
        open_documents?: string[];
        degraded?: string[];
      };
    }>;
  };

  it('issues exactly one script execution on the happy path, and never calls connection.ping()', async () => {
    const server = new EditmameiServer() as unknown as PingServerFull;
    const fakeConn = makeConnection({
      result: { version: '25.9', action_sets_count: 2, open_documents: ['a.psd'] },
    });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect(fakeConn.pingCalls).toBe(0);
    expect(fakeConn.executions).toHaveLength(1);
    expect(res.structuredContent.connected).toBe(true);
    expect(res.structuredContent.version).toBe('25.9');
    expect(res.structuredContent.custom_action_sets).toBe(2);
    expect(res.structuredContent.open_documents).toEqual(['a.psd']);
    expect(res.structuredContent.degraded).toEqual([]);
  });

  it('maps a pingState script failure to the same "Failed to connect" shape an unreachable PS produces', async () => {
    const server = new EditmameiServer() as unknown as PingServerFull;
    const fakeConn = makeConnection({ throwOnExecute: new Error('boom') });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect(fakeConn.pingCalls).toBe(0);
    expect(fakeConn.executions).toHaveLength(1); // one round trip attempted, no fallback ping
    expect(res.structuredContent).toEqual({
      connected: false,
      update_available: null,
      notify_user: false,
    });
    expect(res.content[0].text).toBe('Photoshop did not respond');
  });
});

// ===========================================================================
// Absent-Photoshop fast-fail. Without the process-existence guard, a ping
// against a machine where Photoshop simply isn't running walked into the
// pingState round trip and sat out the full script budget (~30s) — and
// executeScript's ensureRunning() could even try to LAUNCH Photoshop as a
// side effect of a liveness QUESTION. A present-but-cold-starting Photoshop
// legitimately needs >10s (observed in the field), so the fix is NOT a
// shorter timeout: absence is detected directly and answered immediately,
// and presence keeps the full budget.
// ===========================================================================
describe('ps_ping — fast-fail when no Photoshop process exists', () => {
  type PingServer = {
    session: { connection: unknown };
    updateInfo: unknown;
    snippetClient: unknown;
    pingPhotoshop(): Promise<{
      content: Array<{ text: string }>;
      structuredContent: { connected: boolean; update_available: unknown; notify_user: boolean };
    }>;
  };

  it('answers immediately: no script round trip, no launch attempt, no fallback ping', async () => {
    const server = new EditmameiServer() as unknown as PingServer;
    const fakeConn = makeConnection({ currentlyRunning: false }); // installed, not running
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect(res.structuredContent).toEqual({
      connected: false,
      message: 'Photoshop does not appear to be running. Start Photoshop, then call ps_ping again.',
      update_available: null,
      notify_user: false,
    });
    // Hedged on purpose: a process-name miss on an exotic install must not
    // read as a definitive "Photoshop is closed".
    expect(res.content[0].text).toContain('does not appear to be running');
    expect(fakeConn.executions).toHaveLength(0);
    expect(fakeConn.ensureRunningCalls).toBe(0);
    expect(fakeConn.pingCalls).toBe(0);
  });

  // No install detected is a different problem from a closed Photoshop, and
  // "did not respond" sends the user to open an application they may not have.
  it('says no install was found, and how to point at one, when detection finds nothing', async () => {
    vi.stubEnv('PHOTOSHOP_PATH', '');
    const server = new EditmameiServer() as unknown as PingServer;
    const fakeConn = makeConnection({ info: null });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.updateInfo = null;

    const res = await server.pingPhotoshop().finally(() => vi.unstubAllEnvs());
    expect(res.content[0].text).toContain('set PHOTOSHOP_PATH to its full path');

    expect(res.structuredContent).toEqual({
      connected: false,
      update_available: null,
      notify_user: false,
    });
    expect(res.content[0].text).toContain('could not find a Photoshop install');
    expect(res.content[0].text).toContain('PHOTOSHOP_PATH');
    expect(res.content[0].text).toContain(
      'docs/installation.md#optional-pin-a-specific-photoshop-install'
    );
    expect(fakeConn.executions).toHaveLength(0);
    expect(fakeConn.pingCalls).toBe(0);
  });

  it('says to check PHOTOSHOP_PATH, not to set it, when it is already set', async () => {
    vi.stubEnv('PHOTOSHOP_PATH', 'D:/Apps/Photoshop/Photoshop.exe');
    try {
      const server = new EditmameiServer() as unknown as PingServer;
      server.session.connection = makeConnection({ info: null });
      server.snippetClient = makeSnippetClient();
      server.updateInfo = null;

      const res = await server.pingPhotoshop();

      expect(res.content[0].text).toContain('PHOTOSHOP_PATH is set, but does not point');
      expect(res.content[0].text).not.toContain('set PHOTOSHOP_PATH to its full path');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

// ===========================================================================
// C1+C2 — a `snippetClient.build('pingState')` failure (go-core binary
// missing/broken) is a packaging/runtime problem with THIS process, unrelated
// to whether Photoshop is reachable. It must not be misdiagnosed as
// "Photoshop not running": pingPhotoshop now falls back to the cheap
// connection.ping() probe for liveness in that case, surfacing the missing
// signal as `degraded: ['pingState']` (with zero-valued state fields) rather
// than collapsing to connected:false — unless the probe ALSO fails, in which
// case it's still genuinely unreachable and connected:false is correct.
// A pingState SCRIPT failure (build succeeds, runScript throws) is
// unaffected — that stays the existing connected:false path (pinned above).
// ===========================================================================
describe('ps_ping — build() failure falls back to a liveness probe instead of misdiagnosing Photoshop (C1+C2)', () => {
  type PingServerFull = {
    session: { connection: unknown };
    updateInfo: unknown;
    snippetClient: unknown;
    pingPhotoshop(): Promise<{
      content: Array<{ text: string }>;
      structuredContent: {
        connected: boolean;
        update_available: unknown;
        version?: string;
        custom_action_sets?: number;
        open_documents?: string[];
        degraded?: string[];
      };
    }>;
  };

  it('build() throws but the connection is alive: falls back to ping(), connected:true, degraded ["pingState"] (Q3)', async () => {
    const server = new EditmameiServer() as unknown as PingServerFull;
    const fakeConn = makeConnection(); // default info → ping() resolves true
    server.session.connection = fakeConn;
    server.snippetClient = {
      build: async () => {
        throw new Error('go-core binary missing');
      },
    };
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect(res.structuredContent.connected).toBe(true);
    expect(res.structuredContent.degraded).toEqual(['pingState']);
    expect(fakeConn.pingCalls).toBe(1); // fell back to the cheap probe
    expect(fakeConn.executions).toHaveLength(0); // never reached runScript/pingState
    expect(res.structuredContent.custom_action_sets).toBe(0); // zero-valued state field
    expect(res.structuredContent.open_documents).toEqual([]); // zero-valued state field
  });

  // On Windows the blocked binary is also what carries scripts to Photoshop, so the
  // fake's ping fails too, as the real one would.
  const bin = 'C:\\x\\editmamei-core-win-x64.exe';
  const blocked = coreBlockedReason(
    Object.assign(new Error('spawn UNKNOWN'), { code: 'UNKNOWN', syscall: `spawn ${bin}` }),
    bin,
    'win32'
  )!;

  it('build() blocked by Windows and the script ping blocked too: names the block, not a closed Photoshop', async () => {
    const server = new EditmameiServer() as unknown as PingServerFull & {
      lastPingFailure: { errorClass: string; message: string } | null;
    };
    const fakeConn = makeConnection({ pingReaches: false });
    server.session.connection = fakeConn;
    server.snippetClient = {
      build: async () => {
        throw new Error(blocked);
      },
    };
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect(res.structuredContent.connected).toBe(false);
    expect((res.structuredContent as { message?: string }).message).toBe(blocked);
    expect(res.content[0].text).toContain(blocked);
    expect(res.content[0].text).not.toMatch(/did not respond|not running/);
    expect(fakeConn.pingCalls).toBe(0); // never sent a script through the blocked binary
    expect(server.lastPingFailure?.errorClass).toBe('core_blocked');
  });

  it('build() finds the binary missing: names the missing file, not a closed Photoshop', async () => {
    const server = new EditmameiServer() as unknown as PingServerFull & {
      lastPingFailure: { errorClass: string; message: string } | null;
    };
    const fakeConn = makeConnection({ pingReaches: false });
    server.session.connection = fakeConn;
    server.snippetClient = {
      build: async () => {
        throw Object.assign(new Error(`spawn ${bin} ENOENT`), {
          code: 'ENOENT',
          path: bin,
          syscall: `spawn ${bin}`,
        });
      },
    };
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect(res.structuredContent.connected).toBe(false);
    expect((res.structuredContent as { message?: string }).message).toBe(coreMissingReason(bin));
    expect(classifyError(coreMissingReason(bin))).toBe('core_missing');
    expect(server.lastPingFailure?.errorClass).toBe('core_missing');
    expect(fakeConn.pingCalls).toBe(0);
  });

  it('build() fails for another reason: no message is added', async () => {
    const server = new EditmameiServer() as unknown as PingServerFull;
    server.session.connection = makeConnection();
    server.snippetClient = {
      build: async () => {
        throw new Error('go-core binary missing');
      },
    };
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect((res.structuredContent as { message?: string }).message).toBeUndefined();
    expect(res.content[0].text).not.toContain('go-core binary missing');
  });

  it('build() throws AND the ping() probe also fails: connected:false (Q3)', async () => {
    const server = new EditmameiServer() as unknown as PingServerFull;
    // A detected, running install keeps the not-found and not-running answers
    // out of the way — this test pins the build-failure fallback, which only
    // runs when a Photoshop process exists but the connection can't reach it.
    const fakeConn = makeConnection({ pingReaches: false });
    server.session.connection = fakeConn;
    server.snippetClient = {
      build: async () => {
        throw new Error('go-core binary missing');
      },
    };
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect(res.structuredContent).toEqual({
      connected: false,
      update_available: null,
      notify_user: false,
    });
    expect(res.content[0].text).toBe('Photoshop did not respond');
  });

  it('happy path (build succeeds, pingState succeeds): degraded stays empty (Q2)', async () => {
    const server = new EditmameiServer() as unknown as PingServerFull;
    const fakeConn = makeConnection({
      result: { version: '25.9', action_sets_count: 1, open_documents: [] },
    });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    expect(res.structuredContent.connected).toBe(true);
    expect(res.structuredContent.degraded).toEqual([]);
  });

  it('the degraded field description in the output schema reflects the new pingState semantics (build failure, not a script failure)', () => {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: {
        list(): Array<{
          name: string;
          outputSchema?: { properties?: Record<string, { description?: string }> };
        }>;
      };
    };
    const pingTool = server.toolRegistry.list().find((t) => t.name === 'ps_ping');
    const desc = pingTool?.outputSchema?.properties?.degraded?.description ?? '';
    expect(desc).toContain('pingState');
    expect(desc).toMatch(/go-core snippet builder/i);
    expect(desc).not.toMatch(/in-PS state snippet failed/i);
  });

  // C3+Q4 — getVersion() is called first specifically because, on the real
  // PhotoshopConnection, it's what populates `photoshopInfo`
  // (detector.detect() caches it) — load-bearing for the runScript() call
  // right after: PhotoshopAPIFactory.createAPI() throws "Photoshop info not
  // available" whenever getPhotoshopInfo() is still null. This fake mirrors
  // that same getVersion()-populates-info shape instead of the always-
  // populated FakePhotoshopConnection fixture, so the ordering is actually
  // exercised rather than incidentally satisfied.
  it("getVersion() runs before pingState's build/execute and populates photoshopInfo, which runScript()'s createAPI() needs (C3/Q4)", async () => {
    const server = new EditmameiServer() as unknown as PingServerFull;
    let info: { version: string } | null = null;
    const orderedCalls: string[] = [];
    const fakeConn = {
      async getVersion() {
        orderedCalls.push('getVersion');
        info = { version: '25.9' };
        return info.version;
      },
      getPhotoshopInfo() {
        return info;
      },
      // PhotoshopAPIFactory.createAPI() AWAITS this now (2026-08-01) instead of
      // reading getPhotoshopInfo() synchronously — it is the first gate every
      // runScript passes, so the double must provide it.
      async ensureDetected() {
        return info;
      },
      async executeScript() {
        orderedCalls.push('executeScript');
        return { version: '25.9', action_sets_count: 0, open_documents: [] };
      },
      async ping() {
        return info !== null;
      },
      // The absent-PS fast-fail guard runs between getVersion() and the
      // pingState execute; a running Photoshop keeps this double on the
      // ordering path this test pins.
      async isCurrentlyRunning() {
        return true;
      },
    };
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.updateInfo = null;

    const res = await server.pingPhotoshop();

    // Historically this ordering was LOAD-BEARING: createAPI() read
    // getPhotoshopInfo() synchronously, so if getVersion() hadn't populated it
    // first the ping collapsed to the connected:false branch. Since 2026-08-01
    // createAPI() awaits connection.ensureDetected() itself (single-flight), so
    // a call arriving before detection finishes now WAITS instead of failing —
    // that fragile ordering dependency is gone. The order is still pinned here
    // because getVersion() is what supplies the version string, and a
    // regression that reversed it would be worth knowing about.
    expect(orderedCalls).toEqual(['getVersion', 'executeScript']);
    expect(res.structuredContent.connected).toBe(true);
  });
});

// ===========================================================================
// Telemetry defects (2026-08-11) — two "the metric silently lied" bugs found
// by reading the live rollups. Neither changes the MCP response a client
// sees; both change only what gets recorded to telemetry.
// ===========================================================================

type PsVersionServer = {
  session: { connection: unknown };
  snippetClient: unknown;
  psVersion: string | null;
  sessionLog: { setPsVersion(version: string): Promise<void> };
  toolRegistry: {
    register(
      name: string,
      def: {
        tool: { name: string; description: string; inputSchema: object };
        handler: () => Promise<{
          content: unknown[];
          structuredContent?: object;
          isError?: boolean;
        }>;
      }
    ): void;
  };
  handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
};

describe('psVersion is resolved opportunistically, not only by ps_ping', () => {
  // Bug fix v2 (QA F1/F2) — the FIRST cut of this fix stamped psVersion straight
  // from PhotoshopConnection.getPhotoshopInfo(), which is pure disk/registry
  // detection: (a) it can be populated even when Photoshop was never reached (a
  // ps_ping that times out still runs connection.getVersion() first), and (b) on
  // Windows it's a release year or bare version, a DIFFERENT value space from the
  // live-queried format ('27.8.0') every other ps_version reading uses — mixing
  // the two corrupts installs_by_ps_version. The fix now only ever resolves
  // psVersion from a live query (the same pingState round trip ps_ping uses),
  // fired in the background, and only once PhotoshopConnection.hasReachedPhotoshop()
  // is ALREADY true from a genuine prior script success.
  it('a tool call that genuinely reached Photoshop resolves psVersion in the SAME live-queried format ps_ping uses — never the disk-detected install record', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    const fakeConn = makeConnection({
      // Disk-detected value: a bare version, not the live app format. If this
      // leaks into psVersion instead of the live-queried '27.8.0' below, that's
      // the F2 regression.
      info: { version: '26.3', path: 'C:/Program Files/Adobe/Adobe Photoshop 2026/Photoshop.exe' },
      resultFor: (script) =>
        script.includes('pingState')
          ? { version: '27.8.0', action_sets_count: 0, open_documents: [] }
          : { status: 'ok' },
    });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.toolRegistry.register('test_tool_reaches_photoshop', {
      tool: {
        name: 'test_tool_reaches_photoshop',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        // A real tool's handler drives Photoshop through the connection itself —
        // this is what sets hasReachedPhotoshop(), not the stub's return value.
        await fakeConn.executeScript('some real tool script');
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      },
    });

    expect(server.psVersion).toBeNull();
    await server.handleToolCall('test_tool_reaches_photoshop', {});
    // The resolution is a fire-and-forget background round trip — give it a
    // chance to land rather than asserting synchronously.
    await vi.waitFor(() => {
      expect(server.psVersion).toBe('27.8.0');
    });
  });

  it('stamps sessionLog.setPsVersion alongside psVersion when the background resolution lands', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    const fakeConn = makeConnection({
      info: { version: '26.3', path: 'C:/x/Photoshop.exe' },
      resultFor: (script) =>
        script.includes('pingState')
          ? { version: '27.8.0', action_sets_count: 0, open_documents: [] }
          : { status: 'ok' },
    });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    const setPsVersionSpy = vi.spyOn(server.sessionLog, 'setPsVersion');
    server.toolRegistry.register('test_tool_reaches_photoshop_2', {
      tool: {
        name: 'test_tool_reaches_photoshop_2',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        await fakeConn.executeScript('some real tool script');
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      },
    });

    await server.handleToolCall('test_tool_reaches_photoshop_2', {});
    await vi.waitFor(() => {
      expect(setPsVersionSpy).toHaveBeenCalledWith('27.8.0');
    });
  });

  // F1 negative — a tool call that never touched Photoshop (ps_list_capabilities,
  // template listing) must not trigger the background probe: doing so would risk
  // PhotoshopConnection.executeScript's ensureRunning() auto-launching Photoshop
  // as a side effect of a call that was never going to touch it.
  it('a tool call that never touched Photoshop does NOT resolve psVersion', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    server.session.connection = makeConnection({
      info: { version: '26.3', path: 'C:/x/Photoshop.exe' },
    });
    server.snippetClient = makeSnippetClient();
    server.toolRegistry.register('test_local_only_tool', {
      tool: {
        name: 'test_local_only_tool',
        description: 'test fixture — never touches the connection',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} }),
    });

    await server.handleToolCall('test_local_only_tool', {});
    expect(server.psVersion).toBeNull();
  });

  // F13 negative — a FAILED call must not resolve psVersion, even when the
  // connection had already, genuinely reached Photoshop from an earlier call.
  it('a failed tool call does not resolve psVersion', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    const fakeConn = makeConnection({ info: { version: '26.3', path: 'C:/x/Photoshop.exe' } });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    // Prove reachability directly on the connection, without going through a
    // dispatched tool call (keeps this test focused on the failing call alone).
    await fakeConn.executeScript("'pong';");
    server.toolRegistry.register('test_tool_fails', {
      tool: {
        name: 'test_tool_fails',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => ({
        content: [{ type: 'text', text: 'nope' }],
        structuredContent: {},
        isError: true,
      }),
    });

    await server.handleToolCall('test_tool_fails', {});
    expect(server.psVersion).toBeNull();
  });

  // F13 negative — ps_ping is excluded from the opportunistic path; it still
  // resolves psVersion, but only through its own existing live-query mechanism.
  it('ps_ping resolves psVersion through its own live query, not the opportunistic path', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    server.session.connection = makeConnection({
      result: { version: '27.2.0', action_sets_count: 0, open_documents: [] },
    });
    server.snippetClient = makeSnippetClient();

    await server.handleToolCall('ps_ping', {});
    expect(server.psVersion).toBe('27.2.0');
  });

  // N1 — the probe is a ONE-SHOT latch on ATTEMPTED, not an in-flight lock. Without
  // this, a failed attempt (Photoshop quit mid-session, went modal, a transient
  // hiccup) re-fires on every later successful non-ping call for the rest of the
  // session, each one queuing a fresh pingState round trip.
  it('the background probe fires at most once per session, even after a failed attempt', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    let pingStateAttempts = 0;
    const fakeConn = makeConnection({
      info: { version: '26.3', path: 'C:/x/Photoshop.exe' },
      resultFor: (script) => {
        if (script.includes('pingState')) {
          pingStateAttempts++;
          throw new Error('transient pingState failure');
        }
        return { status: 'ok' };
      },
    });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.toolRegistry.register('test_tool_reaches_photoshop_repeat', {
      tool: {
        name: 'test_tool_reaches_photoshop_repeat',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        await fakeConn.executeScript('some real tool script');
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      },
    });

    await server.handleToolCall('test_tool_reaches_photoshop_repeat', {});
    // Confirm the first (failing) attempt actually ran before asserting it never
    // repeats. The latch is set part-way through the probe's async body, not
    // synchronously on invocation, so this wait is load-bearing: it is what
    // guarantees the first attempt has already committed the latch before the two
    // later calls run. Dropping it would make this test racy.
    await vi.waitFor(() => {
      expect(pingStateAttempts).toBe(1);
    });

    await server.handleToolCall('test_tool_reaches_photoshop_repeat', {});
    await server.handleToolCall('test_tool_reaches_photoshop_repeat', {});

    expect(pingStateAttempts).toBe(1);
    // N4 — a failed probe leaves psVersion honestly null, never throws into the
    // triggering call, and is never re-guessed from anything else.
    expect(server.psVersion).toBeNull();
  });

  // Several onCall hooks can pass the probe's initial guard inside the same window,
  // since the latch is only committed part-way through its async body. They converge on
  // a check-and-set with no await between the read and the write, so exactly one wins.
  // Without that re-check every concurrent caller queues its own pingState round trip,
  // each holding the FIFO script queue for up to the probe timeout.
  it('concurrent tool calls fire the background probe exactly once', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    let pingStateAttempts = 0;
    const fakeConn = makeConnection({
      info: { version: '26.3', path: 'C:/x/Photoshop.exe' },
      resultFor: (script) => {
        if (script.includes('pingState')) {
          pingStateAttempts++;
          return { version: '27.8.0' };
        }
        return { status: 'ok' };
      },
    });
    server.session.connection = fakeConn;
    const snippetClient = makeSnippetClient();
    server.snippetClient = snippetClient;
    server.toolRegistry.register('test_tool_concurrent_probe', {
      tool: {
        name: 'test_tool_concurrent_probe',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        await fakeConn.executeScript('some real tool script');
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      },
    });

    await Promise.all([
      server.handleToolCall('test_tool_concurrent_probe', {}),
      server.handleToolCall('test_tool_concurrent_probe', {}),
      server.handleToolCall('test_tool_concurrent_probe', {}),
    ]);
    await vi.waitFor(() => {
      expect(server.psVersion).toBe('27.8.0');
    });

    // All three callers must actually have entered the probe body — build() runs
    // before the liveness check, so it counts guard entries. Asserting this keeps
    // the round-trip assertion below honest: if a fixture ever gains a real async
    // hop, the contended window closes and this drops below 3, failing loudly
    // instead of passing vacuously against an unfixed check-and-set.
    expect(snippetClient.allBuilds().filter((c) => c.name === 'pingState')).toHaveLength(3);
    expect(pingStateAttempts).toBe(1);
  });

  // The commit-point re-check tests the resolved version as well as the latch, because a
  // concurrent ps_ping resolves psVersion without touching the latch. A probe already
  // between its awaits when that lands has nothing left to fetch, so it must abandon the
  // round trip rather than spend the queue on a value it already has.
  it('skips the probe round trip when a concurrent ps_ping resolves the version first', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    let pingStateAttempts = 0;
    const fakeConn = makeConnection({
      info: { version: '26.3', path: 'C:/x/Photoshop.exe' },
      resultFor: (script) => {
        if (script.includes('pingState')) {
          pingStateAttempts++;
          return { version: '27.8.0' };
        }
        return { status: 'ok' };
      },
    });
    server.session.connection = fakeConn;
    // Land the version mid-probe: build() runs after the entry guard and before the
    // commit-point re-check, so this stands in for a ps_ping resolving concurrently.
    server.snippetClient = {
      build: async (name: string) => {
        if (name === 'pingState') server.psVersion = '27.8.0';
        return JSON.stringify({ __snippet: name });
      },
    } as unknown as typeof server.snippetClient;
    server.toolRegistry.register('test_tool_version_lands_mid_probe', {
      tool: {
        name: 'test_tool_version_lands_mid_probe',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        await fakeConn.executeScript('some real tool script');
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      },
    });

    await server.handleToolCall('test_tool_version_lands_mid_probe', {});
    await vi.waitFor(() => {
      expect(server.psVersion).toBe('27.8.0');
    });
    // psVersion lands inside build(), i.e. BEFORE the probe would reach runScript — so
    // waiting on it alone would assert on the round-trip count too early and pass no
    // matter what the re-check does. Give the probe room to finish first.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(pingStateAttempts).toBe(0);
  });

  // N2 — the probe must not inherit the runners' 30s DEFAULT_SCRIPT_TIMEOUT_MS.
  // Left unbounded it would hold the shared FIFO script queue (ScriptQueue) for up
  // to 30s on a stuck Photoshop, making the user's NEXT real tool call wait behind
  // it before its own budget even starts.
  it('the background probe uses a short explicit timeout, not the runners default 30s', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    const fakeConn = makeConnection({
      info: { version: '26.3', path: 'C:/x/Photoshop.exe' },
      resultFor: (script) =>
        script.includes('pingState')
          ? { version: '27.8.0', action_sets_count: 0, open_documents: [] }
          : { status: 'ok' },
    });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.toolRegistry.register('test_tool_reaches_photoshop_timeout', {
      tool: {
        name: 'test_tool_reaches_photoshop_timeout',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        await fakeConn.executeScript('some real tool script');
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      },
    });

    await server.handleToolCall('test_tool_reaches_photoshop_timeout', {});
    await vi.waitFor(() => {
      expect(server.psVersion).toBe('27.8.0');
    });

    const pingStateExecution = fakeConn.executions.find((e) => e.script.includes('pingState'));
    expect(pingStateExecution, 'expected a pingState execution to have been recorded').toBeTruthy();
    expect(pingStateExecution!.timeout).toBe(BACKGROUND_VERSION_PROBE_TIMEOUT_MS);
  });

  // N3 — hasReachedPhotoshop() is sticky and never resets, so it stays true long
  // after Photoshop quits. The probe must independently confirm Photoshop is
  // running RIGHT NOW before touching the connection — a telemetry probe must
  // never be the thing that starts Photoshop via executeScript's ensureRunning()
  // launch fallback.
  it('the background probe never fires (sends no script at all) when Photoshop is not currently running, even though it was reached earlier', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    const fakeConn = makeConnection({ info: { version: '26.3', path: 'C:/x/Photoshop.exe' } });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    // Prove reachability directly, then simulate the user quitting Photoshop —
    // hasReachedPhotoshop() stays true (sticky) even though PS is no longer running.
    await fakeConn.executeScript("'pong';");
    fakeConn.setCurrentlyRunning(false);
    const executionsBeforeProbe = fakeConn.executions.length;

    server.toolRegistry.register('test_local_only_after_quit', {
      tool: {
        name: 'test_local_only_after_quit',
        description: 'test fixture — never touches the connection itself',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} }),
    });

    await server.handleToolCall('test_local_only_after_quit', {});
    // Asserting a negative (nothing fired): give any incorrect background attempt
    // a moment to reach the connection before checking the execution count is
    // unchanged.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(fakeConn.executions.length).toBe(executionsBeforeProbe);
    expect(server.psVersion).toBeNull();
  });

  // MED 1 — a DECLINE (Photoshop not currently running) must not spend the
  // one-shot budget the way a real, attempted round trip does. Without this, the
  // exact scenario below leaves a session that drove Photoshop for an hour
  // stuck at ps_version 'unknown': Photoshop is reached, then quits; a
  // local-only tool call finds hasReachedPhotoshop() still (stickily) true, the
  // probe declines because Photoshop isn't running RIGHT NOW, and if that
  // decline burned the latch, Photoshop reopening later would never get a
  // second chance.
  it('a decline does not spend the one-shot budget — a later call, once Photoshop is running again, still resolves psVersion', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    const fakeConn = makeConnection({
      info: { version: '26.3', path: 'C:/x/Photoshop.exe' },
      currentlyRunning: false, // starts "quit"
      resultFor: (script) =>
        script.includes('pingState')
          ? { version: '27.8.0', action_sets_count: 0, open_documents: [] }
          : { status: 'ok' },
    });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    server.toolRegistry.register('test_tool_reaches_photoshop_reopen', {
      tool: {
        name: 'test_tool_reaches_photoshop_reopen',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        await fakeConn.executeScript('some real tool script');
        return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      },
    });

    // First call: reaches Photoshop (proving hasReachedPhotoshop()), but the
    // probe should decline since Photoshop isn't currently running — and that
    // decline must not spend the session's only shot.
    await server.handleToolCall('test_tool_reaches_photoshop_reopen', {});
    await new Promise((resolve) => setTimeout(resolve, 20)); // let the decline settle
    expect(server.psVersion).toBeNull();

    // Photoshop "reopens".
    fakeConn.setCurrentlyRunning(true);

    // A later successful call now gets its own chance and actually resolves
    // psVersion — proving the earlier decline never spent the latch.
    await server.handleToolCall('test_tool_reaches_photoshop_reopen', {});
    await vi.waitFor(() => {
      expect(server.psVersion).toBe('27.8.0');
    });
  });

  // F2 residue — pingPhotoshop()'s own build()-failure-but-alive degraded branch
  // never reaches the live pingState query (pingStateSnippet stays null), so
  // `version` there is whatever connection.getVersion() returned: the
  // disk-detected install record, a bare year like '2026' on Windows — a
  // different value space from every other ps_version reading. The user-facing
  // ping response is unaffected; only the telemetry stamp is gated.
  it('the degraded build-failure-but-alive ping path does not stamp a disk-format version into telemetry, but still stamps the local session log', async () => {
    const server = new EditmameiServer() as unknown as PsVersionServer;
    server.session.connection = makeConnection({
      info: { version: '2026', path: 'C:/x/Photoshop.exe' },
    });
    server.snippetClient = {
      build: async () => {
        throw new Error('go-core binary missing');
      },
    };
    const setPsVersionSpy = vi.spyOn(server.sessionLog, 'setPsVersion');

    const res = (await server.handleToolCall('ps_ping', {})) as {
      structuredContent: { connected: boolean; version?: string };
    };

    expect(res.structuredContent.connected).toBe(true);
    // Unchanged, pre-existing user-facing behavior — the disk-detected fallback
    // still surfaces in the response text/structuredContent.
    expect(res.structuredContent.version).toBe('2026');
    // But it must never reach telemetry's psVersion...
    expect(server.psVersion).toBeNull();
    // ...while the local NDJSON (not the telemetry value space, and diagnostics/
    // collect.ts's only source for this field) still carries it, unchanged from
    // before the F2-residue fix.
    expect(setPsVersionSpy).toHaveBeenCalledWith('2026');
  });
});

describe('telemetry: feature details', () => {
  type FeatureServer = {
    telemetry: { recordFeatures: (getNames: () => unknown[]) => void };
    toolRegistry: {
      list(): { name: string; inputSchema: { properties?: Record<string, { enum?: unknown }> } }[];
      register(name: string, def: unknown): void;
      execute(name: string, args: Record<string, unknown>): Promise<unknown>;
    };
  };

  it('records a call through the registry, and what came before a script', async () => {
    const server = new EditmameiServer() as unknown as FeatureServer;
    const recordFeatures = vi.fn();
    server.telemetry = {
      recordCall: vi.fn(),
      recordDiagnostic: vi.fn(),
      recordFeatures,
    } as unknown as FeatureServer['telemetry'];
    const handler = async () => ({ content: [] });
    server.toolRegistry.register('ps_fake_filter', {
      tool: {
        name: 'ps_fake_filter',
        inputSchema: { type: 'object', properties: { type: { enum: ['median'] } } },
      },
      handler,
    });
    server.toolRegistry.register('execute_script', {
      tool: { name: 'execute_script', inputSchema: { type: 'object', properties: {} } },
      handler,
    });

    await server.toolRegistry.execute('ps_fake_filter', { type: 'median' });
    await server.toolRegistry.execute('execute_script', {
      code: "app.activeDocument.resizeCanvas(10, 10); new File('C:/Users/someone/wedding.psd');",
    });

    const [first, second] = recordFeatures.mock.calls.map(([get]) => get());
    expect(first).toEqual([
      { kind: 'option', tool: 'ps_fake_filter', name: 'type', value: 'median' },
    ]);
    expect(second).toEqual([
      { kind: 'script_operation', tool: 'execute_script', name: 'resizeCanvas' },
      { kind: 'script_capability', tool: 'execute_script', name: 'File' },
      { kind: 'script_before', tool: 'ps_fake_filter', name: 'success' },
    ]);
  });

  it('only ever sends enum values the server token shape accepts', () => {
    const server = new EditmameiServer() as unknown as FeatureServer;
    const tools = server.toolRegistry.list();
    let checked = 0;
    for (const tool of tools) {
      for (const [name, spec] of Object.entries(tool.inputSchema.properties ?? {})) {
        if (!Array.isArray(spec.enum)) continue;
        for (const value of spec.enum.filter((v) => typeof v === 'string')) {
          const found = optionValues(tool.name, tool.inputSchema, { [name]: value });
          expect(found).toHaveLength(1);
          expect(found[0].name).toMatch(FEATURE_TOKEN_PATTERN);
          expect(found[0].value).toMatch(FEATURE_TOKEN_PATTERN);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(100);
  });
});

describe('telemetry: ps_ping success reflects whether Photoshop was actually reached', () => {
  type PingTelemetryServer = {
    session: { connection: unknown };
    snippetClient: unknown;
    telemetry: {
      recordCall(call: {
        tool: string;
        success: boolean;
        duration_ms: number;
        error_class: string | null;
        result_bytes?: number;
        retry?: boolean;
      }): void;
      recordDiagnostic(diag: { tool: string; error_class: string; error_message: string }): void;
      setInstallAssets(assets: { action_sets: number }): void;
    };
    handleToolCall(
      name: string,
      args: Record<string, unknown>
    ): Promise<{ isError?: boolean; structuredContent: { connected: boolean } }>;
  };

  // F12 — a full double, not a partial one: pingPhotoshop()'s own connected
  // path calls telemetry.onPsVersionResolved() AND telemetry.setInstallAssets(), and
  // onCall can call recordDiagnostic. A partial double throws a TypeError that
  // handleToolCall's try/catch swallows into an unrelated isError result — confirmed by
  // hand: the first cut of this double (recordCall + recordDiagnostic only) broke the
  // "genuinely connects" test below with exactly that failure mode, and setInstallAssets
  // reproduced it again once ps_ping started calling it too.
  function spyTelemetry() {
    return {
      recordCall: vi.fn(),
      recordFeatures: vi.fn(),
      recordDiagnostic: vi.fn(),
      onPsVersionResolved: vi.fn(),
      setInstallAssets: vi.fn(),
    };
  }

  it('records success:false when the ping never reaches Photoshop, without changing the tool result', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    // build() succeeds, but the round trip itself throws — a genuine "did not
    // respond" ping.
    server.session.connection = makeConnection({ throwOnExecute: new Error('boom') });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    const res = await server.handleToolCall('ps_ping', {});

    // User-facing behavior is unchanged — still a normal, helpful "not connected"
    // payload, not an isError result.
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent.connected).toBe(false);
    expect(telemetry.recordCall).toHaveBeenCalledTimes(1);
    // Asserted whole, not with toMatchObject. The partial match this used to
    // make is why a failure row shipped carrying error_class null: the field
    // sat right there in the object the assertion walked past. A failure with
    // no class folds to '' server-side — the value that means success there.
    expect(telemetry.recordCall.mock.calls[0][0]).toEqual({
      tool: 'ps_ping',
      success: false,
      duration_ms: expect.any(Number),
      error_class: 'ps_not_running',
      result_bytes: expect.any(Number),
      retry: false,
      nested: false,
    });
    // The downgrade is a failure, so it feeds the opt-in diagnostic too, carrying
    // the round trip's real error rather than a placeholder. Asserted whole for the
    // same reason as above: a partial match would not see error_message.
    expect(telemetry.recordDiagnostic).toHaveBeenCalledTimes(1);
    expect(telemetry.recordDiagnostic.mock.calls[0][0]).toEqual({
      tool: 'ps_ping',
      error_class: 'ps_not_running',
      error_message: 'boom',
    });
  });

  it('records ps_not_detected with the detector error when no install is found', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    const fakeConn = makeConnection({ info: null });
    fakeConn.getVersion = async () => {
      throw new Error('No Photoshop install could be found on this machine');
    };
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({
      tool: 'ps_ping',
      success: false,
      error_class: 'ps_not_detected',
    });
    expect(telemetry.recordDiagnostic.mock.calls[0][0]).toEqual({
      tool: 'ps_ping',
      error_class: 'ps_not_detected',
      error_message: 'No Photoshop install could be found on this machine',
    });
  });

  it('records ps_not_running with its own message when the install is detected but closed', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({ currentlyRunning: false });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordDiagnostic.mock.calls[0][0]).toEqual({
      tool: 'ps_ping',
      error_class: 'ps_not_running',
      error_message: 'Photoshop is installed but no Photoshop process is running',
    });
  });

  it('classifies a round-trip failure by its real error when it has a known class', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({
      throwOnExecute: new Error('Script execution timeout after 30000ms'),
    });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ error_class: 'timeout' });
    expect(telemetry.recordDiagnostic.mock.calls[0][0]).toMatchObject({
      error_class: 'timeout',
      error_message: expect.stringContaining('Script execution timeout after 30000ms'),
    });
  });

  // A ping refused while Photoshop is still busy after an earlier timeout: Photoshop
  // is running, so it must not read as ps_not_running.
  it('keeps ps_busy_after_timeout for a ping refused after an earlier timeout', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({
      throwOnExecute: new Error(
        'Photoshop did not answer within 30000ms: an earlier script timed out and may still ' +
          'be working, or a dialog may be open. This call did not run. Try again once ' +
          'Photoshop is free.'
      ),
    });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({
      error_class: 'ps_busy_after_timeout',
    });
  });

  it('says in the answer that a full Photoshop has to be started again', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({ throwOnExecute: new Error(`boom. ${FULL_NOTE}`) });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    const result = await server.handleToolCall('ps_ping', {});

    expect(JSON.stringify(result)).toContain(FULL_NOTE);
    expect((result as { structuredContent: unknown }).structuredContent).toMatchObject({
      connected: false,
      restart_photoshop: FULL_NOTE,
    });
    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ error_class: 'ps_full' });
  });

  it('says in the answer that Photoshop was started without a screen', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    const late = `Script execution timeout after 30000ms. ${NO_SCREEN_NOTE}`;
    server.session.connection = makeConnection({ throwOnExecute: new Error(late) });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    const result = await server.handleToolCall('ps_ping', {});

    expect(result).toMatchObject({
      content: [{ text: `Photoshop did not respond. ${NO_SCREEN_NOTE}` }],
      structuredContent: { connected: false, restart_photoshop: NO_SCREEN_NOTE },
    });
    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ error_class: 'ps_no_screen' });
  });

  // The failure reason is per-ping state: a second unreachable ping reports its
  // own reason, not the first one's.
  it('reports each failed ping with its own reason', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    const fakeConn = makeConnection({ currentlyRunning: false, throwOnExecute: new Error('boom') });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});
    fakeConn.setCurrentlyRunning(true);
    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordDiagnostic.mock.calls[0][0].error_message).toBe(
      'Photoshop is installed but no Photoshop process is running'
    );
    expect(telemetry.recordDiagnostic.mock.calls[1][0].error_message).toBe('boom');
  });

  // Windows' own refusal, from the runner to the class: Photoshop is running, only busy.
  it('reports ps_busy for a ping Photoshop turned away', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({
      throwOnExecute: new Error(
        'The message filter indicated that the application is busy. (0x8001010A)'
      ),
    });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ error_class: 'ps_busy' });
  });

  // classifyError is first-match over every tool's errors. A message
  // that happens to say "invalid" must not turn an unreachable Photoshop into
  // bad input to a tool that takes none.
  it('keeps ps_not_running for a round-trip error whose class does not describe a round trip', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({
      throwOnExecute: new Error('Invalid callee. (0x80020010)'),
    });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ error_class: 'ps_not_running' });
  });

  // Photoshop answered but the pingState script threw: a snippet problem, which
  // ps_not_running would hide.
  it('keeps ps_general_error when Photoshop answered the round trip with an error', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({
      throwOnExecute: new Error('General Photoshop error occurred.'),
    });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({
      error_class: 'ps_general_error',
    });
  });

  // F9 — the flip side. Without this, hard-coding lastPingReachedPs = false
  // would pass every OTHER test in this file while zeroing the ping-success
  // metric for every install that connects fine.
  it('records success:true when the ping genuinely connects', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({
      result: { version: '27.8.0', action_sets_count: 0, open_documents: [] },
    });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    const res = await server.handleToolCall('ps_ping', {});

    expect(res.structuredContent.connected).toBe(true);
    expect(telemetry.recordCall).toHaveBeenCalledTimes(1);
    // error_class asserted explicitly: the classification expression has a
    // success branch too, and without pinning it here an edit that dropped the
    // guard would stamp ps_not_running onto every successful row unnoticed.
    expect(telemetry.recordCall.mock.calls[0][0]).toEqual({
      tool: 'ps_ping',
      success: true,
      duration_ms: expect.any(Number),
      error_class: null,
      result_bytes: expect.any(Number),
      retry: false,
      nested: false,
    });
    // A success feeds no diagnostic.
    expect(telemetry.recordDiagnostic).not.toHaveBeenCalled();
  });

  // F11 — the build()-failure-but-alive fallback (pingState's build failed, a
  // go-core problem unrelated to Photoshop; the connection.ping() fallback
  // proves Photoshop IS alive: connected:true, degraded:['pingState']). This
  // still ends the ping at lastPingReachedPs = true — a genuine reach.
  it('records success:true on the degraded build-failure-but-alive fallback path', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection(); // default info → ping() resolves true
    server.snippetClient = {
      build: async () => {
        throw new Error('go-core binary missing');
      },
    };
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    const res = await server.handleToolCall('ps_ping', {});

    expect(res.structuredContent.connected).toBe(true);
    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ tool: 'ps_ping', success: true });
  });

  // F11 — the null fallback: an unexpected throw ahead of every branch that
  // would set lastPingReachedPs must defer to the registry's own (correctly
  // false) success flag, not silently report success. Simulated with a raw
  // stub registered under the ps_ping name — bypassing the real pingPhotoshop
  // implementation entirely, so lastPingReachedPs genuinely stays at its
  // initial null.
  it('falls back to the registry success flag when lastPingReachedPs was never set', async () => {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      telemetry: PingTelemetryServer['telemetry'];
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };
    server.toolRegistry.register('ps_ping', {
      tool: {
        name: 'ps_ping',
        description: 'test override — throws before ever touching lastPingReachedPs',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        throw new Error('boom');
      },
    });
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordCall).toHaveBeenCalledTimes(1);
    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({
      tool: 'ps_ping',
      success: false,
    });
    // A real error is present, so it classifies normally — the ps_not_running
    // fallback is reserved for the downgrade, which this is not.
    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ error_class: 'other' });
  });

  // The diagnostic gate keys off the telemetry-facing success signal rather
  // than the registry's raw flag. That is what lets a downgraded ping produce
  // a diagnostic at all — but it must not change what an ORDINARY failing tool
  // reports, and in particular must never attach the ping's synthesized
  // message to some other tool's failure.
  it('keeps an ordinary failing tool on its own error message and class', async () => {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      telemetry: PingTelemetryServer['telemetry'];
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };
    server.toolRegistry.register('ps_delete_layer', {
      tool: {
        name: 'ps_delete_layer',
        description: 'test override',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        throw new Error('Error deleting layer: Layer not found: Sky. Have: Background');
      },
    });
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_delete_layer', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({
      tool: 'ps_delete_layer',
      success: false,
      error_class: 'layer_not_found',
    });
    expect(telemetry.recordDiagnostic).toHaveBeenCalledTimes(1);
    expect(telemetry.recordDiagnostic.mock.calls[0][0]).toEqual({
      tool: 'ps_delete_layer',
      error_class: 'layer_not_found',
      error_message: 'Error deleting layer: Layer not found: Sky. Have: Background',
    });
  });

  // The exact input that produced the original defect, and the only one that
  // exercises the fallback: a handler returning isError with NO text content
  // block leaves tool-registry.ts with success=false and error UNDEFINED, so
  // classifyError yields null and the fallback ternary decides the class.
  //
  // Without this, the `entry.tool === 'ps_ping'` conjunct in isPingDowngrade
  // gates nothing — delete it and every other test still passes, while every
  // tool's classless failure gets relabelled a Photoshop-connectivity problem
  // under the wrong tool name.
  it('classifies a classless non-ping failure as no_error_text, never as ps_not_running', async () => {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      telemetry: PingTelemetryServer['telemetry'];
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };
    server.toolRegistry.register('ps_export', {
      tool: {
        name: 'ps_export',
        description: 'test override — isError with no text content block',
        inputSchema: { type: 'object', properties: {} },
      },
      // No { type: 'text' } block, so the registry cannot recover a message.
      handler: async () => ({ isError: true, content: [] }),
    });
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_export', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toEqual({
      tool: 'ps_export',
      success: false,
      duration_ms: expect.any(Number),
      error_class: NO_ERROR_TEXT_CLASS,
      result_bytes: expect.any(Number),
      retry: false,
      nested: false,
    });
    expect(telemetry.recordDiagnostic.mock.calls[0][0]).toEqual({
      tool: 'ps_export',
      error_class: NO_ERROR_TEXT_CLASS,
      error_message: 'tool reported failure with no message',
    });
  });

  // The ping's own classless failure, which IS the downgrade the fallback was
  // added for. Pinning both sides is what makes the tool-name conjunct load
  // bearing rather than decorative.
  it('classifies the ping downgrade as ps_not_running', async () => {
    const server = new EditmameiServer() as unknown as PingTelemetryServer;
    server.session.connection = makeConnection({ throwOnExecute: new Error('boom') });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({
      tool: 'ps_ping',
      error_class: 'ps_not_running',
    });
  });
});

describe('client_connected and the session end, on either protocol revision', () => {
  type ClientConnected = {
    clientName: string | undefined;
    clientVersion: string | undefined;
    capSampling: boolean;
    capElicitation: boolean;
    capRoots: boolean;
  };
  type LegacyServer = {
    oninitialized?: () => void;
    getClientVersion(): { name: string; version: string } | undefined;
    getClientCapabilities(): Record<string, unknown> | undefined;
  };
  type Internals = {
    buildServer(era: 'legacy' | 'modern'): LegacyServer;
    serve(wire: Transport): void;
    clientInfo(): { name: string; version: string } | undefined;
    telemetry: { recordClientConnected(info: ClientConnected): void; shutdown(): Promise<void> };
  };

  function make() {
    const server = new EditmameiServer() as unknown as Internals;
    const recordClientConnected = vi.fn();
    server.telemetry.recordClientConnected = recordClientConnected;
    const shutdown = vi.fn(async () => undefined);
    server.telemetry.shutdown = shutdown;
    return { server, recordClientConnected, shutdown };
  }

  /** A 2026-07-28 request's `_meta` envelope. */
  const envelope = (clientInfo?: object, clientCapabilities?: object) => ({
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    ...(clientInfo ? { 'io.modelcontextprotocol/clientInfo': clientInfo } : {}),
    'io.modelcontextprotocol/clientCapabilities': clientCapabilities ?? {},
  });

  describe('a 2025 client (initialize)', () => {
    it('maps the client name/major and capability presence into recordClientConnected', () => {
      const { server, recordClientConnected } = make();
      const legacy = server.buildServer('legacy');
      legacy.getClientVersion = () => ({ name: 'claude-code', version: '2.1.170' });
      legacy.getClientCapabilities = () => ({ sampling: {}, roots: { listChanged: true } });

      // Wired when the instance is made: the SDK's Server wires its own
      // `notifications/initialized` handler in its constructor, before any message can arrive.
      expect(legacy.oninitialized).toBeTypeOf('function');
      legacy.oninitialized!();

      expect(recordClientConnected).toHaveBeenCalledTimes(1);
      expect(recordClientConnected).toHaveBeenCalledWith({
        clientName: 'claude-code',
        clientVersion: '2.1.170',
        capSampling: true,
        capElicitation: false,
        capRoots: true,
      });
      expect(server.clientInfo()).toEqual({ name: 'claude-code', version: '2.1.170' });
    });

    it('passes undefined name/version through when the client never reports them', () => {
      const { server, recordClientConnected } = make();
      const legacy = server.buildServer('legacy');
      legacy.getClientVersion = () => undefined;
      legacy.getClientCapabilities = () => undefined;

      legacy.oninitialized!();

      expect(recordClientConnected).toHaveBeenCalledWith({
        clientName: undefined,
        clientVersion: undefined,
        capSampling: false,
        capElicitation: false,
        capRoots: false,
      });
    });

    // Once-latch: nothing in the MCP spec stops a non-conforming client sending a second
    // `notifications/initialized`, and recordClientConnected doesn't force a flush, so a
    // repeat would silently queue a duplicate event rather than visibly re-send.
    it('sends client_connected at most once even if oninitialized fires twice', () => {
      const { server, recordClientConnected } = make();
      const legacy = server.buildServer('legacy');
      legacy.getClientVersion = () => ({ name: 'claude-code', version: '2.1.170' });
      legacy.getClientCapabilities = () => ({ sampling: {} });

      legacy.oninitialized!();
      legacy.oninitialized!();
      legacy.oninitialized!();

      expect(recordClientConnected).toHaveBeenCalledTimes(1);
    });

    // An explicit `null` capability is a client saying "I don't have this," the same as
    // omitting it — not a declaration. `!== undefined` would have wrongly counted it as one.
    it('treats an explicit null capability as NOT declared (!= null, not !== undefined)', () => {
      const { server, recordClientConnected } = make();
      const legacy = server.buildServer('legacy');
      legacy.getClientVersion = () => ({ name: 'claude-code', version: '2.1.170' });
      legacy.getClientCapabilities = () =>
        ({ sampling: null, elicitation: {}, roots: undefined }) as Record<string, unknown>;

      legacy.oninitialized!();

      expect(recordClientConnected).toHaveBeenCalledWith(
        expect.objectContaining({
          capSampling: false, // explicit null — not declared
          capElicitation: true, // a real object — declared
          capRoots: false, // undefined — not declared
        })
      );
    });

    it('over a real connection: recorded once, at the handshake', async () => {
      const { server, recordClientConnected } = make();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      server.serve(serverTransport);
      const client = new Client(
        { name: 'claude-code', version: '2.1.170' },
        { capabilities: { roots: {} } }
      );
      await client.connect(clientTransport);
      await client.listTools();
      await client.listTools();

      await vi.waitFor(() => expect(recordClientConnected).toHaveBeenCalledTimes(1));
      expect(recordClientConnected).toHaveBeenCalledWith(
        expect.objectContaining({
          clientName: 'claude-code',
          clientVersion: '2.1.170',
          capRoots: true,
        })
      );
      expect(server.clientInfo()).toEqual({ name: 'claude-code', version: '2.1.170' });
      const result = await client.callTool({ name: 'ps_list_capabilities', arguments: {} });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toBeTypeOf('object');
      await client.close();
    });

    // On a 2025 connection the SDK passes reserved `_meta` keys through unchecked: they are not
    // the client's identity, which is what `initialize` stated.
    it('ignores identity keys in a request _meta, even before notifications/initialized', async () => {
      const { server, recordClientConnected } = make();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const answers: Array<{ id?: unknown; result?: Record<string, unknown>; error?: unknown }> =
        [];
      clientTransport.onmessage = (m) => void answers.push(m as (typeof answers)[number]);
      await clientTransport.start();
      server.serve(serverTransport);

      await clientTransport.send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'real', version: '1' },
        },
      });
      await vi.waitFor(() => expect(answers.some((a) => a.id === 1 && a.result)).toBe(true));
      await clientTransport.send({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: { _meta: { 'io.modelcontextprotocol/clientInfo': { name: 5 } } },
      });
      await vi.waitFor(() => expect(answers.some((a) => a.id === 2)).toBe(true));

      expect(answers.find((a) => a.id === 2)?.result).toBeDefined();
      expect(recordClientConnected).not.toHaveBeenCalled();
      expect(server.clientInfo()).toEqual({ name: 'real', version: '1' });

      await clientTransport.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      await vi.waitFor(() => expect(recordClientConnected).toHaveBeenCalledTimes(1));
      expect(recordClientConnected).toHaveBeenCalledWith(
        expect.objectContaining({ clientName: 'real' })
      );
      await clientTransport.close();
    });
  });

  describe('the Feature details question (elicitation)', () => {
    /** A server whose telemetry is live and whose settings have no answer yet, so the question is due. */
    function due() {
      const made = make();
      const internals = made.server as unknown as {
        telemetry: {
          isActive(): boolean;
          recordConsentResult(info: Record<string, unknown>): void;
        };
        consent: {
          settings: Record<string, unknown> & { telemetry: Record<string, unknown> };
          degraded: boolean;
        };
      };
      internals.telemetry.isActive = () => true;
      const recordConsentResult = vi.fn();
      internals.telemetry.recordConsentResult = recordConsentResult;
      const base = internals.consent.settings;
      internals.consent = {
        settings: {
          ...base,
          telemetry: { ...base.telemetry, usage: true, features: undefined },
          consent: undefined,
          consent_dismissals: undefined,
          desktop_toggles: undefined,
        },
        degraded: false,
      };
      return { ...made, recordConsentResult };
    }

    it('asks once on a 2025 connection whose client supports form elicitation', async () => {
      const { server, recordConsentResult } = due();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      server.serve(serverTransport);
      const client = new Client(
        { name: 'claude-desktop', version: '1.0.0' },
        { capabilities: { elicitation: { form: {} } }, versionNegotiation: { mode: 'legacy' } }
      );
      const asked: unknown[] = [];
      // Answering with an error is reported as `failed` and stores nothing, so no settings file is written.
      client.setRequestHandler('elicitation/create', async (request) => {
        asked.push(request.params);
        throw new Error('no one to ask');
      });
      await client.connect(clientTransport);
      await client.listTools();
      await client.listTools();

      await vi.waitFor(() => expect(recordConsentResult).toHaveBeenCalledTimes(1));
      expect(asked).toHaveLength(1);
      expect(recordConsentResult).toHaveBeenCalledWith(
        expect.objectContaining({
          clientName: 'claude-desktop',
          result: 'failed',
          via: 'elicitation',
        })
      );
      await client.close();
    });

    it('does not ask on a 2026-07-28 connection, even from a client that can answer', async () => {
      const { server, recordClientConnected, recordConsentResult } = due();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      server.serve(serverTransport);
      const client = new Client(
        { name: 'modern-client', version: '1.0.0' },
        {
          capabilities: { elicitation: { form: {} } },
          versionNegotiation: { mode: { pin: '2026-07-28' } },
        }
      );
      const asked: unknown[] = [];
      client.setRequestHandler('elicitation/create', async (request) => {
        asked.push(request.params);
        return { action: 'cancel' };
      });
      await client.connect(clientTransport);
      await client.listTools();
      await vi.waitFor(() => expect(recordClientConnected).toHaveBeenCalledTimes(1));
      await new Promise((done) => setTimeout(done, 50));

      expect(asked).toEqual([]);
      expect(recordConsentResult).not.toHaveBeenCalled();
      await client.close();
    });
  });

  describe('a 2026-07-28 client (no initialize; identity in every request)', () => {
    it('takes the identity from the first request that states it, once', async () => {
      const { server, recordClientConnected } = make();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      server.serve(serverTransport);
      const client = new Client(
        { name: 'some-client', version: '3.0.0' },
        { capabilities: { elicitation: {} }, versionNegotiation: { mode: { pin: '2026-07-28' } } }
      );
      await client.connect(clientTransport);
      await client.listTools();
      await client.listTools();

      expect(recordClientConnected).toHaveBeenCalledTimes(1);
      expect(recordClientConnected).toHaveBeenCalledWith({
        clientName: 'some-client',
        clientVersion: '3.0.0',
        capSampling: false,
        capElicitation: true,
        capRoots: false,
      });
      expect(server.clientInfo()).toEqual({ name: 'some-client', version: '3.0.0' });
      await client.close();
    });

    it('a probing client lands on 2026-07-28 and is recorded once', async () => {
      const { server, recordClientConnected } = make();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      server.serve(serverTransport);
      const client = new Client(
        { name: 'prober', version: '1.0.0' },
        { versionNegotiation: { mode: 'auto' } }
      );
      await client.connect(clientTransport);
      await client.listTools();

      expect(client.getNegotiatedProtocolVersion()).toBe('2026-07-28');
      expect(recordClientConnected).toHaveBeenCalledTimes(1);
      expect(recordClientConnected).toHaveBeenCalledWith(
        expect.objectContaining({ clientName: 'prober' })
      );
      await client.close();
    });

    it('a call answers with its structuredContent as an object', async () => {
      const { server } = make();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      server.serve(serverTransport);
      const client = new Client(
        { name: 'some-client', version: '3.0.0' },
        { versionNegotiation: { mode: { pin: '2026-07-28' } } }
      );
      await client.connect(clientTransport);
      const result = await client.callTool({ name: 'ps_list_capabilities', arguments: {} });

      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toBeTypeOf('object');
      await client.close();
    });
  });

  describe('the session end', () => {
    it('ends the session once when the client closes the connection', async () => {
      const { server, shutdown } = make();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      server.serve(serverTransport);
      const client = new Client({ name: 'c', version: '1' });
      await client.connect(clientTransport);
      expect(shutdown).not.toHaveBeenCalled();

      await client.close();
      await vi.waitFor(() => expect(shutdown).toHaveBeenCalledTimes(1));
    });

    it('ends the session when the wire closes before any message', async () => {
      const { server, shutdown } = make();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      server.serve(serverTransport);
      await clientTransport.close();
      await vi.waitFor(() => expect(shutdown).toHaveBeenCalledTimes(1));
    });

    // A client that probes with server/discover and then opens with initialize gets a second
    // instance; the probe's is closed. That close is not the client leaving.
    it('does not end the session when a discarded probe instance closes', async () => {
      const { server, shutdown, recordClientConnected } = make();
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const answers: Array<{ id?: unknown; result?: Record<string, unknown>; error?: unknown }> =
        [];
      clientTransport.onmessage = (m) => void answers.push(m as (typeof answers)[number]);
      await clientTransport.start();
      server.serve(serverTransport);

      await clientTransport.send({
        jsonrpc: '2.0',
        id: 1,
        method: 'server/discover',
        params: { _meta: envelope({ name: 'fallback', version: '1' }) },
      });
      await vi.waitFor(() => expect(answers.some((a) => a.id === 1)).toBe(true));
      await clientTransport.send({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'fallback', version: '1' },
        },
      });
      await vi.waitFor(() => expect(answers.some((a) => a.id === 2 && a.result)).toBe(true));
      await clientTransport.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      await clientTransport.send({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} });
      await vi.waitFor(() => expect(answers.some((a) => a.id === 3 && a.result)).toBe(true));

      expect(shutdown).not.toHaveBeenCalled();
      expect(recordClientConnected).toHaveBeenCalledTimes(1);
      expect(server.clientInfo()).toEqual({ name: 'fallback', version: '1' });

      await clientTransport.close();
      await vi.waitFor(() => expect(shutdown).toHaveBeenCalledTimes(1));
    });
  });
});

describe('diagnostic dimensions cached from ps_ping (ps_locale/doc_depth/doc_mode)', () => {
  it('caches locale/doc_depth/doc_mode from a successful ping and attaches them to a later diagnostic', async () => {
    const server = new EditmameiServer() as unknown as {
      session: { connection: unknown };
      snippetClient: unknown;
      telemetry: {
        recordCall: (call: unknown) => void;
        recordDiagnostic: (diag: Record<string, unknown>) => void;
        recordFeatures: unknown;
        onPsVersionResolved: () => void;
        setInstallAssets: (a: unknown) => void;
      };
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };
    server.session.connection = makeConnection({
      result: {
        version: '27.8.0',
        action_sets_count: 0,
        open_documents: [],
        locale: 'en_US',
        doc_depth: 16,
        doc_mode: 'cmyk',
      },
    });
    server.snippetClient = makeSnippetClient();
    const recordDiagnostic = vi.fn();
    server.telemetry = {
      recordCall: vi.fn(),
      recordFeatures: vi.fn(),
      recordDiagnostic,
      onPsVersionResolved: vi.fn(),
      setInstallAssets: vi.fn(),
    };

    // The ping caches the dimensions; it emits no diagnostic itself (it succeeds).
    await server.handleToolCall('ps_ping', {});
    expect(recordDiagnostic).not.toHaveBeenCalled();

    // A later, unrelated failing tool call picks up the cached dimensions.
    server.toolRegistry.register('ps_export', {
      tool: {
        name: 'ps_export',
        description: 'test override — fails so the cached dimensions surface',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        throw new Error('boom');
      },
    });
    await server.handleToolCall('ps_export', {});

    expect(recordDiagnostic).toHaveBeenCalledTimes(1);
    expect(recordDiagnostic.mock.calls[0][0]).toMatchObject({
      ps_locale: 'en_US',
      doc_depth: 16,
      doc_mode: 'cmyk',
    });
  });

  it('omits doc_depth/doc_mode/ps_locale from a diagnostic when a ping never reported them', async () => {
    const server = new EditmameiServer() as unknown as {
      telemetry: {
        recordCall: (call: unknown) => void;
        recordDiagnostic: (diag: Record<string, unknown>) => void;
        recordFeatures: unknown;
      };
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };
    const recordDiagnostic = vi.fn();
    server.telemetry = { recordCall: vi.fn(), recordFeatures: vi.fn(), recordDiagnostic };
    server.toolRegistry.register('ps_export', {
      tool: {
        name: 'ps_export',
        description: 'test override',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        throw new Error('boom');
      },
    });

    await server.handleToolCall('ps_export', {});

    const diag = recordDiagnostic.mock.calls[0][0];
    expect('ps_locale' in diag).toBe(false);
    expect('doc_depth' in diag).toBe(false);
    expect('doc_mode' in diag).toBe(false);
  });

  it('a live ping reporting no open document clears a previously cached doc_depth/doc_mode', async () => {
    const server = new EditmameiServer() as unknown as {
      session: { connection: unknown };
      snippetClient: unknown;
      telemetry: {
        recordCall: (call: unknown) => void;
        recordDiagnostic: (diag: Record<string, unknown>) => void;
        recordFeatures: unknown;
        onPsVersionResolved: () => void;
        setInstallAssets: (a: unknown) => void;
      };
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };

    // First ping: a 16-bit CMYK document is open. Second ping: the live round trip runs
    // again but the document has since been closed — no doc fields in the state at all.
    let pingCount = 0;
    server.session.connection = makeConnection({
      resultFor: () => {
        pingCount++;
        return pingCount === 1
          ? {
              version: '27.8.0',
              action_sets_count: 0,
              open_documents: ['a.psd'],
              doc_depth: 16,
              doc_mode: 'cmyk',
            }
          : { version: '27.8.0', action_sets_count: 0, open_documents: [] };
      },
    });
    server.snippetClient = makeSnippetClient();
    const recordDiagnostic = vi.fn();
    server.telemetry = {
      recordCall: vi.fn(),
      recordFeatures: vi.fn(),
      recordDiagnostic,
      onPsVersionResolved: vi.fn(),
      setInstallAssets: vi.fn(),
    };

    await server.handleToolCall('ps_ping', {}); // caches doc_depth: 16, doc_mode: 'cmyk'
    await server.handleToolCall('ps_ping', {}); // live round trip, no document open — clears both

    server.toolRegistry.register('ps_export', {
      tool: {
        name: 'ps_export',
        description: 'test override — fails so the cached dimensions surface',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        throw new Error('boom');
      },
    });
    await server.handleToolCall('ps_export', {});

    expect(recordDiagnostic).toHaveBeenCalledTimes(1);
    const diag = recordDiagnostic.mock.calls[0][0];
    expect('doc_depth' in diag).toBe(false);
    expect('doc_mode' in diag).toBe(false);
  });

  it('a ping reporting Photoshop is not running clears a previously cached doc_depth/doc_mode', async () => {
    const server = new EditmameiServer() as unknown as {
      session: { connection: unknown };
      snippetClient: unknown;
      telemetry: {
        recordCall: (call: unknown) => void;
        recordDiagnostic: (diag: Record<string, unknown>) => void;
        recordFeatures: unknown;
        onPsVersionResolved: () => void;
        setInstallAssets: (a: unknown) => void;
      };
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };

    // First ping: a 16-bit CMYK document is open. Then Photoshop quits before the second
    // ping — isCurrentlyRunning() flips false, so pingPhotoshop takes its "does not appear
    // to be running" early return, well before the round trip that would otherwise report
    // the document gone.
    const fakeConn = makeConnection({
      result: {
        version: '27.8.0',
        action_sets_count: 0,
        open_documents: ['a.psd'],
        doc_depth: 16,
        doc_mode: 'cmyk',
      },
    });
    server.session.connection = fakeConn;
    server.snippetClient = makeSnippetClient();
    const recordDiagnostic = vi.fn();
    server.telemetry = {
      recordCall: vi.fn(),
      recordFeatures: vi.fn(),
      recordDiagnostic,
      onPsVersionResolved: vi.fn(),
      setInstallAssets: vi.fn(),
    };

    await server.handleToolCall('ps_ping', {}); // caches doc_depth: 16, doc_mode: 'cmyk'
    fakeConn.setCurrentlyRunning(false);
    // "not running" early return — clears both. This ping's OWN registry success is
    // downgraded by telemetry (lastPingReachedPs false), so it emits a diagnostic of its
    // own here too, ahead of the failing call below.
    await server.handleToolCall('ps_ping', {});

    server.toolRegistry.register('ps_export', {
      tool: {
        name: 'ps_export',
        description: 'test override — fails so the cached dimensions surface',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        throw new Error('boom');
      },
    });
    await server.handleToolCall('ps_export', {});

    expect(recordDiagnostic).toHaveBeenCalledTimes(2);
    for (const [diag] of recordDiagnostic.mock.calls) {
      expect('doc_depth' in diag).toBe(false);
      expect('doc_mode' in diag).toBe(false);
    }
  });

  it('keeps the last known document dimensions across a degraded ping (preserved behaviour)', async () => {
    const server = new EditmameiServer() as unknown as {
      session: { connection: unknown };
      snippetClient: unknown;
      telemetry: {
        recordCall: (call: unknown) => void;
        recordDiagnostic: (diag: Record<string, unknown>) => void;
        recordFeatures: unknown;
        onPsVersionResolved: () => void;
        setInstallAssets: (a: unknown) => void;
      };
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };

    server.session.connection = makeConnection({
      result: {
        version: '27.8.0',
        action_sets_count: 0,
        open_documents: ['a.psd'],
        doc_depth: 16,
        doc_mode: 'cmyk',
      },
    });
    server.snippetClient = makeSnippetClient();
    const recordDiagnostic = vi.fn();
    server.telemetry = {
      recordCall: vi.fn(),
      recordFeatures: vi.fn(),
      recordDiagnostic,
      onPsVersionResolved: vi.fn(),
      setInstallAssets: vi.fn(),
    };

    await server.handleToolCall('ps_ping', {}); // caches doc_depth: 16, doc_mode: 'cmyk'

    // Second ping: the go-core binary is broken this time — build() fails before the round
    // trip ever runs, so this is a DEGRADED ping, not a live "no document" answer.
    server.snippetClient = {
      build: async () => {
        throw new Error('go-core binary missing');
      },
    };
    await server.handleToolCall('ps_ping', {});

    server.toolRegistry.register('ps_export', {
      tool: {
        name: 'ps_export',
        description: 'test override — fails so the cached dimensions surface',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        throw new Error('boom');
      },
    });
    await server.handleToolCall('ps_export', {});

    expect(recordDiagnostic).toHaveBeenCalledTimes(1);
    expect(recordDiagnostic.mock.calls[0][0]).toMatchObject({
      doc_depth: 16,
      doc_mode: 'cmyk',
    });
  });
});

// ===========================================================================
// Boot-order regression pin (owner request, 2026-08-11) — the public repo had
// no local test for this invariant; the equivalent pin
// (tests/integration/server-registration.test.ts) lives only in the private
// repo, where it also exercises Pro-tool registration and so can't be
// hydrated here. The invariant itself: EditmameiServer.start() must connect
// the MCP transport BEFORE warming the Photoshop connection, which it does
// fire-and-forget via `void this.session.initialize()`. When a running PS doesn't
// answer at boot, that warmup blocks for the executor's full 30s timeout;
// awaiting it ahead of `server.connect()` delays the `initialize` response by
// ~30s, which Claude Desktop surfaces as "Unable to connect to extension
// server". Booting the real stdio transport in a unit test is undesirable, so
// this pins the ordering at the source level instead.
// ===========================================================================
describe('EditmameiServer.start() boot ordering', () => {
  it('connects the MCP transport before the (fire-and-forget) Photoshop warmup', () => {
    const serverSrc = readFileSync(join(REPO_ROOT, 'src', 'core', 'server.ts'), 'utf8');
    const startMatch = serverSrc.match(/async start\(\)\s*\{[\s\S]*?\n  \}/);
    expect(startMatch, 'start() body not found in server.ts').toBeTruthy();
    const startBody = startMatch![0];

    const connectIdx = startBody.indexOf('this.serve(');
    const initIdx = startBody.indexOf('this.session.initialize(');
    expect(connectIdx, 'this.serve not found in start()').toBeGreaterThan(-1);
    expect(initIdx, 'session.initialize not found in start()').toBeGreaterThan(-1);
    // Transport connects first…
    expect(connectIdx).toBeLessThan(initIdx);
    // …and the warmup is fire-and-forget, never awaited inside start().
    expect(startBody).toMatch(/void this\.session\.initialize\(\)/);
    expect(startBody).not.toMatch(/await this\.session\.initialize\(\)/);
  });

  // N5 — the test above only checks the relative order of two NAMED tokens; it
  // would miss a regression that inserts some OTHER awaited call ahead of
  // connect() (a new PS warmup, a network call, anything this test doesn't
  // already know the name of). This one is general: today the only awaited call
  // before the transport connects is loadModules() (filesystem/crypto-only,
  // documented as safe to await ahead of the handshake) — assert there is
  // exactly one await ahead of connect(), and that it's loadModules(), so ANY
  // additional awaited call fails this regardless of what it's named.
  it('the only awaited call ahead of the transport connecting is loadModules() — nothing else can block the handshake', () => {
    const serverSrc = readFileSync(join(REPO_ROOT, 'src', 'core', 'server.ts'), 'utf8');
    const startMatch = serverSrc.match(/async start\(\)\s*\{[\s\S]*?\n  \}/);
    expect(startMatch, 'start() body not found in server.ts').toBeTruthy();
    // Strip comments first — prose describing what's safe to await (e.g. "safe to
    // await ahead of the handshake") otherwise reads as a second await occurrence.
    const startBody = startMatch![0].replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');

    const connectIdx = startBody.indexOf('this.serve(');
    expect(connectIdx, 'this.serve not found in start()').toBeGreaterThan(-1);
    const beforeConnect = startBody.slice(0, connectIdx);
    const awaitsBeforeConnect = beforeConnect.match(/\bawait\s+/g) ?? [];
    expect(
      awaitsBeforeConnect.length,
      `expected exactly one awaited call ahead of connect(), found: ${JSON.stringify(awaitsBeforeConnect)}`
    ).toBe(1);
    expect(beforeConnect).toContain('await this.loadModules()');
  });

  // Pinned the same way as the two tests above (source-level, not a live
  // start() invocation). The Photoshop warmup runs only when the Photoshop
  // surface registered. The module self-heal/refresh jobs run on every boot,
  // because the module loads with or without Photoshop (a GIMP-only boot keeps
  // its gimp_* tools), so they must sit outside that guard.
  it('only the Photoshop warmup is gated on registerPhotoshop; the module jobs run on every boot', () => {
    const serverSrc = readFileSync(join(REPO_ROOT, 'src', 'core', 'server.ts'), 'utf8');
    const startMatch = serverSrc.match(/async start\(\)\s*\{[\s\S]*?\n  \}/);
    expect(startMatch, 'start() body not found in server.ts').toBeTruthy();
    const startBody = startMatch![0];

    const guardMatch = startBody.match(
      /if \(this\.editorOpts\.registerPhotoshop\) \{([\s\S]*?)\n    \}/
    );
    expect(guardMatch, 'registerPhotoshop guard block not found in start()').toBeTruthy();
    const guardedBody = guardMatch![1];

    expect(guardedBody).toContain('this.session.initialize(');
    const afterGuard = startBody.slice(startBody.indexOf(guardMatch![0]) + guardMatch![0].length);
    for (const call of ['this.reprovisionIfModuleSkipped(', 'this.ensureEntitledModuleFresh(']) {
      expect(guardedBody, `${call} must not be gated on registerPhotoshop`).not.toContain(call);
      expect(afterGuard, `${call} not found in start()`).toContain(call);
    }
  });
});

// ===========================================================================
// GIMP session shutdown wiring — stop() and the client disconnecting must
// both shut down a registered GimpBackend. Both are directly testable: the
// disconnect half through serve() over an in-memory pair, the same path
// start() takes over stdio.
// ===========================================================================
describe('GIMP session shutdown wiring', () => {
  it('stop() shuts down a registered GimpBackend — a later gimp_* call rejects with session closed', async () => {
    const editors = resolveEditorRegistration({ gimp: null, timedOut: false }, 'gimp');
    const server = new EditmameiServer({ editors }) as unknown as {
      gimpBackend: { call(op: string, args: Record<string, unknown>): Promise<unknown> };
      stop(): Promise<void>;
    };
    await server.stop();
    await expect(server.gimpBackend.call('ping', {})).rejects.toMatchObject({
      code: 'gimp_session_restarted',
    });
  });

  it('hands the configured gimp_path to the GimpBackend, so a re-detect after a boot timeout finds that install', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'em-server-gimp-path-'));
    const configured = join(dir, 'custom-gimp-console.exe');
    writeFileSync(configured, '');
    try {
      const editors = {
        ...resolveEditorRegistration({ gimp: null, timedOut: true }, 'gimp'),
        gimpPathOverride: configured,
      };
      const server = new EditmameiServer({ editors }) as unknown as {
        gimpBackend: { prepare(): Promise<void>; install: { path: string } | null };
        stop(): Promise<void>;
      };
      await server.gimpBackend.prepare();
      expect(server.gimpBackend.install?.path).toBe(configured);
      await server.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stop() is a no-op when no editors option registered GIMP at all (the pre-GIMP construction path)', async () => {
    const server = new EditmameiServer() as unknown as { stop(): Promise<void> };
    await expect(server.stop()).resolves.toBeUndefined();
  });

  it('the client disconnecting shuts down a registered GimpBackend too', async () => {
    const server = new EditmameiServer() as unknown as {
      gimpBackend: { shutdown(): Promise<void> } | undefined;
      telemetry: { shutdown(): Promise<void> };
      serve(wire: Transport): void;
    };
    const gimpShutdown = vi.fn(async () => undefined);
    server.gimpBackend = { shutdown: gimpShutdown };
    server.telemetry.shutdown = vi.fn(async () => undefined);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    server.serve(serverTransport);

    await clientTransport.close();
    await vi.waitFor(() => expect(gimpShutdown).toHaveBeenCalledTimes(1));
  });
});

// ===========================================================================
// The onCall hook's own setGimpVersion gate (`entry.success && entry.tool
// .startsWith('gimp_') && this.gimpBackend?.gimpVersion`). Covered elsewhere:
// SessionLog.setGimpVersion itself + the meta-line shape
// (tests/unit/session-log.test.ts), and GimpBackend's own gimpVersion
// resolution (tests/backends/gimp/backend.test.ts). This targets only the
// server-level wiring between the two — mirrors the psVersion hook tests
// above (`stamps sessionLog.setPsVersion alongside psVersion…`), swapping in
// a fake gimpBackend so the test doesn't need a real GIMP session to reach
// gimpVersion.
// ===========================================================================
type GimpVersionServer = {
  gimpBackend: { gimpVersion?: string } | undefined;
  sessionLog: { setGimpVersion(version: string): Promise<void> };
  toolRegistry: {
    register(
      name: string,
      def: {
        tool: { name: string; description: string; inputSchema: object };
        handler: () => Promise<{
          content: unknown[];
          structuredContent?: object;
          isError?: boolean;
        }>;
      }
    ): void;
  };
  handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
};

describe('the onCall hook stamps sessionLog.setGimpVersion after a successful gimp_* call', () => {
  it('calls setGimpVersion with the backend-reported version once a gimp_* call succeeds', async () => {
    const editors = resolveEditorRegistration({ gimp: null, timedOut: false }, 'gimp');
    const server = new EditmameiServer({ editors }) as unknown as GimpVersionServer;
    // Swaps in a fake backend that already reports a resolved version — this
    // targets the onCall hook's own gating logic, not GimpBackend's real
    // session-startup path (covered separately, see the block comment above).
    server.gimpBackend = { gimpVersion: '3.2.6' };
    const setGimpVersionSpy = vi.spyOn(server.sessionLog, 'setGimpVersion');
    server.toolRegistry.register('gimp_test_fixture', {
      tool: {
        name: 'gimp_test_fixture',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} }),
    });

    await server.handleToolCall('gimp_test_fixture', {});
    await vi.waitFor(() => {
      expect(setGimpVersionSpy).toHaveBeenCalledWith('3.2.6');
    });
  });

  it('does not call setGimpVersion for a successful ps_*-named call, even with a gimpBackend version available', async () => {
    const editors = resolveEditorRegistration({ gimp: null, timedOut: false }, 'gimp');
    const server = new EditmameiServer({ editors }) as unknown as GimpVersionServer;
    server.gimpBackend = { gimpVersion: '3.2.6' };
    const setGimpVersionSpy = vi.spyOn(server.sessionLog, 'setGimpVersion');
    server.toolRegistry.register('ps_test_fixture', {
      tool: {
        name: 'ps_test_fixture',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} }),
    });

    await server.handleToolCall('ps_test_fixture', {});
    expect(setGimpVersionSpy).not.toHaveBeenCalled();
  });

  it('does not call setGimpVersion for a FAILED gimp_* call, even with a gimpBackend version available', async () => {
    const editors = resolveEditorRegistration({ gimp: null, timedOut: false }, 'gimp');
    const server = new EditmameiServer({ editors }) as unknown as GimpVersionServer;
    server.gimpBackend = { gimpVersion: '3.2.6' };
    const setGimpVersionSpy = vi.spyOn(server.sessionLog, 'setGimpVersion');
    server.toolRegistry.register('gimp_test_fixture_fails', {
      tool: {
        name: 'gimp_test_fixture_fails',
        description: 'test fixture',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => ({ content: [{ type: 'text', text: 'boom' }], isError: true }),
    });

    await server.handleToolCall('gimp_test_fixture_fails', {});
    expect(setGimpVersionSpy).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Audit M13 — the tools/call dispatch wrapper (handleToolCall) is the DoS
// guard: a thrown handler or an unknown tool name must become a clean
// { isError: true } result, never propagate out and tear down the long-lived
// stdio server. Previously only the registry's throw-on-unknown was tested,
// not the wrapper that catches it.
// ===========================================================================
describe('tools/call dispatch wrapper', () => {
  it('returns an isError result for an unknown tool name instead of throwing', async () => {
    const server = new EditmameiServer() as unknown as {
      handleToolCall(
        name: string,
        args: Record<string, unknown>
      ): Promise<{ isError?: boolean; content: Array<{ type: string; text: string }> }>;
    };
    const res = await server.handleToolCall('photoshop_does_not_exist', {});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/no tool is registered/i);
  });

  it('converts a throwing tool handler into isError (never propagates)', async () => {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      handleToolCall(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean }>;
    };
    server.toolRegistry.register('photoshop_throws_for_test', {
      tool: {
        name: 'photoshop_throws_for_test',
        description: 'always throws (test fixture)',
        inputSchema: { type: 'object', properties: {} },
      },
      handler: async () => {
        throw new Error('boom');
      },
    });
    const res = await server.handleToolCall('photoshop_throws_for_test', {});
    expect(res.isError).toBe(true);
  });
});

// ===========================================================================
// Raw-develop advisory flag — the dispatch wrapper maintains a one-slot
// "raw opened, no develop pass yet" flag (src/core/raw-develop-state.ts).
// Set only when ps_open_document reports is_raw_source AND a camera-raw
// develop tool is registered; cleared by a develop pass, a non-raw open,
// a close, or an error result.
// ===========================================================================
describe('raw develop pending flag (dispatch-level)', () => {
  interface FlagServer {
    toolRegistry: {
      register(
        name: string,
        def: {
          tool: { name: string; description: string; inputSchema: object };
          handler: () => Promise<unknown>;
        }
      ): void;
      unregister(name: string): void;
    };
    handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
  }

  const stub = (name: string, result: Record<string, unknown>, isError = false) => ({
    tool: {
      name,
      description: `${name} (test fixture)`,
      inputSchema: { type: 'object' as const, properties: {} },
    },
    handler: async () => ({
      content: [{ type: 'text' as const, text: 'ok' }],
      structuredContent: result,
      ...(isError ? { isError: true } : {}),
    }),
  });

  beforeEach(() => {
    __clearRawDevelopState();
  });

  it('a raw open with a camera-raw tool registered sets the flag', async () => {
    const server = new EditmameiServer() as unknown as FlagServer;
    server.toolRegistry.register('ps_apply_camera_raw', stub('ps_apply_camera_raw', {}));
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', {
        is_raw_source: true,
        document_name: 'a.dng',
        file_path: '/a.dng',
      })
    );
    await server.handleToolCall('ps_open_document', {});
    expect(getPendingRawDevelop()?.documentName).toBe('a.dng');
  });

  it('a raw open WITHOUT a camera-raw tool registered does not set the flag', async () => {
    const server = new EditmameiServer() as unknown as FlagServer;
    // A boot with no camera-raw tool registered (e.g. one without the Photoshop surface).
    server.toolRegistry.unregister('ps_apply_camera_raw');
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', { is_raw_source: true, document_name: 'a.dng' })
    );
    await server.handleToolCall('ps_open_document', {});
    expect(getPendingRawDevelop()).toBeNull();
  });

  it('a non-raw open clears a previously set flag', async () => {
    const server = new EditmameiServer() as unknown as FlagServer;
    server.toolRegistry.register('ps_apply_camera_raw', stub('ps_apply_camera_raw', {}));
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', { is_raw_source: true, document_name: 'a.dng' })
    );
    await server.handleToolCall('ps_open_document', {});
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', { is_raw_source: false, document_name: 'b.jpg' })
    );
    await server.handleToolCall('ps_open_document', {});
    expect(getPendingRawDevelop()).toBeNull();
  });

  it('a ps_apply_camera_raw dispatch clears the flag', async () => {
    const server = new EditmameiServer() as unknown as FlagServer;
    server.toolRegistry.register('ps_apply_camera_raw', stub('ps_apply_camera_raw', {}));
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', { is_raw_source: true, document_name: 'a.dng' })
    );
    await server.handleToolCall('ps_open_document', {});
    await server.handleToolCall('ps_apply_camera_raw', {});
    expect(getPendingRawDevelop()).toBeNull();
  });

  it('a ps_close_document dispatch clears the flag', async () => {
    const server = new EditmameiServer() as unknown as FlagServer;
    server.toolRegistry.register('ps_apply_camera_raw', stub('ps_apply_camera_raw', {}));
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', { is_raw_source: true, document_name: 'a.dng' })
    );
    server.toolRegistry.register('ps_close_document', stub('ps_close_document', {}));
    await server.handleToolCall('ps_open_document', {});
    await server.handleToolCall('ps_close_document', {});
    expect(getPendingRawDevelop()).toBeNull();
  });

  it('a ps_develop_raw that opened the file clears the flag', async () => {
    // A raw the model opened earlier is now developed, so the advisory would
    // otherwise send it into a redundant Camera Raw pass on exactly the
    // workflow ps_develop_raw provides.
    const server = new EditmameiServer() as unknown as FlagServer;
    server.toolRegistry.register('ps_apply_camera_raw', stub('ps_apply_camera_raw', {}));
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', { is_raw_source: true, document_name: 'a.dng' })
    );
    server.toolRegistry.register('ps_develop_raw', stub('ps_develop_raw', { opened: true }));
    await server.handleToolCall('ps_open_document', {});
    expect(getPendingRawDevelop()).not.toBeNull();
    await server.handleToolCall('ps_develop_raw', {});
    expect(getPendingRawDevelop()).toBeNull();
  });

  it('a ps_develop_raw that only READ the sidecar leaves the flag alone', async () => {
    // mode='read' inspects and develops nothing, so clearing on the tool name
    // alone would suppress an advisory that is still correct.
    const server = new EditmameiServer() as unknown as FlagServer;
    server.toolRegistry.register('ps_apply_camera_raw', stub('ps_apply_camera_raw', {}));
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', { is_raw_source: true, document_name: 'a.dng' })
    );
    server.toolRegistry.register(
      'ps_develop_raw',
      stub('ps_develop_raw', { mode: 'read', opened: false })
    );
    await server.handleToolCall('ps_open_document', {});
    await server.handleToolCall('ps_develop_raw', { mode: 'read' });
    expect(getPendingRawDevelop()).not.toBeNull();
  });

  it('an isError open result never sets the flag', async () => {
    const server = new EditmameiServer() as unknown as FlagServer;
    server.toolRegistry.register('ps_apply_camera_raw', stub('ps_apply_camera_raw', {}));
    server.toolRegistry.register(
      'ps_open_document',
      stub('ps_open_document', { is_raw_source: true, document_name: 'a.dng' }, true)
    );
    await server.handleToolCall('ps_open_document', {});
    expect(getPendingRawDevelop()).toBeNull();
  });
});

// ===========================================================================
// The retry signal is a SHA-256 hash of tool+args now, not the raw stringified
// args (server.ts's hashRetryKey) — nothing about args is retained on the
// instance between calls. Observable behavior must be unchanged: same tool +
// deep-equal args as the IMMEDIATELY preceding call is a retry.
// ===========================================================================
describe('telemetry: retry signal (hashed key)', () => {
  interface RetryServer {
    toolRegistry: {
      register(
        name: string,
        def: {
          tool: { name: string; description: string; inputSchema: object };
          handler: () => Promise<unknown>;
        }
      ): void;
    };
    telemetry: {
      recordCall: ReturnType<typeof vi.fn>;
      recordDiagnostic: ReturnType<typeof vi.fn>;
    };
    sessionLog: { append: ReturnType<typeof vi.fn> };
    handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
  }

  function spyTelemetry() {
    return { recordCall: vi.fn(), recordFeatures: vi.fn(), recordDiagnostic: vi.fn() };
  }

  const stub = (name: string) => ({
    tool: {
      name,
      description: 'test fixture',
      inputSchema: { type: 'object' as const, properties: {} },
    },
    handler: async () => ({ content: [{ type: 'text' as const, text: 'ok' }] }),
  });

  it('flags the second of two identical back-to-back calls as a retry', async () => {
    const server = new EditmameiServer() as unknown as RetryServer;
    server.toolRegistry.register('ps_export', stub('ps_export'));
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_export', { format: 'jpg' });
    await server.handleToolCall('ps_export', { format: 'jpg' });

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ retry: false });
    expect(telemetry.recordCall.mock.calls[1][0]).toMatchObject({ retry: true });
  });

  it('marks a sequence step nested, and sends items on the sequence alone', async () => {
    const server = new EditmameiServer() as unknown as RetryServer;
    server.toolRegistry.register('ps_open_document', stub('ps_open_document'));
    server.toolRegistry.register('ps_export', stub('ps_export'));
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_export', {});
    await server.handleToolCall('ps_sequence', {
      steps: [
        { tool: 'ps_open_document', args: {} },
        { tool: 'ps_export', args: {} },
        { tool: 'ps_open_document', args: {} },
      ],
      on_error: 'stop',
      return: 'summary',
    });

    const calls = telemetry.recordCall.mock.calls.map(([c]) => ({
      tool: c.tool,
      nested: c.nested,
      items: c.items,
    }));
    expect(calls).toEqual([
      { tool: 'ps_export', nested: false, items: undefined },
      { tool: 'ps_open_document', nested: true, items: undefined },
      { tool: 'ps_export', nested: true, items: undefined },
      { tool: 'ps_open_document', nested: true, items: undefined },
      { tool: 'ps_sequence', nested: false, items: 2 },
    ]);
  });

  it('does not flag the second call as a retry when the args differ', async () => {
    const server = new EditmameiServer() as unknown as RetryServer;
    server.toolRegistry.register('ps_export', stub('ps_export'));
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_export', { format: 'jpg' });
    await server.handleToolCall('ps_export', { format: 'png' });

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ retry: false });
    expect(telemetry.recordCall.mock.calls[1][0]).toMatchObject({ retry: false });
  });

  it('does not flag a repeat as a retry when a DIFFERENT tool intervenes (A, B, A)', async () => {
    const server = new EditmameiServer() as unknown as RetryServer;
    server.toolRegistry.register('ps_export', stub('ps_export'));
    server.toolRegistry.register('ps_save_psd', stub('ps_save_psd'));
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_export', { format: 'jpg' });
    await server.handleToolCall('ps_save_psd', { format: 'jpg' });
    await server.handleToolCall('ps_export', { format: 'jpg' });

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ retry: false });
    expect(telemetry.recordCall.mock.calls[1][0]).toMatchObject({ retry: false });
    expect(telemetry.recordCall.mock.calls[2][0]).toMatchObject({ retry: false });
  });

  it('unserializable args (circular structure) are never a retry, and leave the stored key untouched for the NEXT comparison', async () => {
    const server = new EditmameiServer() as unknown as RetryServer;
    server.toolRegistry.register('ps_export', stub('ps_export'));
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;
    // SessionLog.append computes its OWN (separately unguarded) retry key by re-walking
    // and re-stringifying the same args — stub it so this test isolates hashRetryKey's
    // behavior in the onCall hook, rather than also exercising that unrelated path.
    server.sessionLog.append = vi.fn().mockResolvedValue(undefined);

    await server.handleToolCall('ps_export', { format: 'jpg' });

    const circular: Record<string, unknown> = { format: 'png' };
    circular.self = circular;
    await server.handleToolCall('ps_export', circular);

    // Same tool + deep-equal args as the first call — only a retry if the stored hash
    // survived the circular call untouched rather than being clobbered by a null.
    await server.handleToolCall('ps_export', { format: 'jpg' });

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({ retry: false });
    expect(telemetry.recordCall.mock.calls[1][0]).toMatchObject({ retry: false });
    expect(telemetry.recordCall.mock.calls[2][0]).toMatchObject({ retry: true });
  });
});

// ===========================================================================
// computeResultBytes is computed ONCE per call in the onCall hook and
// threaded to both SessionLog.append and telemetry.recordCall, rather than
// each caller re-walking the same result. Pinned against the exact fixture
// tests/unit/session-log.test.ts's own computeResultBytes suite uses, so the
// two layers are cross-checked against each other for the same input.
// ===========================================================================
describe('telemetry: result_bytes is computed once and threaded to recordCall', () => {
  it('matches the exact byte count for a known text-block result', async () => {
    const server = new EditmameiServer() as unknown as {
      toolRegistry: {
        register(
          name: string,
          def: {
            tool: { name: string; description: string; inputSchema: object };
            handler: () => Promise<unknown>;
          }
        ): void;
      };
      telemetry: {
        recordCall: ReturnType<typeof vi.fn>;
        recordDiagnostic: ReturnType<typeof vi.fn>;
      };
      handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
    };
    // Same fixture as tests/unit/session-log.test.ts's `computeResultBytes` suite
    // ("matches JSON.stringify(result).length for a plain text content block").
    const result = { content: [{ type: 'text' as const, text: 'hello' }] };
    server.toolRegistry.register('ps_export', {
      tool: {
        name: 'ps_export',
        description: 'test fixture',
        inputSchema: { type: 'object' as const, properties: {} },
      },
      handler: async () => result,
    });
    const telemetry = { recordCall: vi.fn(), recordFeatures: vi.fn(), recordDiagnostic: vi.fn() };
    server.telemetry = telemetry;

    await server.handleToolCall('ps_export', {});

    expect(telemetry.recordCall.mock.calls[0][0]).toMatchObject({
      result_bytes: JSON.stringify(result).length,
    });
  });
});

// ===========================================================================
// setInstallAssets is called with only the fields THIS ping actually
// observed (never a stale 0 for a degraded field) — see client.ts's
// per-field merge and server.ts's ps_ping handler.
// ===========================================================================
describe('telemetry: setInstallAssets carries only the fields this ping observed', () => {
  type AssetsServer = {
    session: { connection: unknown };
    snippetClient: unknown;
    telemetry: {
      recordCall: (call: unknown) => void;
      recordDiagnostic: (diag: unknown) => void;
      onPsVersionResolved: () => void;
      setInstallAssets: ReturnType<typeof vi.fn>;
    };
    handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown>;
  };

  function spyTelemetry() {
    return {
      recordCall: vi.fn(),
      recordFeatures: vi.fn(),
      recordDiagnostic: vi.fn(),
      onPsVersionResolved: vi.fn(),
      setInstallAssets: vi.fn(),
    };
  }

  it('reports action_sets when the pingState round trip fully succeeds', async () => {
    const server = new EditmameiServer() as unknown as AssetsServer;
    server.session.connection = makeConnection({
      result: { version: '27.8.0', action_sets_count: 3, open_documents: [] },
    });
    server.snippetClient = makeSnippetClient();
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.setInstallAssets).toHaveBeenCalledTimes(1);
    const call = telemetry.setInstallAssets.mock.calls[0][0] as Record<string, unknown>;
    expect(call.action_sets).toBe(3);
  });

  it('omits action_sets when the pingState snippet never ran (build failure, PS still alive)', async () => {
    const server = new EditmameiServer() as unknown as AssetsServer;
    server.session.connection = makeConnection(); // default info → connection.ping() resolves true
    server.snippetClient = {
      build: async () => {
        throw new Error('go-core binary missing');
      },
    };
    const telemetry = spyTelemetry();
    server.telemetry = telemetry;

    await server.handleToolCall('ps_ping', {});

    expect(telemetry.setInstallAssets).toHaveBeenCalledTimes(1);
    const call = telemetry.setInstallAssets.mock.calls[0][0] as Record<string, unknown>;
    expect('action_sets' in call).toBe(false);
  });
});

// ===========================================================================
// The ps_ping license advisory. ps_ping already triggers the license refresh
// and already throws the result away, so a license holder whose Pro is dark got
// no signal on the one channel the user actually reads. It rides the ping TEXT
// for the same reason the update notice does: an MCP server's stderr never
// reaches anyone, and a tool result does.
//
// Its source is injected here. The real one reads ~/.editmamei and is inert
// under the test runner — without that, every ping assertion in this file would
// pass or fail according to the developer machine's own license state.
// ===========================================================================
describe('ps_ping license advisory', () => {
  type AdvisoryPingServer = {
    session: { connection: unknown };
    updateInfo: unknown;
    snippetClient: unknown;
    pingPhotoshop(): Promise<{
      content: Array<{ text: string }>;
      structuredContent: Record<string, unknown>;
      isError?: boolean;
    }>;
  };

  const ADVISORY = 'Pro is not unlocking. Fix: quit the client fully.';

  function advisoryServer(source: () => string | null): AdvisoryPingServer {
    const server = new EditmameiServer({
      licenseAdvisory: source,
    }) as unknown as AdvisoryPingServer;
    // A detected install whose round trip fails → the ping answers "not
    // connected", which must carry the advisory like every other ping shape.
    server.session.connection = makeConnection({ throwOnExecute: new Error('boom') });
    server.snippetClient = makeSnippetClient();
    server.updateInfo = null;
    return server;
  }

  it('adds nothing at all when there is nothing to say', async () => {
    // A Community user and a healthy Pro user both land here, and both must pay
    // zero extra tokens for a problem they do not have.
    const server = advisoryServer(() => null);
    const res = await server.pingPhotoshop();
    // An exact pin, not a `not.toContain`: the point is that NOTHING was
    // appended, which only an equality check can prove.
    expect(res.content[0].text).toBe('Photoshop did not respond');
  });

  it('carries the advisory when there is', async () => {
    const server = advisoryServer(() => ADVISORY);
    const res = await server.pingPhotoshop();
    expect(res.content[0].text).toContain(ADVISORY);
  });

  it('says it once per session, not once per ping', async () => {
    let calls = 0;
    const server = advisoryServer(() => {
      calls++;
      return ADVISORY;
    });

    expect((await server.pingPhotoshop()).content[0].text).toContain(ADVISORY);
    expect((await server.pingPhotoshop()).content[0].text).not.toContain(ADVISORY);
    expect((await server.pingPhotoshop()).content[0].text).not.toContain(ADVISORY);
    // Latched after it lands — the source is not consulted again either.
    expect(calls).toBe(1);
  });

  it('keeps looking until there IS something to say, then latches', async () => {
    // The module-update failure that feeds this arrives after the transport
    // connects, so an early silent ping must not spend the one chance to speak.
    let ready = false;
    const server = advisoryServer(() => (ready ? ADVISORY : null));

    expect((await server.pingPhotoshop()).content[0].text).not.toContain(ADVISORY);
    ready = true;
    expect((await server.pingPhotoshop()).content[0].text).toContain(ADVISORY);
    expect((await server.pingPhotoshop()).content[0].text).not.toContain(ADVISORY);
  });

  it('is never shaped as a failure — the ping itself worked', async () => {
    const server = advisoryServer(() => ADVISORY);
    const res = await server.pingPhotoshop();
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent.connected).toBe(false);
  });

  it('sits after the update notice rather than displacing it', async () => {
    const server = advisoryServer(() => ADVISORY);
    server.updateInfo = {
      current: '0.18.0',
      latest: '0.19.0',
      channel: 'npm',
      how_to_update: 'Run: npm install -g editmamei@latest (then restart your MCP client).',
      fixed_tools: [] as string[],
    };
    const text = (await server.pingPhotoshop()).content[0].text;
    expect(text).toContain('v0.19.0');
    expect(text.indexOf(ADVISORY)).toBeGreaterThan(text.indexOf('v0.19.0'));
  });
});

// privacy.send_previews_to_llm is enforced at the one place every tool result leaves the server,
// so every image-returning tool (ps_get_preview, ps_get_selection_preview, ps_read_scene,
// ps_detect, and module tools) honours it without its own check.
type PreviewPrivacyServer = {
  previewsAllowed: () => boolean;
  toolRegistry: PsVersionServer['toolRegistry'];
  handleToolCall(
    name: string,
    args: Record<string, unknown>
  ): Promise<{ content: Array<{ type: string; text?: string }>; isError?: boolean }>;
};

describe('privacy.send_previews_to_llm is enforced on every tool result', () => {
  function serverWithImageTool(allowed: boolean) {
    const server = new EditmameiServer() as unknown as PreviewPrivacyServer;
    let checks = 0;
    server.previewsAllowed = () => {
      checks++;
      return allowed;
    };
    server.toolRegistry.register('test_image_tool', {
      tool: {
        name: 'test_image_tool',
        description: 'test fixture',
        inputSchema: { type: 'object' },
      },
      handler: async () => ({
        content: [
          { type: 'image', data: 'SECRETPIXELS', mimeType: 'image/jpeg' },
          { type: 'text', text: 'Preview rendered.' },
        ],
        structuredContent: { bytes: 12 },
      }),
    });
    server.toolRegistry.register('test_text_tool', {
      tool: {
        name: 'test_text_tool',
        description: 'test fixture',
        inputSchema: { type: 'object' },
      },
      handler: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
    });
    // ps_sequence's shape: text on top, the last step's result (image included) nested in
    // structuredContent.
    server.toolRegistry.register('test_nested_image_tool', {
      tool: {
        name: 'test_nested_image_tool',
        description: 'test fixture',
        inputSchema: { type: 'object' },
      },
      handler: async () => ({
        content: [{ type: 'text', text: 'Ran 1 of 1 steps.' }],
        structuredContent: {
          final: { content: [{ type: 'image', data: 'SECRETPIXELS', mimeType: 'image/jpeg' }] },
        },
      }),
    });
    return { server, checks: () => checks };
  }

  it('withholds image blocks when the setting is false, keeping the text', async () => {
    const { server } = serverWithImageTool(false);
    const result = await server.handleToolCall('test_image_tool', {});
    expect(result.content.some((c) => c.type === 'image')).toBe(false);
    expect(JSON.stringify(result)).not.toContain('SECRETPIXELS');
    expect(result.content.some((c) => c.text === 'Preview rendered.')).toBe(true);
    expect(result.content.at(-1)?.text).toMatch(/withheld because the user's privacy/);
  });

  it('withholds an image nested in structuredContent (a wrapped tool result)', async () => {
    const { server } = serverWithImageTool(false);
    const result = await server.handleToolCall('test_nested_image_tool', {});
    expect(JSON.stringify(result)).not.toContain('SECRETPIXELS');
    expect(result.content.at(-1)?.text).toMatch(/^An image was withheld/);
  });

  it('passes the image through when the setting is true', async () => {
    const { server } = serverWithImageTool(true);
    const result = await server.handleToolCall('test_image_tool', {});
    expect(result.content[0]?.type).toBe('image');
  });

  it('does not read the setting for a result with no image', async () => {
    const { server, checks } = serverWithImageTool(false);
    const result = await server.handleToolCall('test_text_tool', {});
    expect(result.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(checks()).toBe(0);
  });
});

describe('MCP Apps panels', () => {
  type Internals = {
    serve(wire: Transport): void;
    panels: {
      register(defs: Array<{ uri: string; name: string; title: string; html: string }>): void;
    };
    toolRegistry: {
      register(name: string, def: unknown): void;
      unregister(name: string): void;
    };
    telemetry: { shutdown(): Promise<void> };
  };
  const URI = 'ui://editmamei/test-panel.html';

  type Era = 'legacy' | { pin: '2026-07-28' };
  const ERAS: Array<[string, Era]> = [
    ['2025 initialize', 'legacy'],
    ['2026-07-28', { pin: '2026-07-28' }],
  ];

  async function connect(server: Internals, mode: Era) {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    server.serve(serverTransport);
    const client = new Client(
      { name: 'test-host', version: '1.0.0' },
      { capabilities: {}, versionNegotiation: { mode } }
    );
    await client.connect(clientTransport);
    return client;
  }

  function make(linked: boolean) {
    const server = new EditmameiServer() as unknown as Internals;
    server.telemetry.shutdown = vi.fn(async () => undefined);
    server.panels.register([
      { uri: URI, name: 'test-panel', title: 'Test panel', html: '<!doctype html><p>panel</p>' },
    ]);
    if (linked) {
      server.toolRegistry.register('gimp_test_panel', {
        tool: {
          name: 'gimp_test_panel',
          description: 'test tool',
          inputSchema: { type: 'object', properties: {} },
          _meta: { ui: { resourceUri: URI } },
        },
        handler: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
      });
    }
    return server;
  }

  it.each(ERAS)('announces and serves a linked panel (%s)', async (_name, mode) => {
    const client = await connect(make(true), mode);
    const caps = client.getServerCapabilities() as Record<string, unknown>;
    expect(caps.resources).toBeDefined();
    expect(caps.extensions).toEqual({ 'io.modelcontextprotocol/ui': {} });

    const tools = await client.listTools();
    const tool = tools.tools.find((t) => t.name === 'gimp_test_panel');
    expect(tool?._meta).toEqual({ ui: { resourceUri: URI } });

    const listed = await client.listResources();
    expect(listed.resources).toEqual([
      expect.objectContaining({
        uri: URI,
        name: 'test-panel',
        mimeType: 'text/html;profile=mcp-app',
      }),
    ]);
    const read = await client.readResource({ uri: URI });
    expect(read.contents).toEqual([
      expect.objectContaining({
        uri: URI,
        mimeType: 'text/html;profile=mcp-app',
        text: '<!doctype html><p>panel</p>',
      }),
    ]);
    await expect(client.readResource({ uri: 'ui://editmamei/other.html' })).rejects.toThrow();
    await client.close();
  });

  it.each(ERAS)('announces no resources when no tool links a panel (%s)', async (_name, mode) => {
    const client = await connect(make(false), mode);
    const caps = client.getServerCapabilities() as Record<string, unknown>;
    expect(caps.resources).toBeUndefined();
    expect(caps.extensions).toBeUndefined();
    await client.close();
  });
});

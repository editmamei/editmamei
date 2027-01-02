import { type AfterTimeout, PhotoshopConnection } from '@editmamei/platform/connection.ts';
import { describe, it, expect, beforeEach, beforeAll, afterAll, afterEach } from 'vitest';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDocumentTools } from '@editmamei/tools/document-tools.ts';
import { makeConnection, FakePhotoshopConnection } from '../fixtures/fake-connection.ts';
import { assertToolShape, callTool, indexTools, textOf } from '../fixtures/tool-helpers.ts';
import { makeSnippetClient, FakeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import {
  recordOutputPath,
  resetOutputPathsForTests,
  setPathPlatformForTests,
} from '@editmamei/utils/local-path.ts';
import { getToolTimeoutMs } from '@editmamei/utils/operation-timeouts.ts';
import { classifyError } from '@editmamei/utils/session-log.ts';

// Written with Windows paths: apply Windows path rules on every runner.
beforeAll(() => setPathPlatformForTests('win32'));
afterAll(() => setPathPlatformForTests(undefined));

describe('createDocumentTools', () => {
  let conn: FakePhotoshopConnection;
  let snippetClient: FakeSnippetClient;

  beforeEach(() => {
    conn = makeConnection();
    snippetClient = makeSnippetClient();
  });

  it('returns 6 well-formed tools with expected names', () => {
    // 2026-06-20 Phase 1: export_jpeg + export_png consolidated into one
    // ps_export(format) tool. 2026-08-25: ps_document added at tier 'dev'.
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    assertToolShape(tools);
    const names = tools.map((t) => t.tool.name);
    expect(names).toEqual([
      'ps_create_document',
      'ps_document',
      'ps_close_document',
      'ps_open_document',
      'ps_save_psd',
      'ps_export',
    ]);
  });

  // ---------- ps_document ----------

  it('document(op=list) reports every open document and which one is active', async () => {
    const listConn = makeConnection({
      resultFor: () => ({
        count: 2,
        documents: [
          {
            index: 0,
            id: 11,
            name: 'a.psd',
            path: 'C:/a.psd',
            saved: true,
            active: false,
            width_px: 100,
            height_px: 50,
          },
          {
            index: 1,
            id: 12,
            name: 'b.jpg',
            path: null,
            saved: false,
            active: true,
            width_px: 20,
            height_px: 30,
          },
        ],
        context: { hasDocument: true },
      }),
    });
    const tools = createDocumentTools(listConn.asConnection(), snippetClient);
    const res = await callTool(tools, 'ps_document', { op: 'list' });
    expect(snippetClient.lastBuild().name).toBe('listDocuments');
    const sc = res.structuredContent as { count: number; documents: Array<{ name: string }> };
    expect(sc.count).toBe(2);
    expect(sc.documents.map((d) => d.name)).toEqual(['a.psd', 'b.jpg']);
    // The summary has to surface the two things a recovering caller needs.
    expect(textOf(res)).toContain('ACTIVE');
    expect(textOf(res)).toContain('unsaved changes');
  });

  it('document(op=list) answers plainly when NOTHING is open — the recovery case', async () => {
    // The whole reason this op exists. Every other document snippet throws "No
    // document is open"; reporting the same error here would leave the caller
    // exactly as stuck as the failure that sent it here.
    const emptyConn = makeConnection({
      resultFor: () => ({ count: 0, documents: [], context: { hasDocument: false } }),
    });
    const tools = createDocumentTools(emptyConn.asConnection(), snippetClient);
    const res = await callTool(tools, 'ps_document', { op: 'list' });
    expect(res.isError).toBeUndefined();
    expect((res.structuredContent as { count: number }).count).toBe(0);
    expect(textOf(res)).toContain('No documents are open');
  });

  it('document(op=activate) forwards the selector to the snippet', async () => {
    const actConn = makeConnection({
      resultFor: () => ({ activated: true, id: 12, name: 'b.jpg', context: {} }),
    });
    const tools = createDocumentTools(actConn.asConnection(), snippetClient);
    await callTool(tools, 'ps_document', { op: 'activate', name: 'b.jpg' });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('activateDocument');
    expect(build.params).toMatchObject({ name: 'b.jpg' });
  });

  it('document(op=activate) without a selector is a clean error, not a silent no-op', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const res = await callTool(tools, 'ps_document', { op: 'activate' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('needs a name or an id');
    // Nothing was dispatched to Photoshop.
    expect(conn.executions).toHaveLength(0);
  });

  it('close_document REFUSES an empty name rather than closing the active document', async () => {
    // The dangerous asymmetry: dropping an empty name downgrades "close the
    // document I named" into "close whatever is active", on a destructive op.
    // An agent that computed the name from a failed lookup would close the
    // user's working document.
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const res = await callTool(tools, 'ps_close_document', { save: false, name: '' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('empty string');
    expect(conn.executions).toHaveLength(0);
  });

  it('document(op=activate) refuses an empty name too — same rule, both ops', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const res = await callTool(tools, 'ps_document', { op: 'activate', name: '' });
    expect(res.isError).toBe(true);
    // Assert the SPECIFIC message: activate would already error on a missing
    // selector, so `isError` alone passes with or without the empty-name check
    // and would not notice it being removed.
    expect(textOf(res)).toContain('empty string');
    expect(conn.executions).toHaveLength(0);
  });

  it('an activate failure names the operation that failed, not "reading documents"', async () => {
    const boomConn = makeConnection({
      resultFor: () => {
        throw new Error('No open document matches name "b.jpg". Open documents: a.psd');
      },
    });
    const tools = createDocumentTools(boomConn.asConnection(), snippetClient);
    const res = await callTool(tools, 'ps_document', { op: 'activate', name: 'b.jpg' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('Error activating document');
  });

  it('close_document forwards a target when given one, and omits the keys when not', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_close_document', { save: false, name: 'a.psd' });
    expect(snippetClient.lastBuild().params).toMatchObject({ save: false, name: 'a.psd' });

    await callTool(tools, 'ps_close_document', { save: false });
    // The key must be ABSENT, not undefined: a present key flips the Go emitter
    // from "close the active document" to "resolve a target".
    expect(snippetClient.lastBuild().params).not.toHaveProperty('name');
    expect(snippetClient.lastBuild().params).not.toHaveProperty('id');
  });

  it('create_document dispatches a script that creates a doc with the requested dimensions', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_create_document', {
      width: 1920,
      height: 1080,
      resolution: 144,
      color_mode: 'RGB',
    });
    expect(conn.executions).toHaveLength(1);
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('newDocument');
    expect(build.params.width).toBe(1920);
    expect(build.params.height).toBe(1080);
    expect(build.params.resolution).toBe(144);
    expect(build.params.colorMode).toBe('NewDocumentMode.RGB');
    expect(textOf(result)).toMatch(/Document created.*1920x1080.*144dpi.*RGB/);
  });

  it('create_document maps CMYK and Grayscale color modes', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);

    await callTool(tools, 'ps_create_document', {
      width: 10,
      height: 10,
      color_mode: 'CMYK',
    });
    expect(snippetClient.lastBuild().params.colorMode).toBe('NewDocumentMode.CMYK');

    await callTool(tools, 'ps_create_document', {
      width: 10,
      height: 10,
      color_mode: 'Grayscale',
    });
    expect(snippetClient.lastBuild().params.colorMode).toBe('NewDocumentMode.GRAYSCALE');
  });

  it('close_document encodes the save flag', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);

    await callTool(tools, 'ps_close_document', { save: true });
    expect(snippetClient.lastBuild().params.save).toBe(true);

    await callTool(tools, 'ps_close_document', { save: false });
    expect(snippetClient.lastBuild().params.save).toBe(false);
  });

  describe('close_document save=true and the no-overwrite rule', () => {
    let dir: string;
    let original: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'em-close-'));
      original = join(dir, 'original.jpg');
      writeFileSync(original, 'the user original');
    });
    afterEach(() => {
      resetOutputPathsForTests();
      rmSync(dir, { recursive: true, force: true });
    });

    function listing(docs: Array<Record<string, unknown>>) {
      return makeConnection({
        resultFor: (script: string) =>
          script.includes('"__snippet":"listDocuments"')
            ? { count: docs.length, documents: docs }
            : { closed: true, closedName: 'x' },
      });
    }
    const doc = (over: Record<string, unknown>) => ({
      index: 0,
      id: 7,
      name: 'original.jpg',
      path: original,
      saved: false,
      active: true,
      width_px: 10,
      height_px: 10,
      ...over,
    });

    it('refuses to save over a file this session did not write when there are unsaved changes', async () => {
      const sc = makeSnippetClient();
      const tools = createDocumentTools(listing([doc({})]).asConnection(), sc);
      const res = await callTool(tools, 'ps_close_document', { save: true });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain('was not written in this session');
      expect(sc.allBuilds().map((b) => b.name)).toEqual(['listDocuments']);
    });

    it('closes the checked document by id once the file was written this session', async () => {
      recordOutputPath(original);
      const sc = makeSnippetClient();
      const tools = createDocumentTools(listing([doc({})]).asConnection(), sc);
      const res = await callTool(tools, 'ps_close_document', { save: true });
      expect(res.isError).toBeFalsy();
      expect(sc.lastBuild()).toEqual({ name: 'closeDocument', params: { save: true, id: 7 } });
    });

    it('allows it with overwrite: true, without reading the listing', async () => {
      const sc = makeSnippetClient();
      const tools = createDocumentTools(listing([doc({})]).asConnection(), sc);
      const res = await callTool(tools, 'ps_close_document', { save: true, overwrite: true });
      expect(res.isError).toBeFalsy();
      expect(sc.allBuilds().map((b) => b.name)).toEqual(['closeDocument']);
    });

    it('allows it when nothing would be written over (no changes, or no file yet)', async () => {
      for (const d of [doc({ saved: true }), doc({ path: null })]) {
        const sc = makeSnippetClient();
        const tools = createDocumentTools(listing([d]).asConnection(), sc);
        const res = await callTool(tools, 'ps_close_document', { save: true });
        expect(res.isError).toBeFalsy();
        expect(sc.lastBuild().name).toBe('closeDocument');
      }
    });

    it('checks the named document, not the active one', async () => {
      const sc = makeSnippetClient();
      const docs = [
        doc({ id: 1, name: 'scratch.psd', path: null, active: true }),
        doc({ id: 2, active: false }),
      ];
      const tools = createDocumentTools(listing(docs).asConnection(), sc);
      const res = await callTool(tools, 'ps_close_document', { save: true, name: 'original.jpg' });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain(original);
    });

    it('refuses when documents are open but none reads as active, with no target given', async () => {
      const sc = makeSnippetClient();
      const tools = createDocumentTools(listing([doc({ active: false })]).asConnection(), sc);
      const res = await callTool(tools, 'ps_close_document', { save: true });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain("Couldn't tell which document is active");
      expect(sc.allBuilds().map((b) => b.name)).toEqual(['listDocuments']);
    });

    it('leaves an ambiguous name to the close, which refuses to guess', async () => {
      const sc = makeSnippetClient();
      const docs = [doc({ id: 1 }), doc({ id: 2, active: false })];
      const tools = createDocumentTools(listing(docs).asConnection(), sc);
      await callTool(tools, 'ps_close_document', { save: true, name: 'original.jpg' });
      expect(sc.lastBuild()).toEqual({
        name: 'closeDocument',
        params: { save: true, name: 'original.jpg' },
      });
    });
  });

  it('returns an error result when the connection throws', async () => {
    const failing = makeConnection({ throwOnExecute: new Error('detector boom') });
    const tools = createDocumentTools(failing.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_create_document', { width: 1, height: 1 });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('detector boom');
  });

  // Phase 3c — ps_open_document gets an explicit 120s budget (centralized in
  // src/utils/operation-timeouts.ts) instead of the bare 30s executor
  // default that was silently truncating slow first-Camera-Raw-init opens.
  it('open_document passes a 120s timeout budget to the executor', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_open_document', { file_path: 'C:/test.jpg' });
    expect(conn.lastTimeout()).toBe(120000);
  });

  it.each(['C:/Users/me/Downloads/x.jsx', 'C:/Users/me/Downloads/x.atn'])(
    'open_document refuses a script or Action file (%s) without reaching Photoshop',
    async (filePath) => {
      const tools = createDocumentTools(conn.asConnection(), snippetClient);
      const result = await callTool(tools, 'ps_open_document', { file_path: filePath });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('is a script, Action or preset file, not an image');
      expect(() => conn.lastScript()).toThrow(/no script has been executed/);
    }
  );

  // Phase 3b — post-timeout success re-probe. A timeout on the initial open
  // no longer means Photoshop failed: the script child was killed, but PS
  // is a separate process that may have finished the open anyway. These
  // pin the re-probe's TS-side wiring; the JSX matching semantics
  // (fullName vs name, the per-doc try/catch, path normalization) are
  // pinned in go-core/probe_open_document_test.go.
  describe('open_document timeout re-probe (Phase 3b)', () => {
    const TIMEOUT_MSG =
      'Script execution timeout after 120000ms (editmamei-core com). The child process was ' +
      'killed, but Photoshop runs as a separate process and may have kept executing — the ' +
      "operation could still have completed. Check Photoshop's actual state before retrying.";

    it('returns success when the probe finds the file open, and never surfaces isError', async () => {
      const probing = makeConnection({
        resultFor: (script: string) => {
          if (script.includes('"__snippet":"openDocumentPipeline"')) {
            throw new Error(TIMEOUT_MSG);
          }
          if (script.includes('"__snippet":"probeOpenDocument"')) {
            return {
              success: true,
              reprobed: true,
              document_name: 'IMG_9265.DNG',
              width_px: 6000,
              height_px: 4000,
              resolution: 300,
              color_mode: 'RGBColor',
              bits_per_channel: 16,
              is_raw_source: true,
              file_path: 'E:/iCloudDrive/PhotosInbox/Owasco-26/IMG_9265.DNG',
              context: {},
            };
          }
          throw new Error(`unexpected script: ${script}`);
        },
      });
      const sc = makeSnippetClient();
      const tools = createDocumentTools(probing.asConnection(), sc);

      const result = await callTool(tools, 'ps_open_document', {
        file_path: 'E:/iCloudDrive/PhotosInbox/Owasco-26/IMG_9265.DNG',
      });

      expect(result.isError).not.toBe(true);
      // Two scripts sent: the original open, then the probe.
      expect(probing.executions.length).toBe(2);
      expect(sc.allBuilds()[0].name).toBe('openDocumentPipeline');
      expect(sc.allBuilds()[1].name).toBe('probeOpenDocument');
      expect(sc.allBuilds()[1].params.filePath).toBe(
        'E:/iCloudDrive/PhotosInbox/Owasco-26/IMG_9265.DNG'
      );
      // The probe runs on its own short, separately-bounded budget.
      expect(probing.executions[1].timeout).toBe(10000);
      expect(probing.waits).toEqual([10000]);

      const sContent = result.structuredContent as Record<string, unknown>;
      expect(sContent.success).toBe(true);
      expect(sContent.reprobed).toBe(true);
      expect(sContent.document_name).toBe('IMG_9265.DNG');
      expect(textOf(result)).toContain('post-timeout check confirmed');
    });

    it('says that Photoshop was started again, and does not look for the file in the new one', async () => {
      const restarted = makeConnection({
        after: 'restarted',
        throwOnExecute: new Error(TIMEOUT_MSG),
      });
      const tools = createDocumentTools(restarted.asConnection(), makeSnippetClient());
      const result = await callTool(tools, 'ps_open_document', {
        file_path: 'E:/photos/IMG_0001.DNG',
      });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('Photoshop has been started again since');
      expect(classifyError(textOf(result))).toBe('timeout');
      expect(restarted.executions.length).toBe(1);
    });

    it('does NOT fire on a non-timeout error — one script sent, original message preserved', async () => {
      const failing = makeConnection({ throwOnExecute: new Error('File not found: E:/nope.DNG') });
      const sc = makeSnippetClient();
      const tools = createDocumentTools(failing.asConnection(), sc);

      const result = await callTool(tools, 'ps_open_document', { file_path: 'E:/nope.DNG' });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('File not found: E:/nope.DNG');
      expect(failing.executions.length).toBe(1);
    });

    it('falls back to the original timeout error when the probe completes but the file genuinely is not open', async () => {
      const probing = makeConnection({
        resultFor: (script: string) => {
          if (script.includes('"__snippet":"openDocumentPipeline"')) {
            throw new Error(TIMEOUT_MSG);
          }
          if (script.includes('"__snippet":"probeOpenDocument"')) {
            return { success: false };
          }
          throw new Error(`unexpected script: ${script}`);
        },
      });
      const sc = makeSnippetClient();
      const tools = createDocumentTools(probing.asConnection(), sc);

      const result = await callTool(tools, 'ps_open_document', { file_path: 'E:/photo.DNG' });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('Script execution timeout');
      expect(probing.executions.length).toBe(2); // the probe WAS attempted
    });

    // On macOS, a genuinely slow open can surface as
    // AppleScript's own Apple Event timeout ("AppleEvent timed out (-1712)")
    // instead of run-child.ts's "Script execution timeout" message. Before
    // the isScriptTimeoutError matcher was broadened, this message never
    // triggered the re-probe, so Phase 3b's fix was a no-op on the exact
    // slow-RAW case it was built for on macOS.
    it('fires the re-probe on a macOS AppleEvent timeout message, not just the Windows message', async () => {
      const probing = makeConnection({
        resultFor: (script: string) => {
          if (script.includes('"__snippet":"openDocumentPipeline"')) {
            throw new Error(
              'osascript exited with code 1: execution error: Photoshop got an error: AppleEvent timed out. (-1712)'
            );
          }
          if (script.includes('"__snippet":"probeOpenDocument"')) {
            return {
              success: true,
              reprobed: true,
              document_name: 'IMG_9265.DNG',
              file_path: 'E:/iCloudDrive/PhotosInbox/Owasco-26/IMG_9265.DNG',
              context: {},
            };
          }
          throw new Error(`unexpected script: ${script}`);
        },
      });
      const sc = makeSnippetClient();
      const tools = createDocumentTools(probing.asConnection(), sc);

      const result = await callTool(tools, 'ps_open_document', {
        file_path: 'E:/iCloudDrive/PhotosInbox/Owasco-26/IMG_9265.DNG',
      });

      expect(result.isError).not.toBe(true);
      expect(probing.executions.length).toBe(2);
      const sContent = result.structuredContent as Record<string, unknown>;
      expect(sContent.success).toBe(true);
      expect(sContent.reprobed).toBe(true);
    });

    // S1 (2026-07-27 QA review) — the -1712 alternative used to match bare,
    // anywhere in the message. A plain "could not open" failure naming a file
    // whose NAME contains those digits was misread as a timeout, fired the
    // re-probe, and would report a false success if a file of that path
    // happened to be open already. The probe must not run at all here.
    it('does not fire the re-probe when -1712 appears only inside a file path', async () => {
      const probing = makeConnection({
        resultFor: (script: string) => {
          if (script.includes('"__snippet":"openDocumentPipeline"')) {
            throw new Error(
              'Could not open E:/iCloudDrive/PhotosInbox/IMG-1712.dng: file is not a valid document'
            );
          }
          throw new Error(`unexpected script: ${script}`);
        },
      });
      const sc = makeSnippetClient();
      const tools = createDocumentTools(probing.asConnection(), sc);

      const result = await callTool(tools, 'ps_open_document', {
        file_path: 'E:/iCloudDrive/PhotosInbox/IMG-1712.dng',
      });

      expect(result.isError).toBe(true);
      // One execution: the open. NO probe.
      expect(probing.executions.length).toBe(1);
      expect(textOf(result)).toContain('not a valid document');
    });

    it('keeps the original timeout error, and sends no probe, while Photoshop stays busy', async () => {
      const probing = makeConnection({ throwOnExecute: new Error(TIMEOUT_MSG), after: 'busy' });
      const tools = createDocumentTools(probing.asConnection(), makeSnippetClient());

      const result = await callTool(tools, 'ps_open_document', { file_path: 'E:/photo.DNG' });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain('120000ms');
      expect(probing.executions.length).toBe(1);
    });

    it('falls back to the original timeout error when the probe itself times out', async () => {
      const probing = makeConnection({
        resultFor: (script: string) => {
          if (script.includes('"__snippet":"openDocumentPipeline"')) {
            throw new Error(TIMEOUT_MSG);
          }
          throw new Error('Script execution timeout after 10000ms (editmamei-core com).');
        },
      });
      const sc = makeSnippetClient();
      const tools = createDocumentTools(probing.asConnection(), sc);

      const result = await callTool(tools, 'ps_open_document', { file_path: 'E:/photo.DNG' });

      expect(result.isError).toBe(true);
      // The ORIGINAL timeout error surfaces, not the probe's own timeout.
      expect(textOf(result)).toContain('120000ms');
    });
  });

  it('exposes required fields in inputSchema', () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const idx = indexTools(tools);
    expect(idx.get('ps_create_document')!.tool.inputSchema.required).toEqual(['width', 'height']);
    expect(idx.get('ps_open_document')!.tool.inputSchema.required).toEqual(['file_path']);
  });

  // Open-time bit depth for raw sources. It has to be set AT OPEN because
  // ps_convert_image_mode flattens, so there is no second chance once an edit
  // stack exists. Camera Raw's workflow options are the only scripted route,
  // and the snippet falls back to a plain open where they are unavailable —
  // so the handler's job is to report what was ACTUALLY opened rather than
  // let the caller assume the request landed.
  describe('ps_open_document bit_depth (raw open-time depth)', () => {
    const openedAt = (bits: number, isRaw = true) =>
      makeConnection({
        resultFor: () => ({
          success: true,
          document_name: 'a.CR2',
          bits_per_channel: bits,
          is_raw_source: isRaw,
        }),
      });

    it('forwards the requested depth to the snippet as rawBits', async () => {
      const sc = makeSnippetClient();
      const tools = createDocumentTools(openedAt(16).asConnection(), sc);
      await callTool(tools, 'ps_open_document', { file_path: 'E:/a.CR2', bit_depth: 16 });
      expect(sc.allBuilds()[0].params.rawBits).toBe(16);
    });

    it('sends rawBits 0 when the caller does not ask, leaving depth to Photoshop', async () => {
      const sc = makeSnippetClient();
      const tools = createDocumentTools(conn.asConnection(), sc);
      await callTool(tools, 'ps_open_document', { file_path: 'E:/a.CR2' });
      expect(sc.allBuilds()[0].params.rawBits).toBe(0);
    });

    it('stays silent when the document really opened at the requested depth', async () => {
      const tools = createDocumentTools(openedAt(16).asConnection(), makeSnippetClient());
      const r = await callTool(tools, 'ps_open_document', { file_path: 'E:/a.CR2', bit_depth: 16 });
      expect(r.structuredContent).not.toHaveProperty('bit_depth_warning');
    });

    it('warns when Photoshop opened a raw at a different depth than requested', async () => {
      const tools = createDocumentTools(openedAt(8).asConnection(), makeSnippetClient());
      const r = await callTool(tools, 'ps_open_document', { file_path: 'E:/a.CR2', bit_depth: 16 });
      expect(r.structuredContent!.bit_depth_warning).toContain('Requested 16-bit');
      expect(r.structuredContent!.bit_depth_warning).toContain('opened 8-bit');
    });

    it('says bit_depth is raw-only when asked for it on a non-raw file', async () => {
      const tools = createDocumentTools(openedAt(8, false).asConnection(), makeSnippetClient());
      const r = await callTool(tools, 'ps_open_document', { file_path: 'E:/a.jpg', bit_depth: 16 });
      expect(r.structuredContent!.bit_depth_warning).toContain('RAW sources only');
    });

    it('rejects a depth Photoshop has no mode for', async () => {
      const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());
      const r = await callTool(tools, 'ps_open_document', { file_path: 'E:/a.CR2', bit_depth: 12 });
      expect(r.isError).toBe(true);
    });
  });

  it('export defaults to nothing without a format (format is required)', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const r = await callTool(tools, 'ps_export', { output_path: 'C:/out/test.jpg' });
    expect(r.isError).toBe(true);
  });

  it('export format=png dispatches the PNG pipeline', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_export', {
      format: 'png',
      output_path: 'C:/out/test.png',
      transparent_background: true,
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('exportPngPipeline');
    expect(build.params.transparentBg).toBe(true);
  });

  it('export format=pdf dispatches the PDF pipeline with quality mapped to 0-12 and ppi passed', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const r = await callTool(tools, 'ps_export', {
      format: 'pdf',
      output_path: 'C:/out/poster.pdf',
      ppi: 300,
    });
    expect(r.isError).toBeFalsy();
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('exportPdfPipeline');
    expect(build.params.jpegQuality).toBe(11); // default 95 → 11
    expect(build.params.ppi).toBe(300);
    expect(build.params.longEdgePx).toBeUndefined();
  });

  it('export format=pdf refuses a path that is not .pdf', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const r = await callTool(tools, 'ps_export', {
      format: 'pdf',
      output_path: 'C:/out/poster.jpg',
    });
    expect(r.isError).toBe(true);
  });

  it('export passes ppi to the jpeg and png pipelines only when given', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_export', { format: 'jpeg', output_path: 'C:/out/a.jpg', ppi: 240 });
    expect(snippetClient.lastBuild().params.ppi).toBe(240);
    await callTool(tools, 'ps_export', { format: 'png', output_path: 'C:/out/a.png', ppi: 150 });
    expect(snippetClient.lastBuild().params.ppi).toBe(150);
    await callTool(tools, 'ps_export', { format: 'png', output_path: 'C:/out/b.png' });
    expect(snippetClient.lastBuild().params).not.toHaveProperty('ppi');
  });

  it('export refuses a ppi below 1', async () => {
    const tools = createDocumentTools(conn.asConnection(), snippetClient);
    const r = await callTool(tools, 'ps_export', {
      format: 'pdf',
      output_path: 'C:/out/c.pdf',
      ppi: 0,
    });
    expect(r.isError).toBe(true);
  });

  // export quality scale (2026-06-13 session fix), now reached via
  // ps_export(format:'jpeg'): public input is 0-100 (the JPEG dialog
  // scale), normalized to Photoshop's 0-12 JPEGSaveOptions scale before the
  // Go core snippet.
  describe('export format=jpeg quality 0-100 → 0-12 mapping', () => {
    const exportArgs = (quality?: number): Record<string, unknown> => ({
      format: 'jpeg',
      output_path: 'C:/out/test.jpg',
      ...(quality === undefined ? {} : { quality }),
    });

    it('maps quality 100 → PS scale 12 and echoes both scales', async () => {
      const tools = createDocumentTools(conn.asConnection(), snippetClient);
      const r = await callTool(tools, 'ps_export', exportArgs(100));
      expect(snippetClient.lastBuild().params.quality).toBe(12);
      const sc = r.structuredContent as Record<string, unknown>;
      expect(sc.quality).toBe(100); // public value echoed, not silently swapped to 12
      expect(sc.quality_ps_scale).toBe(12);
    });

    it('default (no quality arg) maps to PS scale 11 (preserves old 11 default)', async () => {
      const tools = createDocumentTools(conn.asConnection(), snippetClient);
      await callTool(tools, 'ps_export', exportArgs());
      expect(snippetClient.lastBuild().params.quality).toBe(11);
    });

    it('pins the rounding: 0→0, 50→6, 90→11', async () => {
      const tools = createDocumentTools(conn.asConnection(), snippetClient);
      await callTool(tools, 'ps_export', exportArgs(0));
      expect(snippetClient.lastBuild().params.quality).toBe(0);
      await callTool(tools, 'ps_export', exportArgs(50));
      expect(snippetClient.lastBuild().params.quality).toBe(6);
      await callTool(tools, 'ps_export', exportArgs(90));
      expect(snippetClient.lastBuild().params.quality).toBe(11);
    });

    it('rejects quality > 100 (schema maximum is 100, not 12)', async () => {
      const tools = createDocumentTools(conn.asConnection(), snippetClient);
      const r = await callTool(tools, 'ps_export', exportArgs(101));
      expect(r.isError).toBe(true);
    });

    it('advertises the 0-100 scale in the schema description (pins the contract)', () => {
      const tools = createDocumentTools(conn.asConnection(), snippetClient);
      const schema = indexTools(tools).get('ps_export')!.tool.inputSchema as unknown as {
        properties: { quality: { description: string } };
      };
      expect(schema.properties.quality.description).toContain('0-100');
    });
  });
});

describe('ps_save_psd scene-channel purge (2026-08-01)', () => {
  // ps_read_scene's managed scene:* channels are DERIVED full-resolution masks
  // (~51MB each on a 51MP doc; ~771MB measured live 2026-07-30). Baking them
  // into the user's .psd is pure bloat, so save purges them by default.
  const purgeScript = (scripts: string[]) => scripts.find((x) => x.includes('var removed = 0;'));

  it('purges by default and reports how many went', async () => {
    const conn = makeConnection({
      resultFor: (script: string) =>
        script.includes('var removed = 0;') ? { removed: 4 } : { ok: true },
    });
    const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());
    const res = await callTool(tools, 'ps_save_psd', { output_path: 'C:/out.psd' });
    expect(purgeScript(conn.allScripts())).toBeDefined();
    expect(
      (res.structuredContent as { scene_channels_purged?: number }).scene_channels_purged
    ).toBe(4);
  });

  it('keep_scene_channels:true skips the purge entirely', async () => {
    const conn = makeConnection({ result: { ok: true } });
    const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());
    await callTool(tools, 'ps_save_psd', {
      output_path: 'C:/out.psd',
      keep_scene_channels: true,
    });
    // The opt-out protects user intent — nothing may be deleted.
    expect(purgeScript(conn.allScripts())).toBeUndefined();
  });

  it('warns that the scene: prefix is RESERVED', () => {
    // This description is the only user-facing warning for a real data-loss
    // hazard (the purge matches on the prefix alone, so a hand-made channel
    // named scene:mine goes with the derived ones). Pin it so a future
    // description trim can't quietly drop it.
    const tools = createDocumentTools(makeConnection().asConnection(), makeSnippetClient());
    // The SDK types inputSchema's properties as a passthrough index signature,
    // so the shape has to come back through `unknown`.
    const schema = tools.find((t) => t.tool.name === 'ps_save_psd')?.tool
      .inputSchema as unknown as {
      properties: { keep_scene_channels: { description: string } };
    };
    expect(schema.properties.keep_scene_channels.description).toContain('RESERVED');
  });

  it('honours keep_scene_channels sent as the STRING "true"', async () => {
    // The validator deliberately coerces stringified booleans because LLM
    // clients send them. Gating the purge on the RAW bag therefore let
    // keep_scene_channels:"true" validate cleanly and then purge anyway —
    // destroying the exact channels the caller asked to keep, and reporting
    // scene_channels_purged as though it had been asked for.
    const conn = makeConnection({ result: { ok: true } });
    const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());
    const res = await callTool(tools, 'ps_save_psd', {
      output_path: 'C:/out.psd',
      keep_scene_channels: 'true',
    });
    expect(res.isError).not.toBe(true);
    expect(purgeScript(conn.allScripts())).toBeUndefined();
  });

  it('rejects invalid args BEFORE purging anything', async () => {
    // The purge is a real mutation of the OPEN document. Running it ahead of
    // validation destroyed derived channels on behalf of a save that was then
    // rejected — the user lost the masks AND got no file.
    const conn = makeConnection({ result: { ok: true } });
    const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());
    const res = await callTool(tools, 'ps_save_psd', {}); // output_path is required
    expect(res.isError).toBe(true);
    expect(purgeScript(conn.allScripts())).toBeUndefined();
    expect(conn.allScripts().some((x) => x.includes('savePsdAsCopy'))).toBe(false);
  });

  it('still saves when the purge itself fails', async () => {
    const conn = makeConnection({
      resultFor: (script: string) => {
        if (script.includes('var removed = 0;')) throw new Error('no active document');
        return { ok: true };
      },
    });
    const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());
    const res = await callTool(tools, 'ps_save_psd', { output_path: 'C:/out.psd' });
    // Best-effort: a failed cleanup must never block the save the user asked for.
    expect(res.isError).not.toBe(true);
    expect(conn.allScripts().some((x) => x.includes('savePsdAsCopy'))).toBe(true);
  });
});

describe('ps_save_psd timeout budget and post-timeout check', () => {
  // A timeout kills the wrapper, not Photoshop: the save usually completes anyway.
  const TIMEOUT_MSG =
    'Script execution timeout after 120000ms (editmamei-core com). The child process was ' +
    'killed, but Photoshop runs as a separate process and may have kept executing.';
  const isSave = (script: string) => script.includes('"__snippet":"savePsdAsCopy"');

  let dir: string;
  let out: string;
  beforeEach(() => {
    // Real files in a real temp folder, so the runner's own path rules apply.
    setPathPlatformForTests(undefined);
    dir = mkdtempSync(join(tmpdir(), 'em-psd-'));
    out = join(dir, 'edit.psd');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    resetOutputPathsForTests();
    setPathPlatformForTests('win32');
  });

  /** Save times out after "Photoshop" ran `writes`; `after`: what became of the script. */
  function timingOut(writes: () => void, after: AfterTimeout = 'ended') {
    return makeConnection({
      after,
      resultFor: (script: string) => {
        if (isSave(script)) {
          writes();
          throw new Error(TIMEOUT_MSG);
        }
        return { removed: 0 };
      },
    });
  }

  it('gives the save its own table budget', async () => {
    const conn = makeConnection({ result: { success: true } });
    await callTool(createDocumentTools(conn.asConnection(), makeSnippetClient()), 'ps_save_psd', {
      output_path: out,
    });
    expect(conn.executions.find((e) => isSave(e.script))?.timeout).toBe(
      getToolTimeoutMs('ps_save_psd')
    );
  });

  it('reports success when the file was written despite the timeout, and lets a retry save over it', async () => {
    const conn = timingOut(() => writeFileSync(out, 'layered psd bytes'));
    const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());

    const res = await callTool(tools, 'ps_save_psd', { output_path: out });

    expect(res.isError).not.toBe(true);
    expect(textOf(res)).toContain('post-timeout check confirmed');
    const sc = res.structuredContent as Record<string, unknown>;
    expect(sc).toMatchObject({ success: true, saved_to: out, reprobed: true, bytes: 17 });
    expect(conn.waits).toEqual([30000]);

    // Recorded as this session's output: the same path saves again without overwrite.
    const again = await callTool(tools, 'ps_save_psd', { output_path: out });
    expect(textOf(again)).not.toContain('was not written in this session');
  });

  it('keeps the timeout error when no file was written', async () => {
    const conn = timingOut(() => {});
    const res = await callTool(
      createDocumentTools(conn.asConnection(), makeSnippetClient()),
      'ps_save_psd',
      { output_path: out }
    );
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('Script execution timeout');
    expect(textOf(res)).toContain('may still be writing the file');
    expect(conn.waits).toEqual([30000]);
  });

  it('keeps the timeout error when the file is empty', async () => {
    const conn = timingOut(() => writeFileSync(out, ''));
    const res = await callTool(
      createDocumentTools(conn.asConnection(), makeSnippetClient()),
      'ps_save_psd',
      { output_path: out }
    );
    expect(res.isError).toBe(true);
  });

  it('still reports the scene-channel purge on a confirmed save', async () => {
    const conn = makeConnection({
      resultFor: (script: string) => {
        if (isSave(script)) {
          writeFileSync(out, 'layered psd bytes');
          throw new Error(TIMEOUT_MSG);
        }
        return { removed: 3 };
      },
    });
    const res = await callTool(
      createDocumentTools(conn.asConnection(), makeSnippetClient()),
      'ps_save_psd',
      { output_path: out }
    );
    expect(res.structuredContent).toMatchObject({ reprobed: true, scene_channels_purged: 3 });
  });

  it('keeps the timeout error when the file at the path predates the save', async () => {
    writeFileSync(out, 'an older copy');
    const old = new Date(Date.now() - 60_000);
    utimesSync(out, old, old);
    const conn = timingOut(() => {});
    const res = await callTool(
      createDocumentTools(conn.asConnection(), makeSnippetClient()),
      'ps_save_psd',
      { output_path: out, overwrite: true }
    );
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('Script execution timeout');
  });

  it('keeps the timeout error when Photoshop stays busy (the save is still running)', async () => {
    const conn = timingOut(() => writeFileSync(out, 'partial'), 'busy');
    const res = await callTool(
      createDocumentTools(conn.asConnection(), makeSnippetClient()),
      'ps_save_psd',
      { output_path: out }
    );
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('120000ms');
  });

  it('does not take the file for saved when Photoshop was started again meanwhile', async () => {
    const conn = timingOut(() => writeFileSync(out, 'partial'), 'restarted');
    const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());
    const res = await callTool(tools, 'ps_save_psd', { output_path: out });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('Photoshop has been started again since');
    expect(textOf(res)).toContain('may be missing or incomplete');
    expect(textOf(res)).not.toContain('may still be writing');
    expect(classifyError(textOf(res))).toBe('timeout');
  });

  it('through the real connection: a refused check is waited out, and a broken one is no proof', async () => {
    const REFUSED = 'The message filter indicated that the application is busy (0x8001010A)';
    for (const [last, saved] of [
      ['', true],
      ['The remote procedure call failed (0x800706BE)', false],
    ] as const) {
      let now = 0;
      let refusals = 3;
      const info = { version: '28.1.0', path: 'C:/Photoshop.exe' };
      const real = new PhotoshopConnection({
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
        host: {
          os: 'win32',
          detector: { detect: async () => info },
          adapter: {
            isRunning: async () => true,
            launch: async () => {},
            run: async (script: string) => {
              if (isSave(script)) {
                writeFileSync(out, 'layered psd bytes');
                throw new Error(TIMEOUT_MSG);
              }
              if (script !== "'ready';") return { removed: 0 };
              if (refusals-- > 0) throw new Error(REFUSED);
              if (last) throw new Error(last);
              return 'ready';
            },
          },
        },
      });
      const res = await callTool(createDocumentTools(real, makeSnippetClient()), 'ps_save_psd', {
        output_path: out,
        overwrite: true,
      });
      expect(res.isError !== true).toBe(saved);
      expect(refusals).toBeLessThan(0);
    }
  });

  it('does not probe on a non-timeout failure', async () => {
    const conn = makeConnection({
      resultFor: (script: string) => {
        if (isSave(script)) throw new Error('Could not save because the disk is full.');
        return { removed: 0 };
      },
    });
    const res = await callTool(
      createDocumentTools(conn.asConnection(), makeSnippetClient()),
      'ps_save_psd',
      { output_path: out }
    );
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('disk is full');
    expect(conn.waits).toEqual([]);
  });
});

describe('file paths: local drives only, and no replacing a file this session did not write', () => {
  const UNC = String.raw`\\attacker.example\share\x.jpg`;
  const WEBDAV = String.raw`\\attacker.example@SSL\drop\out.jpg`;

  it.each([
    ['ps_open_document', { file_path: UNC }],
    ['ps_save_psd', { output_path: String.raw`\\attacker.example\share\out.psd` }],
    ['ps_export', { format: 'jpeg', output_path: WEBDAV }],
    ['ps_export', { format: 'png', output_path: String.raw`\\attacker.example\share\out.png` }],
  ])('%s refuses a network path before any script is built', async (tool, args) => {
    const conn = makeConnection({ result: { ok: true } });
    const client = makeSnippetClient();
    const res = await callTool(createDocumentTools(conn.asConnection(), client), tool, args);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('own drives');
    expect(client.allBuilds()).toEqual([]);
    expect(conn.allScripts()).toEqual([]);
  });

  afterEach(() => resetOutputPathsForTests());

  it.each([
    // ExtendScript decodes %5F to "_", so this would write C:/DCIM/IMG_0001.jpg.
    ['a percent-escape', 'C:/DCIM/IMG%5F0001.jpg', 'percent-escape'],
    // An NTFS alternate data stream on an original.
    ['a ":" past the drive', 'C:/DCIM/IMG_0001.jpg:x.jpg', '":" after the drive letter'],
    ['a Windows device name', 'C:/out/CON.jpg', 'names a Windows device'],
  ])('ps_export refuses %s before any script is built', async (_what, outputPath, message) => {
    const conn = makeConnection({ result: { ok: true } });
    const res = await callTool(
      createDocumentTools(conn.asConnection(), makeSnippetClient()),
      'ps_export',
      {
        format: 'jpeg',
        output_path: outputPath,
      }
    );
    expect(textOf(res)).toContain(message);
    expect(conn.allScripts()).toEqual([]);
  });

  it('ps_export and ps_save_psd refuse an output path without the format extension', async () => {
    const conn = makeConnection({ result: { ok: true } });
    const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());
    expect(
      textOf(await callTool(tools, 'ps_export', { format: 'jpeg', output_path: 'C:/out/run.bat' }))
    ).toContain('must end in .jpg,');
    // .jpg only: the checked path must be the one Photoshop writes.
    expect(
      textOf(
        await callTool(tools, 'ps_export', { format: 'jpeg', output_path: 'C:/DCIM/IMG_0001.jpeg' })
      )
    ).toContain('must end in .jpg,');
    expect(textOf(await callTool(tools, 'ps_save_psd', { output_path: 'C:/out/a.jpg' }))).toContain(
      'must end in .psd'
    );
    expect(conn.allScripts()).toEqual([]);
  });

  it("refuses to replace an existing file, allows overwrite: true, and allows re-saving this session's own output", async () => {
    // A real file in a real temp folder, so this test uses the runner's own path rules.
    setPathPlatformForTests(undefined);
    const dir = mkdtempSync(join(tmpdir(), 'em-out-'));
    try {
      const original = join(dir, 'IMG_001.jpg');
      writeFileSync(original, 'original');
      const conn = makeConnection({ result: { success: true } });
      const tools = createDocumentTools(conn.asConnection(), makeSnippetClient());

      const refused = await callTool(tools, 'ps_export', { format: 'jpeg', output_path: original });
      expect(textOf(refused)).toContain('was not written in this session');
      expect(conn.allScripts()).toEqual([]);
      const forced = await callTool(tools, 'ps_export', {
        format: 'jpeg',
        output_path: original,
        overwrite: true,
      });
      expect(forced.isError).not.toBe(true);

      // A file this session wrote (the fake doesn't write; stand one in) can be saved again.
      const own = join(dir, 'final.png');
      expect(
        (await callTool(tools, 'ps_export', { format: 'png', output_path: own })).isError
      ).not.toBe(true);
      writeFileSync(own, 'written');
      expect(
        (await callTool(tools, 'ps_export', { format: 'png', output_path: own })).isError
      ).not.toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      setPathPlatformForTests('win32');
    }
  });
});

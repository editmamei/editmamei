import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  copyFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createRawDevelopTools,
  collectChanges,
  presetRoot,
  listPresets,
  resolvePreset,
  SIDECAR_DEVELOPABLE_EXTENSIONS,
  type InvokeTool,
} from '@editmamei/tools/raw-develop-tools.ts';
import { resolveSidecarPath } from '@editmamei/raw/sidecar-path.ts';
import { callTool, indexTools, textOf } from '../fixtures/tool-helpers.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';

/**
 * ps_develop_raw writes to the user's filesystem next to their originals, so
 * the behaviours worth pinning are the destructive ones: never overwrite a
 * sidecar without a backup, never silently fail to reach an already-open
 * document, and never write settings for a file Camera Raw will not develop.
 */
const REAL_SIDECAR = readFileSync(
  join(__dirname, '..', 'fixtures', 'xmp', 'acr-full-sidecar.xmp'),
  'utf8'
);

interface HostOpts {
  /** Absolute paths Photoshop reports as open, as Photoshop would report them. */
  openDocs?: string[];
  /** ps_document rejects outright (broker/transport failure). */
  listThrows?: boolean;
  /** ps_document returns an error result. */
  listErrors?: boolean;
  /** ps_document returns a shape we do not recognise. */
  listMalformed?: boolean;
  /** ps_close_document returns an error result. */
  closeErrors?: boolean;
}

/** An invokeTool that records calls and returns a plausible success.
 *  Open documents are reported WITH name and id, as ps_document does — the
 *  tool needs them to close the right one. */
function fakeHost(opts: HostOpts | string[] = {}) {
  const o: HostOpts = Array.isArray(opts) ? { openDocs: opts } : opts;
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const invokeTool: InvokeTool = async (name, args) => {
    calls.push({ name, args });
    if (name === 'ps_document') {
      if (o.listThrows) throw new Error('broker exploded');
      if (o.listErrors) return { content: [], isError: true } as ToolResult;
      if (o.listMalformed) return { content: [], structuredContent: {} } as ToolResult;
      return {
        content: [],
        structuredContent: {
          documents: (o.openDocs ?? []).map((p, i) => ({
            path: p,
            name: p.split(/[\/]/).pop(),
            id: 100 + i,
          })),
        },
      } as ToolResult;
    }
    if (name === 'ps_close_document' && o.closeErrors) {
      return {
        content: [{ type: 'text' as const, text: 'a modal dialog is open' }],
        isError: true,
      } as ToolResult;
    }
    return {
      content: [],
      structuredContent: { success: true, document_name: 'x.CR2', bits_per_channel: 16 },
    } as ToolResult;
  };
  return { invokeTool, calls };
}

describe('ps_develop_raw', () => {
  let dir: string;
  let raw: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'develop-raw-'));
    raw = join(dir, 'shot.CR2');
    writeFileSync(raw, 'not-really-a-raw');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const tools = (host = fakeHost()) => createRawDevelopTools(host.invokeTool);

  describe('refusals', () => {
    it('refuses a file Camera Raw will not develop, and says what to use instead', async () => {
      const jpg = join(dir, 'shot.jpg');
      writeFileSync(jpg, 'x');
      const r = await callTool(tools(), 'ps_develop_raw', {
        file_path: jpg,
        basic: { exposure: 1 },
      });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain('ps_apply_camera_raw');
    });

    it('refuses a missing file', async () => {
      const r = await callTool(tools(), 'ps_develop_raw', {
        file_path: join(dir, 'nope.CR2'),
        basic: { exposure: 1 },
      });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain('File not found');
    });

    // A network path would send the user's NTLM hash to the share on the first fs access.
    it.each(['\\\\server\\share\\shot.CR2', '//server/share/shot.CR2', '\\\\?\\C:\\shot.CR2'])(
      'refuses a non-local file_path (%s) before touching the filesystem',
      async (filePath) => {
        setPathPlatformForTests('win32');
        try {
          const host = fakeHost();
          const r = await callTool(tools(host), 'ps_develop_raw', {
            file_path: filePath,
            basic: { exposure: 1 },
          });
          expect(r.isError).toBe(true);
          expect(textOf(r)).toContain('"file_path" must be a file on this computer');
        } finally {
          setPathPlatformForTests(undefined);
        }
      }
    );

    it('refuses when no develop settings were given', async () => {
      const r = await callTool(tools(), 'ps_develop_raw', { file_path: raw });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain('No develop settings');
    });

    it('refuses an out-of-range value rather than writing a silent no-op', async () => {
      // Camera Raw caps Rotate at +/-10 and DISCARDS anything beyond without
      // reporting it, so passing this through would look like success. The
      // schema bound (generated from the same registry the writer validates
      // against) catches it first; mergeCrsIntoSidecar refuses independently,
      // covered in the xmp-crs suite. What matters here is that the call is
      // refused, the bound is named, and no sidecar reaches disk.
      const r = await callTool(tools(), 'ps_develop_raw', {
        file_path: raw,
        geometry: { rotate: 30 },
      });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/rotate/);
      expect(textOf(r)).toMatch(/10/);
      expect(readdirSync(dir)).toEqual(['shot.CR2']); // nothing written
    });
  });

  describe('already-open guard', () => {
    it('refuses to write behind an open document, because a sidecar cannot reach it', async () => {
      const host = fakeHost([raw]);
      const r = await callTool(tools(host), 'ps_develop_raw', {
        file_path: raw,
        basic: { exposure: 1 },
      });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain('already open');
      expect(host.calls.some((c) => c.name === 'ps_close_document')).toBe(false);
      expect(readdirSync(dir)).toEqual(['shot.CR2']);
    });

    it('closes the document first when force_reopen says to', async () => {
      const host = fakeHost([raw]);
      const r = await callTool(tools(host), 'ps_develop_raw', {
        file_path: raw,
        basic: { exposure: 1 },
        force_reopen: true,
      });
      expect(r.isError).toBeFalsy();
      expect(host.calls.map((c) => c.name)).toContain('ps_close_document');
    });
  });

  describe('never clobbers', () => {
    it('backs up an existing sidecar before modifying it', async () => {
      const sidecar = join(dir, 'shot.xmp');
      copyFileSync(join(__dirname, '..', 'fixtures', 'xmp', 'acr-full-sidecar.xmp'), sidecar);
      const r = await callTool(tools(), 'ps_develop_raw', {
        file_path: raw,
        basic: { exposure: -1 },
      });
      const sc = r.structuredContent as Record<string, unknown>;
      expect(sc.sidecar_created).toBe(false);
      expect(typeof sc.backup_path).toBe('string');
      expect(readFileSync(sc.backup_path as string, 'utf8')).toBe(REAL_SIDECAR);
    });

    it('mode=adjust keeps settings it was not asked about', async () => {
      const sidecar = join(dir, 'shot.xmp');
      writeFileSync(sidecar, REAL_SIDECAR);
      await callTool(tools(), 'ps_develop_raw', { file_path: raw, basic: { exposure: -1 } });
      const after = readFileSync(sidecar, 'utf8');
      expect(after).toContain('crs:Exposure2012="-1.00"');
      expect(after).toContain('<crs:MaskGroupBasedCorrections>'); // masks survive
      expect(after).toContain('crs:LookTable='); // Look survives
    });

    it('mode=apply replaces the develop and reports sidecar_created=false', async () => {
      const sidecar = join(dir, 'shot.xmp');
      writeFileSync(sidecar, REAL_SIDECAR);
      const r = await callTool(tools(), 'ps_develop_raw', {
        file_path: raw,
        mode: 'apply',
        basic: { exposure: -1 },
      });
      expect((r.structuredContent as Record<string, unknown>).sidecar_created).toBe(false);
      const after = readFileSync(sidecar, 'utf8');
      expect(after).toContain('crs:Exposure2012="-1.00"');
      expect(after).not.toContain('<crs:MaskGroupBasedCorrections>');
    });
  });

  describe('sidecar naming', () => {
    it('replaces the extension rather than appending to the filename', async () => {
      expect(await resolveSidecarPath(join(dir, 'shot.CR2'))).toBe(join(dir, 'shot.xmp'));
    });

    it("matches an existing sidecar's case instead of assuming lowercase", async () => {
      // On a case-sensitive volume, writing shot.xmp beside an existing
      // shot.XMP leaves the OLD one authoritative and the edit does nothing.
      writeFileSync(join(dir, 'shot.XMP'), REAL_SIDECAR);
      expect(await resolveSidecarPath(join(dir, 'shot.CR2'))).toBe(join(dir, 'shot.XMP'));
    });
  });

  describe('read mode', () => {
    it('reports existing settings and writes nothing', async () => {
      writeFileSync(join(dir, 'shot.xmp'), REAL_SIDECAR);
      const before = readdirSync(dir).sort();
      const r = await callTool(tools(), 'ps_develop_raw', { file_path: raw, mode: 'read' });
      const sc = r.structuredContent as Record<string, unknown>;
      expect(sc.opened).toBe(false);
      expect((sc.settings_written as Record<string, unknown>).exposure).toBeDefined();
      expect(readdirSync(dir).sort()).toEqual(before);
    });

    it('says plainly when the raw has no sidecar yet', async () => {
      const r = await callTool(tools(), 'ps_develop_raw', { file_path: raw, mode: 'read' });
      expect(String((r.structuredContent as Record<string, unknown>).warning)).toContain(
        'as-shot defaults'
      );
    });
  });

  describe('open delegation', () => {
    it('forwards bit_depth to ps_open_document', async () => {
      const host = fakeHost();
      await callTool(tools(host), 'ps_develop_raw', {
        file_path: raw,
        basic: { exposure: 1 },
        bit_depth: 16,
      });
      const open = host.calls.find((c) => c.name === 'ps_open_document');
      expect(open?.args.bit_depth).toBe(16);
    });

    it('open_after=false writes the sidecar without touching Photoshop', async () => {
      const host = fakeHost();
      const r = await callTool(tools(host), 'ps_develop_raw', {
        file_path: raw,
        basic: { exposure: 1 },
        open_after: false,
      });
      expect((r.structuredContent as Record<string, unknown>).opened).toBe(false);
      expect(host.calls.some((c) => c.name === 'ps_open_document')).toBe(false);
    });
  });

  describe('schema and registry wiring', () => {
    it('registers one tool with the expected name and groups', () => {
      const idx = indexTools(tools());
      const schema = idx.get('ps_develop_raw')!.tool.inputSchema;
      for (const group of ['basic', 'geometry', 'crop', 'lens', 'detail', 'hsl', 'curve']) {
        expect(schema.properties).toHaveProperty(group);
      }
    });

    it('does not advertise settings that measurably do not apply', () => {
      const idx = indexTools(tools());
      const json = JSON.stringify(idx.get('ps_develop_raw')!.tool.inputSchema);
      // Looks by name and named tone curves are silently ignored by Camera Raw.
      expect(json).not.toContain('look_name');
      expect(json).not.toContain('curve_name');
    });

    it('flattens grouped args into the flat writer shape', () => {
      const changes = collectChanges({
        basic: { exposure: 1 },
        geometry: { rotate: 2 },
        curve: { curve: [[0, 0]] },
      });
      expect(changes.fields).toEqual({ exposure: 1, rotate: 2 });
      expect(changes.curves).toHaveProperty('curve');
    });
  });

  it('gates on the sidecar-developable set, not the wider is_raw_source set', () => {
    expect(SIDECAR_DEVELOPABLE_EXTENSIONS).toContain('cr2');
    expect(SIDECAR_DEVELOPABLE_EXTENSIONS).toContain('dng');
    expect(SIDECAR_DEVELOPABLE_EXTENSIONS).not.toContain('jpg');
    expect(SIDECAR_DEVELOPABLE_EXTENSIONS).not.toContain('heic');
  });
});

/**
 * Preset import. The preset store is redirected via EDITMAMEI_ACR_SETTINGS_DIR
 * so these never read or write the machine's real Camera Raw configuration.
 */
describe('ps_develop_raw — Camera Raw presets', () => {
  const FIXTURE_PRESET = join(__dirname, '..', 'fixtures', 'xmp', 'preset-user.xmp');
  let presetDir: string;
  let prevEnv: string | undefined;
  let dir: string;
  let raw: string;

  const tools = (host = fakeHost()) => createRawDevelopTools(host.invokeTool);

  beforeEach(() => {
    presetDir = mkdtempSync(join(tmpdir(), 'acr-presets-'));
    prevEnv = process.env.EDITMAMEI_ACR_SETTINGS_DIR;
    process.env.EDITMAMEI_ACR_SETTINGS_DIR = presetDir;
    dir = mkdtempSync(join(tmpdir(), 'develop-raw-p-'));
    raw = join(dir, 'shot.CR2');
    writeFileSync(raw, 'not-really-a-raw');
  });

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.EDITMAMEI_ACR_SETTINGS_DIR;
    else process.env.EDITMAMEI_ACR_SETTINGS_DIR = prevEnv;
    rmSync(presetDir, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  });

  function installPreset(fileName: string, group?: string): string {
    const dir = group ? join(presetDir, group) : presetDir;
    mkdirSync(dir, { recursive: true });
    const dest = join(dir, fileName);
    copyFileSync(FIXTURE_PRESET, dest);
    return dest;
  }

  it('lists presets by their display name, with group and path', async () => {
    installPreset('portra.xmp', 'User Presets');
    const r = await callTool(tools(), 'ps_develop_raw', { mode: 'list_presets' });
    const sc = r.structuredContent as Record<string, unknown>;
    const presets = sc.presets as Array<Record<string, string>>;
    expect(presets).toHaveLength(1);
    // The display name comes from the preset's own <crs:Name>, not the filename.
    expect(presets[0].name).toBe('Kodak Portra Warm');
    expect(presets[0].group).toBe('User Presets');
  });

  it('list_presets needs no file_path', async () => {
    const r = await callTool(tools(), 'ps_develop_raw', { mode: 'list_presets' });
    expect(r.isError).toBeFalsy();
  });

  it('says where it looked when there are no presets', async () => {
    const r = await callTool(tools(), 'ps_develop_raw', { mode: 'list_presets' });
    expect(String((r.structuredContent as Record<string, unknown>).warning)).toContain(presetDir);
  });

  it('every other mode still requires file_path', async () => {
    const r = await callTool(tools(), 'ps_develop_raw', { basic: { exposure: 1 } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('file_path is required');
  });

  it('applies a preset by display name and reports what came from it', async () => {
    installPreset('portra.xmp');
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      preset: 'Kodak Portra Warm',
    });
    const sc = r.structuredContent as Record<string, unknown>;
    const preset = sc.preset as Record<string, unknown>;
    expect(preset.name).toBe('Kodak Portra Warm');
    expect(preset.blocks_carried).toContain('Look');
    expect((sc.settings_written as Record<string, unknown>).contrast).toBe(12);
    expect(readFileSync(join(dir, 'shot.xmp'), 'utf8')).toContain('crs:LookTable=');
  });

  it('accepts an absolute path to a preset file', async () => {
    const path = installPreset('somewhere-else.xmp');
    const r = await callTool(tools(), 'ps_develop_raw', { file_path: raw, preset: path });
    expect(r.isError).toBeFalsy();
    expect((r.structuredContent as Record<string, unknown>).preset).toBeDefined();
  });

  it.each(['\\\\server\\share\\look.xmp', '//server/share/look.xmp'])(
    'refuses a preset file on a network share (%s) before reading it',
    async (presetPath) => {
      setPathPlatformForTests('win32');
      try {
        await expect(resolvePreset(presetPath)).rejects.toThrow(
          /"preset" must be a file on this computer/
        );
      } finally {
        setPathPlatformForTests(undefined);
      }
    }
  );

  it('explicit settings layer OVER the preset', async () => {
    installPreset('portra.xmp');
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      preset: 'Kodak Portra Warm',
      basic: { contrast: -55 },
    });
    const written = (r.structuredContent as Record<string, unknown>).settings_written as Record<
      string,
      unknown
    >;
    expect(written.contrast).toBe(-55); // caller wins
    expect(written.vibrance).toBe(14); // preset survives where uncontested
  });

  it('names an unknown preset and lists what IS available', async () => {
    installPreset('portra.xmp');
    const r = await callTool(tools(), 'ps_develop_raw', { file_path: raw, preset: 'Nope' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('Kodak Portra Warm');
  });

  it('refuses an ambiguous preset name rather than guessing which look to apply', async () => {
    installPreset('portra.xmp', 'Group A');
    installPreset('portra.xmp', 'Group B');
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      preset: 'Kodak Portra Warm',
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('matches 2 presets');
    // Same name in the same group: only the file tells them apart, and the refusal names no path.
    expect(textOf(r)).toContain('mode=list_presets');
    expect(textOf(r)).not.toContain(presetDir);
  });

  it('picks one of two same-named presets in different groups by "Group/Name"', async () => {
    installPreset('portra.xmp', 'a');
    const film = join(presetDir, 'b');
    mkdirSync(film, { recursive: true });
    writeFileSync(
      join(film, 'portra.xmp'),
      readFileSync(FIXTURE_PRESET, 'utf8').replaceAll('User Presets', 'Film')
    );
    const ambiguous = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      preset: 'Kodak Portra Warm',
    });
    expect(textOf(ambiguous)).toContain("'Film/Kodak Portra Warm'");
    expect(textOf(ambiguous)).not.toContain(presetDir);

    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      preset: 'Film/Kodak Portra Warm',
    });
    expect(r.isError).toBeFalsy();
    const preset = (r.structuredContent as Record<string, unknown>).preset as Record<
      string,
      unknown
    >;
    expect(preset.group).toBe('Film');
  });

  it('reports a preset part it could not honour instead of implying a clean apply', async () => {
    // The real ACR sidecar carries mask-based corrections. Used as a preset,
    // those cannot be applied — and a partial apply the caller is not told
    // about is worse than a refusal.
    copyFileSync(
      join(__dirname, '..', 'fixtures', 'xmp', 'acr-full-sidecar.xmp'),
      join(presetDir, 'masked.xmp')
    );
    const r = await callTool(tools(), 'ps_develop_raw', { file_path: raw, preset: 'masked' });
    const preset = (r.structuredContent as Record<string, unknown>).preset as Record<
      string,
      unknown
    >;
    expect(String((preset.settings_skipped as string[]).join(' '))).toContain(
      'MaskGroupBasedCorrections'
    );
  });
});

/**
 * Destructive and fail-closed paths. Each of these pins a way the tool could
 * report success while either destroying the wrong thing or silently not
 * applying the edit — the two failure shapes that matter most here.
 */
describe('ps_develop_raw — destructive paths and failing closed', () => {
  let dir: string;
  let raw: string;
  const tools = (host = fakeHost()) => createRawDevelopTools(host.invokeTool);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'develop-raw-d-'));
    raw = join(dir, 'shot.CR2');
    writeFileSync(raw, 'not-really-a-raw');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('force_reopen closes the TARGET document, naming it', async () => {
    // ps_close_document closes the ACTIVE document by default, which need not
    // be this raw. Closing it would discard an unrelated document's unsaved
    // work AND leave the raw open, so the develop would not apply either —
    // two failures reported as one success.
    const other = join(dir, 'unrelated.psd');
    const host = fakeHost({ openDocs: [other, raw] });
    const r = await callTool(tools(host), 'ps_develop_raw', {
      file_path: raw,
      basic: { exposure: 1 },
      force_reopen: true,
    });
    expect(r.isError).toBeFalsy();
    const close = host.calls.find((c) => c.name === 'ps_close_document')!;
    expect(close).toBeDefined();
    // Must identify the raw, not rely on whatever happens to be active.
    const identifies = close.args.id === 101 || close.args.name === 'shot.CR2';
    expect(identifies).toBe(true);
    expect(close.args.save).toBe(false);
  });

  it('refuses when the open-document check cannot be answered', async () => {
    // Failing OPEN here would write a sidecar behind a possibly-open document,
    // which is the exact silent no-op the guard exists to prevent.
    for (const opts of [{ listThrows: true }, { listErrors: true }, { listMalformed: true }]) {
      const host = fakeHost(opts);
      const r = await callTool(tools(host), 'ps_develop_raw', {
        file_path: raw,
        basic: { exposure: 1 },
      });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain('Refusing to write a sidecar blind');
      expect(readdirSync(dir)).toEqual(['shot.CR2']);
    }
  });

  it('refuses when the close fails, rather than writing anyway', async () => {
    const host = fakeHost({ openDocs: [raw], closeErrors: true });
    const r = await callTool(tools(host), 'ps_develop_raw', {
      file_path: raw,
      basic: { exposure: 1 },
      force_reopen: true,
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('Could not close');
    expect(readdirSync(dir)).toEqual(['shot.CR2']);
    expect(host.calls.some((c) => c.name === 'ps_open_document')).toBe(false);
  });

  it('validates BEFORE closing anything', async () => {
    // Ordering matters: a validation failure arriving after a close would mean
    // the document's unsaved edits were discarded for an edit that never ran.
    const host = fakeHost({ openDocs: [raw] });
    const r = await callTool(tools(host), 'ps_develop_raw', {
      file_path: raw,
      force_reopen: true,
      curve: {
        curve: [
          [0, 0],
          [300, 10],
        ],
      },
    });
    expect(r.isError).toBe(true);
    expect(host.calls.some((c) => c.name === 'ps_close_document')).toBe(false);
  });

  it('backs up the previous sidecar on mode=apply — the mode that discards it', async () => {
    const sidecar = join(dir, 'shot.xmp');
    writeFileSync(sidecar, REAL_SIDECAR);
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      mode: 'apply',
      basic: { exposure: -1 },
    });
    const sc = r.structuredContent as Record<string, unknown>;
    expect(sc.sidecar_created).toBe(false);
    expect(readFileSync(sc.backup_path as string, 'utf8')).toBe(REAL_SIDECAR);
  });

  it('refuses a misspelled setting instead of dropping it', async () => {
    // validateArgs builds nested objects from DECLARED properties only, so an
    // unrecognised key would be stripped before the handler saw it.
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      basic: { exposure: 1, exposre: 2 },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('basic.exposre');
  });

  it('refuses a relative file_path', async () => {
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: 'shot.CR2',
      basic: { exposure: 1 },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('"file_path" must be an absolute path');
  });

  it('completes settings Camera Raw would ignore, and reports doing so', async () => {
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      crop: { crop_top: 0.1, crop_bottom: 0.9 },
    });
    const sc = r.structuredContent as Record<string, unknown>;
    expect((sc.settings_written as Record<string, unknown>).has_crop).toBe(true);
    expect((sc.settings_completed as string[]).join(' ')).toContain('has_crop');
  });

  it('refuses a temperature pinned under a non-Custom white balance', async () => {
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: raw,
      basic: { temperature: 8000, white_balance: 'Daylight' },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('white_balance="Custom"');
  });
});

describe('ps_develop_raw — exported helpers', () => {
  const prev = process.env.EDITMAMEI_ACR_SETTINGS_DIR;
  afterEach(() => {
    if (prev === undefined) delete process.env.EDITMAMEI_ACR_SETTINGS_DIR;
    else process.env.EDITMAMEI_ACR_SETTINGS_DIR = prev;
  });

  it('presetRoot honours the override', () => {
    process.env.EDITMAMEI_ACR_SETTINGS_DIR = '/somewhere/else';
    expect(presetRoot()).toBe('/somewhere/else');
  });

  it("presetRoot points at Adobe's real location for this platform", () => {
    delete process.env.EDITMAMEI_ACR_SETTINGS_DIR;
    // Separator-agnostic: this is the one assertion that must hold on both
    // platforms, and Windows returns backslashes.
    const root = presetRoot().replace(/[\\/]/g, '/');
    expect(root.endsWith('Adobe/CameraRaw/Settings')).toBe(true);
    if (process.platform === 'darwin') {
      expect(root).toContain('Library/Application Support');
    }
  });

  it('listPresets returns nothing for a directory that does not exist', async () => {
    expect(await listPresets(join(tmpdir(), 'definitely-not-here-' + Date.now()))).toEqual([]);
  });

  it('collectChanges ignores groups the caller did not pass', () => {
    expect(collectChanges({}).fields).toEqual({});
  });
});

describe('ps_develop_raw — HEIC is refused, not silently no-opped', () => {
  let dir: string;
  const tools = (host = fakeHost()) => createRawDevelopTools(host.invokeTool);
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'develop-raw-h-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('refuses a HEIC and explains that the sidecar would never be read', async () => {
    // Measured: a HEIC at -3 and +3 EV renders identically, because Photoshop
    // opens it through a path that never consults the sidecar. Accepting it
    // would write a file that does nothing — on a very common format.
    const heic = join(dir, 'photo.HEIC');
    writeFileSync(heic, 'x');
    const r = await callTool(tools(), 'ps_develop_raw', {
      file_path: heic,
      basic: { exposure: 1 },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('never reads a Camera Raw sidecar');
    expect(readdirSync(dir)).toEqual(['photo.HEIC']); // nothing written
  });
});

describe('ps_develop_raw — already-open matching does not guess from the OS', () => {
  let dir: string;
  let raw: string;
  const tools = (host = fakeHost()) => createRawDevelopTools(host.invokeTool);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'develop-raw-c-'));
    raw = join(dir, 'shot.CR2');
    writeFileSync(raw, 'not-really-a-raw');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('catches an open document whose path differs only in case, on any platform', async () => {
    // Case sensitivity is a property of the VOLUME, not the OS: NTFS folds,
    // default macOS APFS folds, case-sensitive APFS does not. Folding only on
    // Windows would miss this on a normal Mac and write a sidecar behind an
    // open document — which applies nothing and reports success.
    const host = fakeHost({ openDocs: [raw.toUpperCase()] });
    const r = await callTool(tools(host), 'ps_develop_raw', {
      file_path: raw,
      basic: { exposure: 1 },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('already open');
    expect(readdirSync(dir)).toEqual(['shot.CR2']);
  });

  it('still matches exactly when the case agrees', async () => {
    const host = fakeHost({ openDocs: [raw] });
    const r = await callTool(tools(host), 'ps_develop_raw', {
      file_path: raw,
      basic: { exposure: 1 },
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain('already open');
  });
});

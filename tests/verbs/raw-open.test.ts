/**
 * A camera raw file opens in Photoshop as a 16-bit raw smart object: developed from its sidecar,
 * or with a starting pass saved in a new sidecar when it has none. Opting out takes an explicit
 * raw_setup false (or asking for Camera Raw's dialog).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import {
  forgetRawDocuments,
  isRawPath,
  openRawScript,
  rawFilePath,
  startingPass,
} from '@editmamei/verbs/families/core/photoshop.ts';
import {
  autoToneNote,
  findRawLayerScript,
  redevelopScript,
} from '@editmamei/verbs/families/adjust/photoshop.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const OPENED = { id: 812, name: 'r-1', layer: 'r', smart: true };

function harness(
  opts: { sidecar?: boolean; writeFails?: boolean; open?: Args[]; scripts?: unknown[] } = {}
) {
  const calls: { tool: string; args: Args }[] = [];
  const scripts: string[] = [];
  const queued = [...(opts.scripts ?? [])];
  const reply = (tool: string, args: Args): ToolResult => {
    if (tool === 'ps_document') {
      return { content: [], structuredContent: { documents: opts.open ?? [] } };
    }
    if (tool === 'ps_develop_raw' && args.mode === 'read') {
      return {
        content: [],
        structuredContent: opts.sidecar
          ? { settings_written: { exposure: -1 } }
          : { settings_written: {}, warning: 'No sidecar exists yet.' },
      };
    }
    if (tool === 'ps_develop_raw' && opts.writeFails) {
      return { content: [{ type: 'text', text: 'EACCES' }], isError: true };
    }
    return { content: [], structuredContent: {} };
  };
  const ctx: BindContext = {
    doc: undefined,
    has: () => true,
    invoke: async (tool, args) => {
      calls.push({ tool, args });
      return reply(tool, args);
    },
    executeScript: async (body) => {
      scripts.push(body);
      return queued.length ? queued.shift() : OPENED;
    },
  };
  return { calls, scripts, ctx };
}

const open = (args: Args, ctx: BindContext) =>
  photoshopAdapter.bindings.open_photo!.default!.run(args, ctx);
const develop = (args: Args, ctx: BindContext) =>
  photoshopAdapter.bindings.develop!.adjust_file!.run(args, ctx);
const writes = (h: ReturnType<typeof harness>) =>
  h.calls.filter((c) => c.tool === 'ps_develop_raw' && c.args.mode === 'adjust');

beforeAll(() => setPathPlatformForTests('win32'));
afterAll(() => setPathPlatformForTests(undefined));
beforeEach(() => forgetRawDocuments());

describe('open_photo on a camera raw file in Photoshop', () => {
  it('recognizes raw extensions, not rendered files', () => {
    expect(isRawPath('C:/p/a.NEF')).toBe(true);
    expect(isRawPath('C:/p/a.cr3')).toBe(true);
    expect(isRawPath('C:/p/a.jpg')).toBe(false);
    expect(isRawPath('C:/p/a.heic')).toBe(false);
  });

  it('writes a starting pass into a new sidecar when there is none, then opens a 16-bit raw smart object', async () => {
    const { calls, scripts, ctx } = harness();
    const r = await open({ file_path: 'C:\\p\\a.NEF' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['ps_document', 'ps_develop_raw', 'ps_develop_raw']);
    // The file isn't there, so its ISO is unknown: no luminance noise reduction.
    expect(calls[2].args).toEqual({
      mode: 'adjust',
      file_path: 'C:/p/a.NEF',
      auto: { auto_tone: true },
      lens: { lens_profile_enable: 1 },
      detail: {
        sharpness: 40,
        sharpen_radius: 1,
        sharpen_detail: 25,
        sharpen_masking: 10,
        luminance_noise_reduction: 0,
        color_noise_reduction: 25,
      },
      open_after: false,
    });
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain('BitsPerChannelType.SIXTEEN');
    expect(scripts[0]).toContain('app.open(new File("C:/p/a.NEF"),o,true)');
    expect(r.structuredContent).toMatchObject({
      document: 'ps:812',
      raw: {
        smart_object: true,
        bit_depth: 16,
        settings: expect.stringMatching(/^a starting pass .*ISO could not be read/),
        starting_pass: { lens_profile: true, iso: 'unknown' },
      },
    });
  });

  it('scales noise reduction and sharpening masking with the ISO', () => {
    const at = (iso: number | undefined) => startingPass(iso).summary;
    expect(at(100)).toMatchObject({
      noise_reduction: { luminance: 0, color: 25 },
      sharpening: { masking: 10 },
      iso: 100,
    });
    expect(at(800)).toMatchObject({ noise_reduction: { luminance: 10 } });
    expect(at(1000)).toMatchObject({ noise_reduction: { luminance: 20 } });
    expect(at(6400)).toMatchObject({ noise_reduction: { luminance: 40 } });
    expect(at(25600)).toMatchObject({
      noise_reduction: { luminance: 50 },
      sharpening: { masking: 60 },
    });
  });

  it('keeps an existing sidecar untouched', async () => {
    const { calls, ctx } = harness({ sidecar: true });
    const r = await open({ file_path: 'C:/p/a.NEF' }, ctx);
    expect(calls.filter((c) => c.tool === 'ps_develop_raw').map((c) => c.args.mode)).toEqual([
      'read',
    ]);
    expect((r.structuredContent as Args).raw).toMatchObject({ settings: 'its sidecar' });
  });

  it('still opens when the sidecar cannot be written, and says so', async () => {
    const { scripts, ctx } = harness({ writeFails: true });
    const r = await open({ file_path: 'C:/p/a.NEF' }, ctx);
    expect(scripts).toHaveLength(1);
    expect((r.structuredContent as Args).note).toMatch(/could not be written/);
  });

  it('honors an explicit 8 bits', async () => {
    const { scripts, ctx } = harness({ sidecar: true });
    await open({ file_path: 'C:/p/a.NEF', bit_depth: 8 }, ctx);
    expect(scripts[0]).toContain('BitsPerChannelType.EIGHT');
  });

  it('refuses a relative path before reading or writing anything', async () => {
    const h = harness();
    await expect(open({ file_path: 'p/a.NEF' }, h.ctx)).rejects.toThrow(/absolute path/);
    expect(h.calls).toEqual([]);
  });

  it('returns the open document for a file already open, writing nothing', async () => {
    const { calls, scripts, ctx } = harness({
      open: [{ id: 5, name: 'a.NEF', path: 'C:/p/a.NEF' }],
    });
    const r = await open({ file_path: 'C:/p/a.NEF' }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['ps_document']);
    expect(scripts).toEqual([]);
    expect(r.structuredContent).toMatchObject({ document: 'ps:5', already_open: true });
  });

  it('knows a raw smart object document it opened, which has no file path', async () => {
    await open({ file_path: 'C:/p/r.NEF' }, harness({ sidecar: true }).ctx);
    const again = harness({ sidecar: true, open: [{ id: 812, name: 'r-1', path: null }] });
    const r = await open({ file_path: 'c:\\p\\R.nef' }, again.ctx);
    expect(again.scripts).toEqual([]);
    expect(r.structuredContent).toMatchObject({ document: 'ps:812', already_open: true });
  });

  it('does not take another document that reused the id after a restart', async () => {
    await open({ file_path: 'C:/p/r.NEF' }, harness({ sidecar: true }).ctx);
    const again = harness({
      sidecar: true,
      open: [{ id: 812, name: 'holiday.jpg', path: 'C:/p/holiday.jpg' }],
    });
    const r = await open({ file_path: 'C:/p/r.NEF' }, again.ctx);
    expect(again.scripts).toHaveLength(1);
    expect(r.structuredContent).not.toMatchObject({ already_open: true });
  });

  it('opens the old way with raw_setup false or with Camera Raw\u2019s dialog asked for', async () => {
    for (const extra of [{ raw_setup: false }, { suppress_dialogs: false }]) {
      const { calls, scripts, ctx } = harness();
      await open({ file_path: 'C:/p/a.NEF', ...extra }, ctx);
      expect(calls[0].tool).toBe('ps_open_document');
      expect(calls.some((c) => c.tool === 'ps_develop_raw')).toBe(false);
      expect(scripts).toEqual([]);
    }
  });

  it('finds the raw that is open already with raw_setup false too', async () => {
    await open({ file_path: 'C:/p/s.NEF' }, harness({ sidecar: true }).ctx);
    const again = harness({ sidecar: true, open: [{ id: 812, name: 'r-1', path: null }] });
    const r = await open({ file_path: 'C:/p/s.NEF', raw_setup: false }, again.ctx);
    expect(r.structuredContent).toMatchObject({ document: 'ps:812', already_open: true });
    expect(again.calls.some((c) => c.tool === 'ps_open_document')).toBe(false);
  });

  it('opens a JPEG the usual way', async () => {
    const { calls, ctx } = harness();
    await open({ file_path: 'C:/p/a.jpg' }, ctx);
    expect(calls[0].tool).toBe('ps_open_document');
  });

  it('builds the open script with the path as a string literal', () => {
    expect(openRawScript('C:/p/it"s.NEF', 16)).toContain('new File("C:/p/it\\"s.NEF")');
  });

  it('turns backslashes into slashes only in a Windows path', () => {
    expect(rawFilePath('C:\\p\\a.NEF')).toBe('C:/p/a.NEF');
    setPathPlatformForTests('darwin');
    try {
      expect(rawFilePath('/Users/x/a\\b.NEF')).toBe('/Users/x/a\\b.NEF');
    } finally {
      setPathPlatformForTests('win32');
    }
  });
});

describe('develop adjust_file on a raw open_photo opened', () => {
  const opened = async () => {
    await open({ file_path: 'C:/p/r.NEF' }, harness({ sidecar: true }).ctx);
    return [{ id: 812, name: 'r-1', path: null }];
  };

  it('finds the raw layer, then writes the sidecar, then develops that layer again', async () => {
    const docs = await opened();
    const h = harness({
      sidecar: true,
      open: docs,
      scripts: [
        { found: true, layer_id: 4, filters: false },
        { layer: 'r', reframed: false, mask: true },
      ],
    });
    const r = await develop({ op: 'adjust_file', file_path: 'C:/p/r.NEF', exposure: -0.5 }, h.ctx);
    expect(writes(h).map((c) => c.args)).toEqual([
      expect.objectContaining({ mode: 'adjust', file_path: 'C:/p/r.NEF', open_after: false }),
    ]);
    expect(h.scripts).toHaveLength(2);
    expect(h.scripts[0]).toContain('"r.nef"');
    expect(h.scripts[1]).toContain('ref(4)');
    expect(h.scripts[1]).toContain('old.remove()');
    expect(r.structuredContent).toMatchObject({ document: 'ps:812', redeveloped: true });
  });

  it('writes nothing when the raw layer has Smart Filters', async () => {
    const docs = await opened();
    const h = harness({
      sidecar: true,
      open: docs,
      scripts: [{ found: true, layer_id: 4, filters: true }],
    });
    await expect(
      develop({ op: 'adjust_file', file_path: 'C:/p/r.NEF', exposure: -0.5 }, h.ctx)
    ).rejects.toThrow(/Smart Filters.*Nothing was written/);
    expect(writes(h)).toEqual([]);
    expect(h.scripts).toHaveLength(1);
  });

  it('develops the file the usual way when its raw layer is gone', async () => {
    const docs = await opened();
    const h = harness({
      sidecar: true,
      open: docs,
      scripts: [{ found: false, reason: 'missing' }],
    });
    await develop(
      { op: 'adjust_file', file_path: 'C:/p/r.NEF', exposure: -0.5, open_after: false },
      h.ctx
    );
    // open_after false never looks for the open document.
    expect(h.scripts).toEqual([]);
    const h2 = harness({ sidecar: true, open: docs, scripts: [{ found: false }] });
    await develop({ op: 'adjust_file', file_path: 'C:/p/r.NEF', exposure: -0.5 }, h2.ctx);
    expect(h2.scripts).toHaveLength(1);
    expect(writes(h2)).toHaveLength(1);
    expect(writes(h2)[0].args.open_after).toBeUndefined();
  });

  it('develops the file the usual way once its document is closed, without a script', async () => {
    await opened();
    const h = harness({ sidecar: true, open: [] });
    await develop({ op: 'adjust_file', file_path: 'C:/p/r.NEF', exposure: -0.5 }, h.ctx);
    expect(h.scripts).toEqual([]);
    expect(writes(h)).toHaveLength(1);
  });

  it('lists no documents for a raw file this session never opened', async () => {
    const h = harness({ sidecar: true });
    await develop(
      { op: 'adjust_file', file_path: 'C:/p/other.NEF', exposure: -0.5, open_after: false },
      h.ctx
    );
    expect(h.calls.map((c) => c.tool)).toEqual(['ps_develop_raw']);
  });

  it('looks in groups and reads layers without selecting them', () => {
    const s = findRawLayerScript(7, 'C:/p/r.NEF');
    expect(s).toContain("L.typename==='LayerSet'){scan(L)");
    expect(s).toContain("r.putIdentifier(c('Lyr '),L.id)");
    expect(s).not.toContain('activeLayer');
    expect(s).toContain("hasKey(t('filterFX'))");
  });

  it('keeps the layer hidden if it was, its mask and its bounds, and undoes a failed place', () => {
    const s = redevelopScript(7, 4, 'C:/p/r.NEF');
    expect(s).toContain("d.putBoolean(c('MkVs'),false)");
    expect(s).toContain("var shown=od.getBoolean(c('Vsbl'))");
    expect(s).toContain('nl.visible=shown');
    expect(s).toContain("t('boundsNoMask')");
    expect(s).toContain("md.putEnumerated(c('Usng'),c('UsrM'),c('RvlS'))");
    expect(s).toContain('catch(e){try{nl.remove();}catch(e2){}throw e;}');
    expect(s).not.toContain('doc.activeLayer=');
  });

  it('notes that a tone slider replaces Auto’s value when Auto is on', () => {
    const w = (s: Args): ToolResult => ({
      content: [],
      structuredContent: { settings_written: s },
    });
    expect(autoToneNote({ exposure: -1 }, w({ auto_tone: true, exposure: -1 }))).toMatch(
      /exposure replaced Auto/
    );
    expect(autoToneNote({ exposure: -1 }, w({ exposure: -1 }))).toBeUndefined();
    expect(autoToneNote({ vibrance: 10 }, w({ auto_tone: true }))).toBeUndefined();
    expect(autoToneNote({ exposure: -1, auto_tone: true }, w({ auto_tone: true }))).toBeUndefined();
  });
});

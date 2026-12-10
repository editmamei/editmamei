import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { RAW_DEVELOP_CALL_BUDGET_MS } from '@editmamei/utils/operation-timeouts.ts';
import {
  developAndOpen,
  givenSettings,
  rawDevelopersHere,
  setRawMachine,
  withCameraRawReport,
} from '@editmamei/verbs/raw-develop.ts';
import { verbBudgetMs } from '@editmamei/verbs/module.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { VerbError, type BindContext } from '@editmamei/verbs/types.ts';
import { resetVersionLabels } from '@editmamei/raw/libraw.ts';
import {
  FAKE_DISCOVER,
  FAKE_DT,
  FAKE_RT,
  FAKE_TOOLS,
  fakeLibRaw,
} from '../fixtures/fake-libraw.ts';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
afterEach(() => {
  setRawMachine(undefined);
  resetVersionLabels();
});

/** A raw file on disk, and optionally settings files beside it. */
function photo(sidecars: string[] = []): string {
  const d = mkdtempSync(join(tmpdir(), 'em-rawverb-'));
  dirs.push(d);
  const p = join(d, 'harbor.NEF').replace(/\\/g, '/');
  writeFileSync(p, Buffer.alloc(64, 1));
  for (const s of sidecars) writeFileSync(`${p}${s}`, '[Exposure]\nCompensation=0\n');
  return p;
}

/** This machine, with the given programs installed (default: both) and the engine's LibRaw. */
function machine(programs: string[] = [FAKE_DT, FAKE_RT], libraw = true) {
  const fake = fakeLibRaw();
  setRawMachine(() => ({
    discover: {
      ...FAKE_DISCOVER,
      isFile: (p) => programs.includes(p) || existsSync(p),
    },
    libraw: libraw ? FAKE_TOOLS : undefined,
    run: fake.run,
  }));
  return fake;
}

const opened = (doc: string): ToolResult => ({
  content: [{ type: 'text', text: 'opened' }],
  structuredContent: { document: doc },
});

/** Records what the TIFF hook saw: the file must exist while the editor opens it. */
function tiffHook(doc = 'gimp:4') {
  const seen: { path: string; existed: boolean }[] = [];
  return {
    seen,
    openTiff: async (tiff: string) => {
      seen.push({ path: tiff, existed: existsSync(tiff) });
      return opened(doc);
    },
  };
}

const text = (r: ToolResult) => r.content.map((c) => ('text' in c ? c.text : '')).join('\n');
const sc = (r: ToolResult) => r.structuredContent as Record<string, unknown>;
const dev = (r: ToolResult) => sc(r).raw_developer as Record<string, unknown>;

describe('developAndOpen outside Photoshop', () => {
  it('develops with darktable first, opens the TIFF, and names the developer', async () => {
    const fake = machine();
    const hook = tiffHook();
    const r = await developAndOpen({ file_path: photo() }, 'gimp', hook);
    expect(hook.seen).toHaveLength(1);
    expect(hook.seen[0].existed).toBe(true);
    expect(hook.seen[0].path).toMatch(/[\\/]harbor\.tiff?$/);
    expect(fake.calls.some((c) => c.program === FAKE_DT && c.args[0] !== '--version')).toBe(true);
    expect(sc(r)).toMatchObject({ document: 'gimp:4', bit_depth: 16 });
    expect(dev(r)).toMatchObject({ used: 'darktable', reason: 'first_installed' });
    expect(dev(r).others).toEqual(['rawtherapee', 'libraw']);
    expect(text(r)).toContain('Raw developer:');
    expect(text(r)).toContain('Tell the user which raw developer was used.');
  });

  it('lets a RawTherapee .pp3 beside the photo pick RawTherapee, and applies it', async () => {
    const fake = machine();
    const r = await developAndOpen({ file_path: photo(['.pp3']) }, 'gimp', tiffHook());
    expect(dev(r)).toMatchObject({ used: 'rawtherapee', reason: 'sidecar' });
    expect(dev(r).sidecar).toMatch(/harbor\.NEF\.pp3$/);
    expect(fake.calls.some((c) => c.program === FAKE_RT && c.args[0] !== '-v')).toBe(true);
  });

  it('passes darktable over for exposure, and RawTherapee takes it', async () => {
    machine();
    const r = await developAndOpen({ file_path: photo(), exposure: 0.5 }, 'gimp', tiffHook());
    expect(dev(r).used).toBe('rawtherapee');
    expect(dev(r).passed_over).toEqual([{ developer: 'darktable', settings: ['exposure'] }]);
    expect(text(r)).toContain('darktable was passed over');
    expect(sc(r).settings).toMatchObject({ exposure: 0.5 });
  });

  it('runs the developer the call names', async () => {
    const fake = machine();
    const r = await developAndOpen(
      { file_path: photo(), developer: 'libraw', bit_depth: 8 },
      'gimp',
      tiffHook()
    );
    expect(dev(r)).toMatchObject({ used: 'libraw', reason: 'asked' });
    expect(sc(r).bit_depth).toBe(8);
    expect(fake.calls.some((c) => c.program === FAKE_TOOLS.decode)).toBe(true);
  });

  it('refuses with the verb’s field names, never the developer’s', async () => {
    machine([FAKE_DT], false);
    const e = await developAndOpen({ file_path: photo(), exposure: 1 }, 'gimp', tiffHook()).catch(
      (x: unknown) => x
    );
    expect(e).toBeInstanceOf(VerbError);
    expect((e as VerbError).code).toBe('unsupported_field');
    expect((e as VerbError).message).toContain('exposure');
  });

  it('refuses Camera Raw outside Photoshop, and a file that isn’t raw', async () => {
    machine();
    await expect(
      developAndOpen({ file_path: photo(), developer: 'camera_raw' }, 'gimp', tiffHook())
    ).rejects.toThrow('editor photoshop');
    await expect(
      developAndOpen({ file_path: 'C:/p/a.jpg' }, 'gimp', tiffHook())
    ).rejects.toMatchObject({ code: 'bad_input' });
  });
});

describe('developAndOpen in Photoshop', () => {
  it('uses Camera Raw and lists the other developers', async () => {
    machine();
    const calls: Record<string, unknown>[] = [];
    const r = await developAndOpen({ file_path: photo(), exposure: 0.3 }, 'photoshop', {
      cameraRaw: async (a) => {
        calls.push(a);
        return opened('ps:7');
      },
      openTiff: () => {
        throw new Error('Camera Raw opens the raw itself');
      },
    });
    expect(calls).toHaveLength(1);
    expect(dev(r)).toMatchObject({ used: 'camera_raw', reason: 'editor' });
    expect(dev(r).others).toEqual(['darktable', 'rawtherapee', 'libraw']);
  });

  it('runs another developer when asked, opening its TIFF', async () => {
    machine();
    const hook = tiffHook('ps:9');
    const r = await developAndOpen({ file_path: photo(), developer: 'rawtherapee' }, 'photoshop', {
      cameraRaw: async () => opened('ps:1'),
      ...hook,
    });
    expect(hook.seen).toHaveLength(1);
    expect(dev(r)).toMatchObject({ used: 'rawtherapee', reason: 'asked' });
    expect(dev(r).others).toContain('camera_raw');
  });
});

describe('the Camera Raw report on open_photo', () => {
  it('names Camera Raw and the developers that could redo it', () => {
    machine([FAKE_RT], false);
    const r = withCameraRawReport(opened('ps:2'));
    expect(dev(r)).toMatchObject({ used: 'camera_raw', others: ['rawtherapee'] });
  });

  it('leaves an already-open document and an error alone', () => {
    machine();
    const already: ToolResult = { ...opened('ps:2'), structuredContent: { already_open: true } };
    expect(withCameraRawReport(already)).toBe(already);
    const err: ToolResult = { content: [], isError: true };
    expect(withCameraRawReport(err)).toBe(err);
  });

  it('lists Camera Raw first only with Photoshop', () => {
    machine([FAKE_DT], true);
    expect(rawDevelopersHere(true)).toEqual(['camera_raw', 'darktable', 'libraw']);
    expect(rawDevelopersHere(false)).toEqual(['darktable', 'libraw']);
  });
});

describe('givenSettings', () => {
  it('counts only settings that ask for something', () => {
    expect(
      givenSettings({ white_balance: 'as_shot', exposure: 0, highlight_recovery: 'blend' })
    ).toEqual([]);
    expect(
      givenSettings({ white_balance: 'auto', exposure: 1, lens_profile: true, use_sidecar: true })
    ).toEqual(['white_balance', 'exposure', 'lens_profile', 'use_sidecar']);
  });
});

/** A broker that answers the editor's open with a document. */
function brokerCtx(answers: Record<string, ToolResult>, has: string[]) {
  const sent: { tool: string; args: Record<string, unknown> }[] = [];
  const ctx: BindContext = {
    has: (n) => has.includes(n),
    invoke: async (tool, args) => {
      sent.push({ tool, args });
      return answers[tool] ?? { content: [] };
    },
  };
  return { ctx, sent };
}

describe('the bindings', () => {
  it('GIMP open_photo develops a raw file instead of handing it to GIMP’s loader', async () => {
    machine();
    const { ctx, sent } = brokerCtx(
      { gimp_open_document: { content: [], structuredContent: { image: 5 } } },
      ['gimp_open_document']
    );
    const r = await gimpAdapter.bindings.open_photo!.default!.run({ file_path: photo() }, ctx);
    expect(sent).toHaveLength(1);
    expect(String(sent[0].args.file_path)).toMatch(/\.tiff?$/);
    expect(sc(r)).toMatchObject({ document: 'gimp:5' });
    expect(dev(r).used).toBe('darktable');
  });

  it('GIMP develop open_raw takes settings', async () => {
    machine();
    const { ctx } = brokerCtx(
      { gimp_open_document: { content: [], structuredContent: { image: 6 } } },
      ['gimp_open_document']
    );
    const r = await gimpAdapter.bindings.develop!.open_raw!.run(
      { file_path: photo(), highlight_recovery: 'rebuild' },
      ctx
    );
    expect(dev(r).used).toBe('rawtherapee');
    expect(sc(r).settings).toMatchObject({ highlight_recovery: 'rebuild' });
  });

  it('Photoshop develop open_raw opens another developer’s TIFF and finds its document', async () => {
    machine();
    const p = photo();
    const { ctx, sent } = brokerCtx({}, ['ps_open_document', 'ps_document', 'ps_develop_raw']);
    const answered: BindContext = {
      ...ctx,
      invoke: async (tool, args) => {
        const r = await ctx.invoke(tool, args);
        if (tool !== 'ps_document') return r;
        const opened = sent.find((s) => s.tool === 'ps_open_document');
        return {
          content: [],
          structuredContent: { documents: [{ id: 11, path: String(opened?.args.file_path) }] },
        };
      },
    };
    const r = await photoshopAdapter.bindings.develop!.open_raw!.run(
      { file_path: p, developer: 'darktable' },
      answered
    );
    expect(sent.map((s) => s.tool)).toEqual(['ps_open_document', 'ps_document']);
    expect(sent[0].args.bit_depth).toBe(16);
    expect(sc(r)).toMatchObject({ document: 'ps:11' });
    expect(dev(r).used).toBe('darktable');
  });

  it('both refuse 32 bits', async () => {
    machine();
    const { ctx } = brokerCtx({}, []);
    await expect(
      photoshopAdapter.bindings.develop!.open_raw!.run({ file_path: photo(), bit_depth: 32 }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
    await expect(
      gimpAdapter.bindings.develop!.open_raw!.run({ file_path: photo(), bit_depth: 32 }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });
});

describe('verb budgets', () => {
  it('gives develop and open_photo the raw develop budget', () => {
    const adapters = [photoshopAdapter, gimpAdapter];
    expect(verbBudgetMs(adapters, undefined, 'develop')).toBeGreaterThanOrEqual(
      RAW_DEVELOP_CALL_BUDGET_MS
    );
    expect(verbBudgetMs(adapters, undefined, 'open_photo')).toBeGreaterThanOrEqual(
      RAW_DEVELOP_CALL_BUDGET_MS
    );
  });

  it('is the longest op, a host op included; none longer than the default leaves it unset', () => {
    const run = async () => ({ content: [] });
    const a = {
      editor: 'gimp' as const,
      presenceTool: 'gimp_ping',
      bindings: {
        v: { x: { tool: 'nothing_listed', run }, y: { tool: 't', run, budgetMs: 90_000 } },
      },
    };
    expect(verbBudgetMs([a as never], undefined, 'v')).toBe(90_000);
    expect(verbBudgetMs([a as never], { h: { budgetMs: 200_000 } }, 'v')).toBe(200_000);
    expect(verbBudgetMs([a as never], undefined, 'other')).toBeUndefined();
  });
});

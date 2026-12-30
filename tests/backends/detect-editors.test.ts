import { describe, it, expect, vi, afterEach } from 'vitest';
import { Logger } from '@editmamei/utils/logger.ts';

// Mocks the GIMP detector module so `resolveBootEditors`' env/gimp_path
// wiring can be observed without ever touching the real filesystem — the
// module-level mock also stands in for `detectEditors`' own default detector
// (both live in the same module graph as `detect-editors.ts`'s import).
vi.mock('@editmamei/backends/gimp/detect.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@editmamei/backends/gimp/detect.ts')>();
  return { ...actual, detectGimp: vi.fn(actual.detectGimp) };
});

import {
  detectEditors,
  resolveEditorRegistration,
  resolveBootEditors,
  moduleToolFitsEditors,
  photoCraftAllowed,
  EDITOR_NEUTRAL_TOOLS,
  type DetectEditorsResult,
} from '@editmamei/backends/detect-editors.ts';
import { detectGimp } from '@editmamei/backends/gimp/detect.ts';
import type { GimpInstall } from '@editmamei/backends/gimp/detect.ts';
import type { Settings } from '@editmamei/core/settings.ts';

const SAMPLE_INSTALL: GimpInstall = {
  source: 'conventional',
  path: 'C:\\Program Files\\GIMP 3\\bin\\gimp-console-3.exe',
  launch: { command: 'C:\\Program Files\\GIMP 3\\bin\\gimp-console-3.exe', args: [] },
};

describe('detectEditors', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the GIMP install when the probe resolves well within budget', async () => {
    const result = await detectEditors({ budgetMs: 1000, detectGimp: async () => SAMPLE_INSTALL });
    expect(result).toEqual({ gimp: SAMPLE_INSTALL, timedOut: false });
  });

  it('reports gimp:null when the probe rejects/misses', async () => {
    const result = await detectEditors({ budgetMs: 1000, detectGimp: async () => null });
    expect(result).toEqual({ gimp: null, timedOut: false });
  });

  it('times out within the budget, leaving gimp at its not-found default', async () => {
    vi.useFakeTimers();
    const neverResolves = new Promise<never>(() => {
      /* a probe that hangs — simulates a slow filesystem query */
    });

    const resultPromise = detectEditors({ budgetMs: 750, detectGimp: () => neverResolves });

    await vi.advanceTimersByTimeAsync(750);
    const result = await resultPromise;

    expect(result.timedOut).toBe(true);
    expect(result.gimp).toBeNull();
  });

  it('honors a custom budgetMs', async () => {
    vi.useFakeTimers();
    const neverResolves = new Promise<never>(() => {});

    const resultPromise = detectEditors({ budgetMs: 20, detectGimp: () => neverResolves });

    await vi.advanceTimersByTimeAsync(20);
    const result = await resultPromise;

    expect(result).toEqual({ gimp: null, timedOut: true });
  });

  it('does not mutate the returned result after the timer fires later than the winning probe', async () => {
    vi.useFakeTimers();
    const result = await (async () => {
      const p = detectEditors({ budgetMs: 50, detectGimp: async () => SAMPLE_INSTALL });
      // Let the microtask queue settle the (already-resolved) probe before
      // the fake timer would fire.
      await vi.advanceTimersByTimeAsync(0);
      return p;
    })();
    expect(result.timedOut).toBe(false);

    // Advance well past budgetMs. If the timeout's setTimeout callback were
    // still live and mutating a shared result object, this would flip
    // timedOut to true on the object the caller already holds.
    await vi.advanceTimersByTimeAsync(1000);
    expect(result.timedOut).toBe(false);
  });
});

describe('resolveEditorRegistration', () => {
  const FOUND: DetectEditorsResult = { gimp: SAMPLE_INSTALL, timedOut: false };
  const NOT_FOUND: DetectEditorsResult = { gimp: null, timedOut: false };
  const TIMED_OUT: DetectEditorsResult = { gimp: null, timedOut: true };

  it('auto: GIMP found -> both register (Photoshop is never conditional on detection)', () => {
    expect(resolveEditorRegistration(FOUND, 'auto')).toEqual({
      registerPhotoshop: true,
      registerGimp: true,
      registerPhotoCraft: true,
      gimpInstall: SAMPLE_INSTALL,
      gimpDetectionTimedOut: false,
    });
  });

  it('auto: GIMP not found -> ps_* only', () => {
    expect(resolveEditorRegistration(NOT_FOUND, 'auto')).toEqual({
      registerPhotoshop: true,
      registerGimp: false,
      registerPhotoCraft: true,
      gimpInstall: null,
      gimpDetectionTimedOut: false,
    });
  });

  it('auto: GIMP detection timed out -> ps_* only (treated the same as not found; Photoshop registers regardless either way)', () => {
    expect(resolveEditorRegistration(TIMED_OUT, 'auto')).toEqual({
      registerPhotoshop: true,
      registerGimp: false,
      registerPhotoCraft: true,
      gimpInstall: null,
      // 'auto' never registers gimp_* with a null install in the first
      // place, so there is nothing for GimpBackend to retry — always false
      // outside the 'gimp' pin, regardless of what detection itself did.
      gimpDetectionTimedOut: false,
    });
  });

  it("pin 'photoshop' always registers ps_* only, regardless of GIMP detection", () => {
    for (const detected of [FOUND, NOT_FOUND, TIMED_OUT]) {
      expect(resolveEditorRegistration(detected, 'photoshop')).toEqual({
        registerPhotoshop: true,
        registerGimp: false,
        registerPhotoCraft: false,
        gimpInstall: null,
        gimpDetectionTimedOut: false,
      });
    }
  });

  it("pin 'photocraft' leaves Photoshop and GIMP out, whatever was detected", () => {
    for (const detected of [FOUND, NOT_FOUND, TIMED_OUT]) {
      expect(resolveEditorRegistration(detected, 'photocraft')).toEqual({
        registerPhotoshop: false,
        registerGimp: false,
        registerPhotoCraft: true,
        gimpInstall: null,
        gimpDetectionTimedOut: false,
      });
    }
  });

  it("pin 'gimp' always registers gimp_* and NEVER ps_*, regardless of detection — even with no install found", () => {
    expect(resolveEditorRegistration(NOT_FOUND, 'gimp')).toEqual({
      registerPhotoshop: false,
      registerGimp: true,
      registerPhotoCraft: false,
      gimpInstall: null,
      gimpDetectionTimedOut: false,
    });
    expect(resolveEditorRegistration(FOUND, 'gimp')).toEqual({
      registerPhotoshop: false,
      registerGimp: true,
      registerPhotoCraft: false,
      gimpInstall: SAMPLE_INSTALL,
      gimpDetectionTimedOut: false,
    });
  });

  it("pin 'gimp' + a detection timeout carries gimpDetectionTimedOut: true — a rushed miss, not a permanent one", () => {
    expect(resolveEditorRegistration(TIMED_OUT, 'gimp')).toEqual({
      registerPhotoshop: false,
      registerGimp: true,
      registerPhotoCraft: false,
      gimpInstall: null,
      gimpDetectionTimedOut: true,
    });
  });

  it("pin 'gimp' + gimpToolsAllowed: false falls back to ps_* only, with a logged warning — a build with the surface registered but zero gimp_* tools actually shipped is nearly empty otherwise", () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      expect(resolveEditorRegistration(FOUND, 'gimp', false)).toEqual({
        registerPhotoshop: true,
        registerGimp: false,
        registerPhotoCraft: false,
        gimpInstall: null,
        gimpDetectionTimedOut: false,
      });
      expect(warnSpy).toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("pin 'gimp' + gimpToolsAllowed: true (or omitted) registers GIMP normally — the default preserves today's behavior for every existing call site", () => {
    expect(resolveEditorRegistration(FOUND, 'gimp', true)).toEqual(
      resolveEditorRegistration(FOUND, 'gimp')
    );
  });

  it("gimpToolsAllowed is never consulted outside the 'gimp' pin — auto/photoshop ignore it", () => {
    for (const pin of ['auto', 'photoshop'] as const) {
      expect(resolveEditorRegistration(FOUND, pin, false)).toEqual(
        resolveEditorRegistration(FOUND, pin, true)
      );
    }
  });

  it("photoshopCanRun: false turns 'auto' into the 'gimp' pin, including its timeout flag and its fallback, and keeps PhotoCraft", () => {
    for (const detected of [NOT_FOUND, TIMED_OUT]) {
      expect(resolveEditorRegistration(detected, 'auto', true, false)).toEqual({
        ...resolveEditorRegistration(detected, 'gimp'),
        registerPhotoCraft: true,
      });
    }
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      expect(resolveEditorRegistration(FOUND, 'auto', false, false).registerPhotoshop).toBe(true);
      expect(resolveEditorRegistration(FOUND, 'auto', false, false).registerPhotoCraft).toBe(true);
      expect(resolveEditorRegistration(FOUND, 'gimp', false, false).registerPhotoCraft).toBe(false);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('photoshopCanRun: false never overrides an explicit pin', () => {
    for (const pin of ['photoshop', 'gimp'] as const) {
      expect(resolveEditorRegistration(FOUND, pin, true, false)).toEqual(
        resolveEditorRegistration(FOUND, pin)
      );
    }
  });

  it('lets PhotoCraft load on auto and on its own pin, unless EDITMAMEI_PHOTOCRAFT says otherwise', () => {
    const pins = ['auto', 'photoshop', 'gimp', 'photocraft'] as const;
    const allowed = (env: Record<string, string>) => pins.map((p) => photoCraftAllowed(p, env));
    expect(allowed({})).toEqual([true, false, false, true]);
    expect(allowed({ EDITMAMEI_PHOTOCRAFT: ' ' })).toEqual([true, false, false, true]);
    for (const on of ['auto', 'headless', 'bridge', '1'])
      expect(allowed({ EDITMAMEI_PHOTOCRAFT: on })).toEqual([true, true, true, true]);
    for (const off of ['off', '0', 'false', 'NO'])
      expect(allowed({ EDITMAMEI_PHOTOCRAFT: off })).toEqual([false, false, false, false]);
  });

  it("defaults the pin to 'auto' when omitted", () => {
    expect(resolveEditorRegistration(FOUND)).toEqual(resolveEditorRegistration(FOUND, 'auto'));
  });

  it('a Photoshop detection false-negative can never remove the Photoshop tools (the settled safety invariant)', () => {
    // There is no "photoshop found" input to this function at all any more
    // — this test exists to make that invariant explicit and future-proof:
    // no matter what GIMP detection says, registerPhotoshop is true unless
    // the pin is literally 'gimp'.
    for (const detected of [FOUND, NOT_FOUND, TIMED_OUT]) {
      for (const pin of ['auto', 'photoshop'] as const) {
        expect(resolveEditorRegistration(detected, pin).registerPhotoshop).toBe(true);
      }
    }
  });
});

function makeSettings(over: Partial<Settings> = {}): Settings {
  return {
    telemetry: { usage: true, diagnostics: false, install_id: 'a'.repeat(32) },
    privacy: { send_previews_to_llm: true },
    automation: { allow_execute_script: true, allow_adobe_generative_credits: true },
    ps_path: null,
    update_check: true,
    editor: 'auto',
    gimp_path: null,
    ...over,
  };
}

describe('resolveBootEditors', () => {
  afterEach(() => {
    vi.mocked(detectGimp).mockClear();
    vi.mocked(detectGimp).mockReset();
  });

  it('runs detection and folds it through resolveEditorRegistration using the settings pin', async () => {
    const detectEditorsFn = vi.fn(async () => ({ gimp: SAMPLE_INSTALL, timedOut: false }));
    const result = await resolveBootEditors({
      settings: makeSettings({ editor: 'auto' }),
      env: {},
      detectEditorsFn,
      platform: 'win32',
    });
    expect(detectEditorsFn).toHaveBeenCalledOnce();
    expect(result).toEqual({
      registerPhotoshop: true,
      registerGimp: true,
      registerPhotoCraft: true,
      gimpInstall: SAMPLE_INSTALL,
      gimpDetectionTimedOut: false,
    });
  });

  it('EDITMAMEI_EDITOR env overrides the settings-file pin', async () => {
    const detectEditorsFn = vi.fn(async () => ({ gimp: SAMPLE_INSTALL, timedOut: false }));
    const result = await resolveBootEditors({
      settings: makeSettings({ editor: 'auto' }),
      env: { EDITMAMEI_EDITOR: 'gimp' },
      detectEditorsFn,
    });
    expect(result.registerPhotoshop).toBe(false);
    expect(result.registerGimp).toBe(true);
  });

  it("EDITMAMEI_GIMP_PATH overrides detectGimp's env, ahead of the settings gimp_path field", async () => {
    vi.mocked(detectGimp).mockResolvedValue(null);
    await resolveBootEditors({
      settings: makeSettings({ gimp_path: 'C:/from-settings/gimp-console.exe' }),
      env: { EDITMAMEI_GIMP_PATH: 'C:/from-env/gimp-console.exe' },
    });
    expect(detectGimp).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({ EDITMAMEI_GIMP_PATH: 'C:/from-env/gimp-console.exe' }),
      })
    );
  });

  it('falls back to the settings gimp_path field when EDITMAMEI_GIMP_PATH is unset', async () => {
    vi.mocked(detectGimp).mockResolvedValue(null);
    await resolveBootEditors({
      settings: makeSettings({ gimp_path: 'C:/from-settings/gimp-console.exe' }),
      env: {},
    });
    expect(detectGimp).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({ EDITMAMEI_GIMP_PATH: 'C:/from-settings/gimp-console.exe' }),
      })
    );
  });

  it('hands the configured path on as gimpPathOverride, so a later re-detect honours it too', async () => {
    const detectEditorsFn = vi.fn(async () => ({ gimp: null, timedOut: true }));
    const fromEnv = await resolveBootEditors({
      settings: makeSettings({ gimp_path: 'C:/from-settings/gimp-console.exe' }),
      env: { EDITMAMEI_GIMP_PATH: 'C:/from-env/gimp-console.exe' },
      detectEditorsFn,
    });
    expect(fromEnv.gimpPathOverride).toBe('C:/from-env/gimp-console.exe');
    const fromSettings = await resolveBootEditors({
      settings: makeSettings({ gimp_path: 'C:/from-settings/gimp-console.exe' }),
      env: {},
      detectEditorsFn,
    });
    expect(fromSettings.gimpPathOverride).toBe('C:/from-settings/gimp-console.exe');
    const unset = await resolveBootEditors({ settings: makeSettings(), env: {}, detectEditorsFn });
    expect(unset).not.toHaveProperty('gimpPathOverride');
  });

  it('builds no override at all when neither EDITMAMEI_GIMP_PATH nor gimp_path is set — detectGimp runs with its own defaults', async () => {
    vi.mocked(detectGimp).mockResolvedValue(null);
    await resolveBootEditors({ settings: makeSettings({ gimp_path: null }), env: {} });
    expect(detectGimp).toHaveBeenCalledWith();
  });

  it('treats an EMPTY EDITMAMEI_GIMP_PATH as unset — the settings gimp_path field still applies', async () => {
    vi.mocked(detectGimp).mockResolvedValue(null);
    await resolveBootEditors({
      settings: makeSettings({ gimp_path: 'C:/from-settings/gimp-console.exe' }),
      env: { EDITMAMEI_GIMP_PATH: '' },
    });
    expect(detectGimp).toHaveBeenCalledWith(
      expect.objectContaining({
        env: expect.objectContaining({ EDITMAMEI_GIMP_PATH: 'C:/from-settings/gimp-console.exe' }),
      })
    );
  });

  it("on Linux, 'auto' registers gimp_* only; macOS and Windows keep both", async () => {
    const detectEditorsFn = vi.fn(async () => ({ gimp: SAMPLE_INSTALL, timedOut: false }));
    const boot = (platform: typeof process.platform, editor: Settings['editor'] = 'auto') =>
      resolveBootEditors({
        settings: makeSettings({ editor }),
        env: {},
        detectEditorsFn,
        platform,
      });
    expect(await boot('linux')).toEqual({
      registerPhotoshop: false,
      registerGimp: true,
      registerPhotoCraft: true,
      gimpInstall: SAMPLE_INSTALL,
      gimpDetectionTimedOut: false,
    });
    for (const platform of ['win32', 'darwin'] as const) {
      expect((await boot(platform)).registerPhotoshop).toBe(true);
    }
    // An explicit pin is the user's own instruction and still wins on Linux.
    expect((await boot('linux', 'photoshop')).registerPhotoshop).toBe(true);
  });

  it("threads gimpDetectionTimedOut through to the final decision when pinned to 'gimp'", async () => {
    const detectEditorsFn = vi.fn(async () => ({ gimp: null, timedOut: true }));
    const result = await resolveBootEditors({
      settings: makeSettings({ editor: 'gimp' }),
      env: {},
      detectEditorsFn,
    });
    expect(result).toEqual({
      registerPhotoshop: false,
      registerGimp: true,
      registerPhotoCraft: false,
      gimpInstall: null,
      gimpDetectionTimedOut: true,
    });
  });
});

describe('moduleToolFitsEditors', () => {
  it('keeps every module tool when the Photoshop surface registers', () => {
    for (const name of ['ps_compose', 'ps_make_video', 'gimp_compose']) {
      expect(moduleToolFitsEditors(name, true)).toBe(true);
    }
  });

  it('without the Photoshop surface, drops ps_* tools but keeps gimp_* and the editor-neutral ones', () => {
    expect(moduleToolFitsEditors('ps_compose', false)).toBe(false);
    expect(moduleToolFitsEditors('ps_plan_edit', false)).toBe(false);
    expect(moduleToolFitsEditors('gimp_compose', false)).toBe(true);
    expect(moduleToolFitsEditors('ps_make_video', false)).toBe(true);
    // Named without a prefix, but it runs only in Photoshop.
    expect(moduleToolFitsEditors('execute_script', false)).toBe(false);
    expect(moduleToolFitsEditors('execute_script', true)).toBe(true);
  });

  it('keeps the editor-neutral tools on every boot', () => {
    for (const name of ['make_graphic', 'make_video', 'make_sound', 'make_font', 'list_folder'])
      expect(moduleToolFitsEditors(name, false)).toBe(true);
  });

  it('lists only ps_* names as editor-neutral, starting with the video tool', () => {
    expect(EDITOR_NEUTRAL_TOOLS.has('ps_make_video')).toBe(true);
    for (const name of EDITOR_NEUTRAL_TOOLS) expect(name.startsWith('ps_')).toBe(true);
  });
});

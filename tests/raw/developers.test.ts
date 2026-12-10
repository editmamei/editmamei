import { describe, expect, it } from 'vitest';
import {
  RawPickError,
  developerReport,
  installedDevelopers,
  pickDeveloper,
  sidecarsBeside,
  type PickInput,
  type RawDeveloperId,
} from '@editmamei/raw/developers.ts';
import { FAKE_DISCOVER, FAKE_TOOLS } from '../fixtures/fake-libraw.ts';

const ALL: RawDeveloperId[] = ['camera_raw', 'darktable', 'rawtherapee', 'libraw'];
const input = (over: Partial<PickInput> = {}): PickInput => ({
  editor: 'gimp',
  settings: [],
  available: new Set(ALL),
  sidecars: {},
  ...over,
});
const refusal = (over: Partial<PickInput>): RawPickError => {
  try {
    pickDeveloper(input(over));
  } catch (e) {
    if (e instanceof RawPickError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
};

describe('pickDeveloper: the rule', () => {
  it('uses Camera Raw in Photoshop, whatever sits beside the photo', () => {
    const p = pickDeveloper(
      input({ editor: 'photoshop', sidecars: { darktable: '/p/a.nef.xmp' } })
    );
    expect(p).toMatchObject({ developer: 'camera_raw', reason: 'editor' });
    expect(p.others).toEqual(['darktable', 'rawtherapee', 'libraw']);
  });

  it('never offers Camera Raw outside Photoshop', () => {
    const p = pickDeveloper(input());
    expect(p.developer).toBe('darktable');
    expect(p.others).not.toContain('camera_raw');
  });

  it('lets the photo decide: the developer whose edits sit beside it', () => {
    const p = pickDeveloper(input({ sidecars: { rawtherapee: '/p/a.nef.pp3' } }));
    expect(p).toMatchObject({ developer: 'rawtherapee', reason: 'sidecar' });
  });

  it('ignores the photo’s edits when use_sidecar is false', () => {
    const p = pickDeveloper(
      input({ sidecars: { rawtherapee: '/p/a.nef.pp3' }, sidecarsOff: true })
    );
    expect(p).toMatchObject({ developer: 'darktable', reason: 'first_installed' });
  });

  it('prefers darktable, then RawTherapee, then the built-in LibRaw', () => {
    expect(pickDeveloper(input()).developer).toBe('darktable');
    expect(pickDeveloper(input({ available: new Set(['rawtherapee', 'libraw']) })).developer).toBe(
      'rawtherapee'
    );
    expect(pickDeveloper(input({ available: new Set(['libraw']) }))).toMatchObject({
      developer: 'libraw',
      reason: 'built_in',
    });
  });

  it('passes over a developer that can’t take a setting, and says so', () => {
    const p = pickDeveloper(input({ settings: ['exposure'] }));
    expect(p.developer).toBe('rawtherapee');
    expect(p.passedOver).toEqual([{ developer: 'darktable', settings: ['exposure'] }]);
  });

  it('keeps a white balance only Camera Raw has to Camera Raw', () => {
    expect(
      pickDeveloper(
        input({ editor: 'photoshop', settings: ['white_balance'], cameraRawOnlyWhiteBalance: true })
      ).developer
    ).toBe('camera_raw');
    const e = refusal({ settings: ['white_balance'], cameraRawOnlyWhiteBalance: true });
    expect(e.fields).toEqual(['white_balance']);
  });

  it('refuses a setting no developer here takes, naming what each takes', () => {
    const e = refusal({ settings: ['exposure'], available: new Set(['darktable']) });
    expect(e.fields).toEqual(['exposure']);
    expect(e.message).toContain('darktable takes use_sidecar');
  });

  it('refuses when nothing can develop raw here', () => {
    expect(refusal({ available: new Set() }).message).toContain('No raw developer can run here');
  });
});

describe('pickDeveloper: a developer the call names', () => {
  it('runs it, listing the others', () => {
    const p = pickDeveloper(input({ asked: 'libraw' }));
    expect(p).toMatchObject({ developer: 'libraw', reason: 'asked' });
    expect(p.others).toEqual(['darktable', 'rawtherapee']);
  });

  it('refuses one that isn’t installed, or Camera Raw outside Photoshop', () => {
    expect(refusal({ asked: 'rawtherapee', available: new Set(['libraw']) }).fields).toEqual([
      'developer',
    ]);
    const cr = refusal({ asked: 'camera_raw' });
    expect(cr.fields).toEqual(['developer']);
    expect(cr.message).toContain('editor photoshop');
  });

  it('refuses one that can’t take a setting the call gives', () => {
    const e = refusal({ asked: 'darktable', settings: ['exposure', 'lens_profile'] });
    expect(e.fields).toEqual(['exposure', 'lens_profile']);
  });
});

describe('developerReport', () => {
  it('names the developer, why, what was passed over and what else could run', () => {
    const pick = pickDeveloper(input({ settings: ['exposure'] }));
    const r = developerReport(pick, 'RawTherapee 5.11', '/p/a.nef.pp3');
    expect(r.text).toContain('Raw developer: RawTherapee 5.11');
    expect(r.text).toContain('applied /p/a.nef.pp3');
    expect(r.text).toContain('darktable was passed over');
    expect(r.text).toContain('the first developer here that takes the settings given');
    expect(r.text).toContain('developer=<darktable|libraw>');
    expect(r.text).toMatch(/Tell the user which raw developer was used\.$/);
    expect(r.record).toMatchObject({
      used: 'rawtherapee',
      program: 'RawTherapee 5.11',
      reason: 'first_installed',
      sidecar: '/p/a.nef.pp3',
      others: ['darktable', 'libraw'],
    });
  });

  it('leaves out the alternatives line when there are none', () => {
    const pick = pickDeveloper(input({ available: new Set(['libraw']) }));
    const text = developerReport(pick, 'LibRaw', undefined).text;
    expect(text).not.toContain('Also available');
    expect(text).toContain('no other raw developer is installed');
  });
});

describe('what is on this machine', () => {
  it('finds the installed programs and the engine’s LibRaw', () => {
    expect(
      installedDevelopers({ discover: FAKE_DISCOVER, libraw: FAKE_TOOLS }).map((d) => d.id)
    ).toEqual(['darktable', 'rawtherapee', 'libraw']);
    expect(
      installedDevelopers({
        discover: { ...FAKE_DISCOVER, isFile: () => false },
        libraw: undefined,
      })
    ).toEqual([]);
  });

  it('finds the settings files beside a photo', () => {
    const found = sidecarsBeside('/p/a.NEF', (f) => f.endsWith('.pp3'));
    expect(Object.keys(found)).toEqual(['rawtherapee']);
  });
});

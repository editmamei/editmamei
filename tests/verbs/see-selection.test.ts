/** The scripts that read the selection through a temp channel, run against a stand-in Photoshop. */
import { describe, expect, it } from 'vitest';
import { READ_SELECTION_INFO } from '@editmamei/verbs/families/core/photoshop.ts';
import { measureScript, seeScript } from '@editmamei/verbs/families/look/photoshop.ts';
import { classifyError } from '@editmamei/utils/session-log.ts';

const STEPS = ['store', 'copy', 'restore', 'resize', 'draw', 'save'] as const;
/** The steps after which the copy is open. */
const WITH_COPY: string[] = ['resize', 'draw', 'save'];
type Step = (typeof STEPS)[number];

const general = (number = 8800) =>
  Object.assign(new Error('General Photoshop error occurred.'), { number });

/**
 * Runs `body` on a photo with a selection. `fail` throws `error` at that step; with `fewStates`
 * the photo's history can't be stepped back, as when Photoshop keeps very few states.
 */
function run(
  body: string,
  {
    fail,
    error = general(),
    fewStates = false,
  }: { fail?: Step; error?: Error; fewStates?: boolean }
) {
  const at = (step: Step) => {
    if (step === fail) throw error;
  };
  const px = (n: number) => ({ as: () => n });
  const composite = ['Red', 'Green', 'Blue'].map((name) => ({ name, histogram: [1, 2] }));
  const opened = { name: 'Open' };
  const extra: { name: string; remove(): void }[] = [];
  let now: unknown = opened;
  let copyClosed = false;

  const copy = {
    bitsPerChannel: 8,
    mode: 'RGB',
    width: px(4000),
    height: px(3000),
    histogram: [1, 2],
    componentChannels: composite,
    activeChannels: composite,
    channels: { getByName: (name: string) => ({ name }) },
    artLayers: { add: () => at('draw') },
    selection: { load() {}, fill() {}, deselect() {}, selectAll() {}, select() {} },
    resizeImage: () => at('resize'),
    saveAs: () => at('save'),
    close: () => {
      copyClosed = true;
    },
  };
  const photo = {
    name: 'photo.psd',
    mode: 'DocumentMode.RGB',
    bitsPerChannel: 'BitsPerChannelType.EIGHT',
    width: px(4000),
    height: px(3000),
    componentChannels: composite,
    activeChannels: composite as unknown[],
    channels: {
      add() {
        const channel = {
          name: '',
          remove: () => {
            at('restore');
            extra.splice(extra.indexOf(channel), 1);
          },
        };
        extra.push(channel);
        photo.activeChannels = [channel];
        now = { name: 'New Channel' };
        return channel;
      },
    },
    selection: { store: () => at('store') },
    duplicate() {
      at('copy');
      return copy;
    },
    get activeHistoryState() {
      return now;
    },
    set activeHistoryState(state: unknown) {
      if (fewStates) throw general(-25920);
      now = state;
      extra.length = 0;
      photo.activeChannels = composite;
    },
  };
  const app = { activeDocument: photo as unknown };
  const names: Record<string, unknown> = {
    app,
    ActionReference: class {
      putProperty() {}
      putEnumerated() {}
    },
    charIDToTypeID: (s: string) => s,
    executeActionGet: () => ({ hasKey: () => true }),
    SolidColor: class {
      rgb = {};
    },
    JPEGSaveOptions: class {},
    File: class {},
    UnitValue: px,
    BitsPerChannelType: { EIGHT: 8 },
    DocumentMode: { RGB: 'RGB' },
    ChangeMode: {},
    ResampleMethod: {},
    ColorBlendMode: {},
    SelectionType: {},
    SaveOptions: {},
  };
  let result: unknown;
  let thrown: (Error & { number?: number }) | undefined;
  try {
    result = new Function(...Object.keys(names), body)(...Object.values(names));
  } catch (e) {
    thrown = e as Error;
  }
  return {
    result,
    thrown,
    copyClosed,
    left: extra.length,
    composite: photo.activeChannels === composite,
    active: app.activeDocument === photo,
  };
}

const see = seeScript('C:\\t\\overlay.jpg', 'C:\\t\\mask.jpg', 640);
const clean = { left: 0, composite: true, active: true };

describe('the selection picture', () => {
  it.each([false, true])(
    'leaves no channel behind, also when Photoshop keeps very few history states: %s',
    (fewStates) => {
      const r = run(see, { fewStates });
      expect(r.thrown).toBeUndefined();
      expect(r.result).toEqual({ rendered: true });
      expect(r).toMatchObject({ ...clean, copyClosed: true });
    }
  );

  it.each(STEPS.filter((s) => s !== 'restore'))(
    'names the step a general Photoshop error came from: %s',
    (fail) => {
      for (const fewStates of [false, true]) {
        const r = run(see, { fail, fewStates });
        expect(r.thrown?.message).toBe(
          `General Photoshop error occurred. (selection preview step: ${fail}; mode RGB, depth EIGHT)`
        );
        expect(r.thrown?.number).toBe(8800);
        expect(r).toMatchObject({ ...clean, copyClosed: WITH_COPY.includes(fail) });
      }
    }
  );

  it('names the step when the channel can not be taken out either, and closes the copy', () => {
    const r = run(see, { fail: 'restore', fewStates: true });
    expect(r.thrown?.message).toContain('(selection preview step: restore; mode RGB, depth EIGHT)');
    expect(r).toMatchObject({ copyClosed: true, active: true });
  });

  it('goes by the number when Photoshop speaks another language', () => {
    const error = Object.assign(new Error('Allgemeiner Photoshop-Fehler.'), { number: -25923 });
    expect(run(see, { fail: 'save', error }).thrown?.message).toContain('step: save;');
  });

  it('passes any other error on as it came', () => {
    const error = Object.assign(new Error('The disk is full.'), { number: 8000 });
    expect(run(see, { fail: 'save', error }).thrown).toBe(error);
  });

  it.each(STEPS)('has its own error class for each step: %s', (step) => {
    for (const said of ['General Photoshop error occurred.', 'It is not currently available.']) {
      expect(
        classifyError(`${said} (selection preview step: ${step}; mode RGB, depth EIGHT)`)
      ).toBe(`selection_preview_${step}_failed`);
    }
  });
});

describe('what is selected', () => {
  it('is told also when Photoshop can not step back over the channel it was measured on', () => {
    const body = READ_SELECTION_INFO.slice(READ_SELECTION_INFO.indexOf('var dh='));
    const info = { has_selection: true };
    let tried = false;
    const photo = {
      get activeHistoryState() {
        return {};
      },
      set activeHistoryState(_state: unknown) {
        tried = true;
        throw general(-25920);
      },
    };
    const told = new Function('app', 'getSelectionInfo', body)(
      { activeDocument: photo },
      () => info
    );
    expect(tried).toBe(true);
    expect(told).toBe(info);
  });
});

describe('the histogram of a selection', () => {
  it('takes its channel out when storing the selection or copying the photo fails', () => {
    for (const fail of ['store', 'copy'] as const) {
      for (const fewStates of [false, true]) {
        const r = run(measureScript([undefined], true), { fail, fewStates });
        expect(r.thrown?.number).toBe(8800);
        expect(r).toMatchObject(clean);
      }
    }
  });

  it.each([false, true])(
    'leaves no channel behind, also when Photoshop keeps very few history states: %s',
    (fewStates) => {
      const r = run(measureScript([undefined], true), { fewStates });
      expect(r.thrown).toBeUndefined();
      expect(r).toMatchObject({ ...clean, copyClosed: true });
    }
  );
});

/** The Photoshop side of place_image op=cut_out, run against a stand-in: what a failure leaves. */
import { describe, expect, it } from 'vitest';
import { copyScript, putScript } from '@editmamei/verbs/families/layers/cut-out-photoshop.ts';

/** Anything: every property and call of it is itself. */
const any: unknown = new Proxy(function () {}, {
  get: (_t, k) => (k === Symbol.toPrimitive ? () => 1 : any),
  apply: () => any,
  construct: () => any as object,
});

/** Runs a script with the documents given; the rest of Photoshop answers anything. */
function run(script: string, documents: Record<string, unknown>[]) {
  const app = { documents, activeDocument: documents[0] };
  const names = 'app ActionDescriptor ActionReference DialogModes ElementPlacement UnitValue';
  const more = 'AnchorPosition SaveOptions SelectionType charIDToTypeID stringIDToTypeID';
  const calls = 'executeAction executeActionGet';
  const globals = `${names} ${more} ${calls}`.split(' ');
  const values = globals.map((g) => (g === 'app' ? app : any));
  return new Function(...globals, script)(...values) as unknown;
}

const HOW = {
  keep: { x: 0, y: 0, width: 10, height: 10 },
  to: { x: 5, y: 5, width: 20, height: 20 },
  name: 'Dog',
};

/** A document to place in, and the temporary one, whose layer fails at the step named. */
function photos(fails?: string) {
  const layers: string[] = ['Background'];
  const placed = {
    id: 9,
    name: 'Dog',
    move: () => undefined,
    remove: () => void layers.shift(),
    resize: () => undefined,
    translate: () => undefined,
  } as Record<string, unknown>;
  if (fails) {
    placed[fails] = () => {
      throw new Error(`${fails} failed`);
    };
  }
  const to = { id: 1, activeLayer: { isBackgroundLayer: true }, layers: [placed] };
  const from = {
    id: 2,
    layers: [1],
    channels: any,
    selection: any,
    crop: () => undefined,
    activeLayer: { duplicate: () => void layers.unshift('Dog') },
  };
  return { layers, documents: [to, from] };
}

describe('placing a cut-out in Photoshop', () => {
  it('leaves the layer when everything worked', () => {
    const { layers, documents } = photos();
    run(putScript(2, 1, HOW), documents);
    expect(layers).toEqual(['Dog', 'Background']);
  });

  it.each(['resize', 'translate'])('takes the layer back when it cannot be fitted: %s', (step) => {
    const { layers, documents } = photos(step);
    expect(() => run(putScript(2, 1, HOW), documents)).toThrow(`${step} failed`);
    expect(layers).toEqual(['Background']);
  });

  it('places nothing when the group is not there', () => {
    const { layers, documents } = photos();
    expect(() => run(putScript(2, 1, { ...HOW, group: 'Pets' }), documents)).toThrow(
      'No group named "Pets".'
    );
    expect(layers).toEqual(['Background']);
  });
});

describe('the temporary copy in Photoshop', () => {
  it('is closed when the selection does not come along', () => {
    let closed = 0;
    const channels = {
      getByName: () => {
        throw new Error('no channel');
      },
    };
    const copy = { id: 3, channels, close: () => void closed++ };
    const photo = { id: 1, duplicate: () => copy };
    expect(() => run(copyScript(true), [photo])).toThrow('no channel');
    expect(closed).toBe(1);
    expect(run(copyScript(false), [photo])).toEqual({ id: 3 });
    expect(closed).toBe(1);
  });
});

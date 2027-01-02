/**
 * placeImage, run against a stand-in that places as Photoshop does: an empty pixel layer that is
 * active is used up for the picture, name and all; above any other layer a new one is made.
 */
import { describe, expect, it } from 'vitest';
import { goBuild, goCoreBinaryAvailable } from './_helpers.ts';

const px = (n: number) => ({ as: () => n });
let ids = 0;

class Layer {
  typename = 'ArtLayer';
  isBackgroundLayer = false;
  id = ++ids;
  parent!: Holder;
  constructor(
    public name: string,
    public kind: string,
    public size: number
  ) {}
  get bounds() {
    return [px(0), px(0), px(this.size), px(this.size)];
  }
  remove() {
    this.parent.layers.splice(this.parent.layers.indexOf(this), 1);
  }
  move(to: Layer) {
    this.remove();
    to.parent.put(this, to.parent.layers.indexOf(to));
  }
}

class Holder {
  layers: Layer[] = [];
  artLayers = {
    add: () => {
      const l = this.put(new Layer('Layer 1', 'NORMAL', 0), 0);
      this.select(l);
      return l;
    },
  };
  constructor(private select: (l: Layer) => void) {}
  put(l: Layer, at: number) {
    this.layers.splice(at, 0, l);
    l.parent = this;
    return l;
  }
}

type Photoshop = { usesUpEmpty?: boolean; fails?: boolean };

/** `active` in a group of its own, over a photo. */
function place(script: string, active: Layer, { usesUpEmpty = true, fails = false }: Photoshop) {
  const doc = {
    typename: 'Document',
    activeLayer: active,
    get activeHistoryState() {
      const was = [...group.layers];
      return () => {
        group.layers = was;
        doc.activeLayer = active;
      };
    },
    set activeHistoryState(back: () => void) {
      back();
    },
  };
  const group = new Holder((l) => (doc.activeLayer = l));
  group.put(new Layer('Photo', 'NORMAL', 50), 0);
  group.put(active, 0);
  const given: Record<string, unknown> = {
    app: {
      documents: [doc],
      activeDocument: doc,
      charIDToTypeID: (s: string) => s,
      stringIDToTypeID: (s: string) => s,
    },
    stringIDToTypeID: (s: string) => s,
    File: class {
      exists = true;
    },
    ActionDescriptor: class {
      putPath() {}
      putEnumerated() {}
      putUnitDouble() {}
      putObject() {}
    },
    ActionReference: class {
      putProperty() {}
      putEnumerated() {}
    },
    executeActionGet: () => ({ hasKey: () => false }),
    executeAction: () => {
      if (fails) throw new Error('Could not place the document');
      const on = doc.activeLayer;
      const picture = new Layer('picture', 'SMARTOBJECT', 20);
      group.put(picture, group.layers.indexOf(on));
      if (usesUpEmpty && on.kind === 'NORMAL' && on.size === 0) on.remove();
      doc.activeLayer = picture;
    },
    DialogModes: { NO: 'NO' },
    LayerKind: { NORMAL: 'NORMAL' },
    ElementPlacement: { PLACEBEFORE: 'PLACEBEFORE' },
    __kindOf: (l: Layer) => l.kind,
  };
  let error: Error | undefined;
  let result: { layerName?: string } | undefined;
  try {
    result = new Function(...Object.keys(given), script)(...Object.values(given));
  } catch (e) {
    error = e as Error;
  }
  return { result, error, names: group.layers.map((l) => l.name), active: doc.activeLayer.name };
}

const empty = () => new Layer('For the logo', 'NORMAL', 0);

describe.skipIf(!goCoreBinaryAvailable)('placing a picture in Photoshop', () => {
  const build = () => goBuild('placeImage', { filePath: 'C:/p/picture.png', x: 0, y: 0 });

  it('leaves an active empty layer in place, right under the picture', async () => {
    const r = place(await build(), empty(), {});
    expect(r.error).toBeUndefined();
    expect(r.names).toEqual(['picture', 'For the logo', 'Photo']);
    expect([r.active, r.result?.layerName]).toEqual(['picture', 'picture']);
  });

  it('leaves no helper layer when Photoshop did not use it', async () => {
    const r = place(await build(), empty(), { usesUpEmpty: false });
    expect(r.names).toEqual(['picture', 'For the logo', 'Photo']);
    expect(r.active).toBe('picture');
  });

  it('leaves the layers as they were when the picture cannot be placed', async () => {
    const r = place(await build(), empty(), { fails: true });
    expect(r.error?.message).toBe('Could not place the document');
    expect(r.names).toEqual(['For the logo', 'Photo']);
    expect(r.active).toBe('For the logo');
  });

  it.each([
    ['a photo', new Layer('Sky', 'NORMAL', 50)],
    ['an adjustment', new Layer('Curves 1', 'CURVES', 0)],
  ])('adds no helper layer over %s', async (_what, active) => {
    const script = await build();
    const before = ids;
    const r = place(script, active, {});
    expect(r.names).toEqual(['picture', active.name, 'Photo']);
    // The photo under it and the picture are the only layers made.
    expect(ids - before).toBe(2);
  });
});

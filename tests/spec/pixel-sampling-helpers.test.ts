/**
 * Behavior of the pixel-sampling and selection-info helpers, run against a
 * minimal fake of the Photoshop DOM (no Photoshop needed).
 */

import { describe, it, expect } from 'vitest';
import {
  getSelectionInfo,
  restoreCompositeChannel,
  selectionTypeHelpers,
} from '@editmamei/api/extendscript/_helpers.ts';

const LayerKind = { NORMAL: 'LayerKind.NORMAL', SMARTOBJECT: 'LayerKind.SMARTOBJECT' };

interface FakeLayer {
  typename: string;
  id: number;
  kind?: string;
  visible: boolean;
  layers?: FakeLayer[];
}

const art = (id: number, kind: string, visible = true): FakeLayer => ({
  typename: 'ArtLayer',
  id,
  kind,
  visible,
});

// A layer whose .kind getter throws, like Clarity/Dehaze and Grain layers.
const unreadable = (id: number): FakeLayer => {
  const l: FakeLayer = { typename: 'ArtLayer', id, visible: true };
  Object.defineProperty(l, 'kind', {
    get() {
      throw new Error('Internal error');
    },
  });
  return l;
};

// Selecting a hidden layer makes it visible, as Photoshop does.
function makeDoc(layers: FakeLayer[], active: FakeLayer) {
  let current = active;
  return {
    layers,
    get activeLayer() {
      return current;
    },
    set activeLayer(l: FakeLayer) {
      current = l;
      l.visible = true;
    },
  };
}

function load() {
  const kindOf = (l: FakeLayer) => {
    try {
      return l.kind;
    } catch {
      return 'LayerKind.CLARITYDEHAZE';
    }
  };
  return new Function(
    'LayerKind',
    'SelectionType',
    '__kindOf',
    `${selectionTypeHelpers}; return { beginPixelSampling: beginPixelSampling, endPixelSampling: endPixelSampling };`
  )(LayerKind, {}, kindOf) as {
    beginPixelSampling: (doc: unknown) => unknown;
    endPixelSampling: (doc: unknown, prev: unknown) => void;
  };
}

describe('beginPixelSampling / endPixelSampling', () => {
  it('does not throw on a Clarity-style layer and picks a pixel layer below it', () => {
    const { beginPixelSampling, endPixelSampling } = load();
    const clarity = unreadable(1);
    const bg = art(2, LayerKind.NORMAL);
    const doc = makeDoc([clarity, bg], clarity);
    const prev = beginPixelSampling(doc);
    expect(doc.activeLayer).toBe(bg);
    endPixelSampling(doc, prev);
    expect(doc.activeLayer).toBe(clarity);
  });

  it('treats an active Smart Object as pixel-bearing and leaves it active', () => {
    const { beginPixelSampling } = load();
    const so = art(1, LayerKind.SMARTOBJECT);
    const bg = art(2, LayerKind.NORMAL);
    const doc = makeDoc([so, bg], so);
    expect(beginPixelSampling(doc)).toBeNull();
    expect(doc.activeLayer).toBe(so);
  });

  it('can pick a visible Smart Object as the sampling layer', () => {
    const { beginPixelSampling } = load();
    const adj = art(1, 'LayerKind.BRIGHTNESSCONTRAST');
    const so = art(2, LayerKind.SMARTOBJECT);
    const doc = makeDoc([adj, so], adj);
    beginPixelSampling(doc);
    expect(doc.activeLayer).toBe(so);
  });

  it('puts a hidden layer back to hidden after sampling', () => {
    const { beginPixelSampling, endPixelSampling } = load();
    const hiddenAdj = art(1, 'LayerKind.BRIGHTNESSCONTRAST', false);
    const bg = art(2, LayerKind.NORMAL);
    const doc = makeDoc([hiddenAdj, bg], hiddenAdj);
    const prev = beginPixelSampling(doc);
    endPixelSampling(doc, prev);
    expect(doc.activeLayer).toBe(hiddenAdj);
    expect(hiddenAdj.visible).toBe(false);
  });

  it('returns null and leaves the doc alone when no pixel layer is visible', () => {
    const { beginPixelSampling } = load();
    const adj = art(1, 'LayerKind.BRIGHTNESSCONTRAST');
    const doc = makeDoc([adj, art(2, LayerKind.NORMAL, false)], adj);
    expect(beginPixelSampling(doc)).toBeNull();
    expect(doc.activeLayer).toBe(adj);
  });
});

describe('getSelectionInfo early returns restore the composite channel', () => {
  function run(opts: { hasFsel: boolean; bounds?: number[] }) {
    let slct = 0;
    const px = (n: number) => ({ as: () => n });
    const doc = {
      mode: 'DocumentMode.RGB',
      width: px(100),
      height: px(100),
      selection: { bounds: (opts.bounds ?? [0, 0, 0, 0]).map(px) },
    };
    const app = {
      documents: { length: 1 },
      activeDocument: doc,
      charIDToTypeID: (s: string) => s,
      executeActionGet: () => ({ hasKey: () => opts.hasFsel }),
      executeAction: (id: string) => {
        if (id === 'slct') slct++;
      },
    };
    class Fake {
      putProperty() {}
      putEnumerated() {}
      putReference() {}
    }
    const fn = new Function(
      'app',
      'ActionReference',
      'ActionDescriptor',
      'DialogModes',
      'SelectionType',
      `${getSelectionInfo}; return getSelectionInfo();`
    );
    const info = fn(app, Fake, Fake, { NO: 0 }, {}) as Record<string, unknown>;
    return { info, slct };
  }

  it('restores on the no-selection early return', () => {
    const { info, slct } = run({ hasFsel: false });
    expect(info.has_selection).toBe(false);
    expect(slct).toBe(1);
  });

  it('restores on the zero-area early return', () => {
    const { info, slct } = run({ hasFsel: true, bounds: [5, 5, 5, 5] });
    expect(info).toMatchObject({ has_selection: false, empty_selection: true });
    expect(slct).toBe(1);
  });

  it('ships the restore helper alongside', () => {
    expect(getSelectionInfo).toContain('function restoreCompositeChannel');
    expect(restoreCompositeChannel).toContain('slct');
  });
});

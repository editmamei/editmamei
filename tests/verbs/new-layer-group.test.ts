/**
 * A new layer goes into its group as the layer just made, never by its name: an older layer can
 * have the same one. The scripts run here against a small stand-in for Photoshop's layer stack.
 */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { photoshopCore } from '@editmamei/verbs/families/core/photoshop.ts';
import { photoshopText } from '@editmamei/verbs/families/text/photoshop.ts';
import type { BindContext, Binding } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;
type Refuses = 'throws' | 'stays';

class Layer {
  grouped = false;
  parent!: Holder;
  constructor(
    readonly id: number,
    public name: string,
    readonly typename: string,
    private refuses?: Refuses
  ) {}
  remove() {
    this.parent.layers.splice(this.parent.layers.indexOf(this), 1);
  }
  move(to: Layer, where: string) {
    // Photoshop takes a group only beside a layer.
    if (where === 'INSIDE' && this.typename === 'LayerSet') throw new Error('Illegal Argument');
    if (this.refuses === 'throws') throw new Error('Move is not available');
    if (this.refuses === 'stays') return;
    this.remove();
    if (where === 'INSIDE') (to as Group).put(this);
    else to.parent.put(this, to.parent.layers.indexOf(to));
  }
}

interface Holder {
  layers: Layer[];
  put(l: Layer, at?: number): Layer;
}

class Group extends Layer implements Holder {
  layers: Layer[] = [];
  artLayers = { add: () => this.put(new Layer(900, 'Layer 9', 'ArtLayer')) };
  constructor(id: number, name: string) {
    super(id, name, 'LayerSet');
  }
  get layerSets() {
    return this.layers.filter((l) => l instanceof Group);
  }
  put(l: Layer, at = 0) {
    this.layers.splice(at, 0, l);
    l.parent = this;
    return l;
  }
}

/**
 * Top first: the "Edits" group with the "Inner" group in it, then an older layer. Each tool but
 * ps_group and the setters makes a layer on top with the older one's name.
 */
function photoshop(made: { refuses?: Refuses; group?: boolean; selected?: boolean } = {}) {
  const top = new Group(1, 'document');
  const edits = new Group(10, 'Edits – sky');
  const inner = new Group(11, 'Inner');
  const older = new Layer(20, 'Curves 1', 'ArtLayer');
  top.put(older);
  top.put(edits);
  edits.put(inner);
  const doc = {
    typename: 'Document',
    layers: top.layers,
    layerSets: top.layerSets,
    activeLayer: older as Layer,
    activeHistoryState: {},
  };
  const calls: { tool: string; args: Args }[] = [];
  const bodies: string[] = [];
  const ctx: BindContext = {
    doc: undefined,
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      if (
        ['ps_add_adjustment_layer', 'ps_add_fill_layer', 'ps_shape'].includes(tool) ||
        copies(tool)
      ) {
        doc.activeLayer = top.put(
          made.group
            ? new Group(30, older.name)
            : new Layer(30, older.name, 'ArtLayer', made.refuses)
        );
      }
      return { content: [], structuredContent: { layer_name: doc.activeLayer.name } };
    },
    executeScript: async (body) => {
      bodies.push(body);
      if (body.includes('return {group:'))
        return made.selected && doc.activeLayer instanceof Group
          ? { group: doc.activeLayer.name }
          : {};
      if (!body.includes('layerSets')) return { name: doc.activeLayer.name };
      const run = new Function('app', 'ElementPlacement', body);
      return run({ activeDocument: doc }, { INSIDE: 'INSIDE', PLACEBEFORE: 'PLACEBEFORE' });
    },
  };
  return { ctx, calls, bodies, doc, top, edits, inner, older };
}
const copies = (tool: string) => tool === 'ps_copy_to_new_layer';

const GROUP = 'edits - Sky';
const region = { x: 0, y: 0, width: 10, height: 10 };
const makers: [string, Binding, Args][] = [
  [
    'add_adjustment',
    photoshopCore.add_adjustment!.vibrance!,
    { type: 'vibrance', vibrance: 20, group: GROUP },
  ],
  [
    'layer copy_selection',
    photoshopCore.layer!.copy_selection!,
    { op: 'copy_selection', group: GROUP },
  ],
  [
    'fill color_layer',
    photoshopAdjust.fill!.color_layer!,
    { op: 'color_layer', color: '#336699', group: GROUP },
  ],
  ['shape', photoshopText.shape!.rectangle!, { op: 'rectangle', region, group: GROUP }],
];

describe('a new layer that goes into a group in Photoshop', () => {
  it.each(makers)(
    '%s moves the layer it made, not an older one of that name',
    async (_n, b, args) => {
      const ps = photoshop();
      await b.run(args, ps.ctx);
      expect(ps.edits.layers.map((l) => l.id)).toEqual([30, 11]);
      expect(ps.top.layers.map((l) => l.id)).toEqual([10, 20]);
      expect(ps.doc.activeLayer.id).toBe(30);
      expect(ps.calls.map((c) => c.tool)).not.toContain('ps_group');
      // No script finds it by that name either.
      expect(ps.bodies.join()).not.toContain('Curves 1');
    }
  );

  it('goes into a group inside a group', async () => {
    const ps = photoshop();
    await makers[1]![1].run({ op: 'copy_selection', group: 'Inner' }, ps.ctx);
    expect(ps.inner.layers.map((l) => l.id)).toEqual([30]);
  });

  it('moves a copied group too, and leaves no helper layer', async () => {
    const ps = photoshop({ group: true });
    await makers[1]![1].run(makers[1]![2], ps.ctx);
    expect(ps.edits.layers.map((l) => l.id)).toEqual([30, 11]);
    expect(ps.doc.activeLayer.id).toBe(30);
  });

  it('copies no selection from a group, which Photoshop would copy whole', async () => {
    const ps = photoshop({ selected: true });
    ps.doc.activeLayer = ps.edits;
    await expect(makers[1]![1].run({ op: 'copy_selection' }, ps.ctx)).rejects.toThrow(
      '"Edits – sky" is a group, and Photoshop would copy all of it, not the selected part: name one of its layers in layer. Nothing was edited.'
    );
    expect(ps.calls).toEqual([]);
    // One layer in it is taken.
    ps.doc.activeLayer = ps.older;
    await makers[1]![1].run({ op: 'copy_selection' }, ps.ctx);
    expect(ps.calls.map((c) => c.tool)).toEqual(['ps_copy_to_new_layer']);
  });

  it.each(['throws', 'stays'] as const)(
    'fails when the move %s, back where it was',
    async (refuses) => {
      const ps = photoshop({ refuses });
      const before = ps.doc.activeHistoryState;
      await expect(makers[1]![1].run(makers[1]![2], ps.ctx)).rejects.toThrow(
        refuses === 'throws'
          ? 'Move is not available'
          : 'did not move "Curves 1" into "Edits – sky"'
      );
      expect(ps.top.layers.map((l) => l.id)).toEqual([30, 10, 20]);
      expect(ps.doc.activeHistoryState).toBe(before);
      expect(ps.doc.activeLayer.id).toBe(30);
    }
  );

  it('says so when the failed move could not be put back either', async () => {
    const ps = photoshop({ refuses: 'throws' });
    Object.defineProperty(ps.doc, 'activeHistoryState', {
      get: () => ({}),
      set: () => {
        throw new Error('That state is gone');
      },
    });
    await expect(makers[1]![1].run(makers[1]![2], ps.ctx)).rejects.toThrow(
      'Move is not available. The document could not be put back and may be partly changed.'
    );
  });
});

/**
 * createGroup and moveLayerToGroup, run against a stand-in document that refuses the moves
 * Photoshop refuses: a group with ElementPlacement.INSIDE, and a group into one it holds.
 */
import { describe, expect, it } from 'vitest';
import { goBuild, goCoreBinaryAvailable } from './_helpers.ts';

/** A layer by name, or a group as [name, its layers top first]. */
type Tree = string | [string, Tree[]];

class ArtLayer {
  typename = 'ArtLayer';
  visible = true;
  parent!: { layers: ArtLayer[] };
  constructor(public name: string) {}
  get siblings() {
    return this.parent.layers;
  }
  remove() {
    this.siblings.splice(this.siblings.indexOf(this), 1);
  }
  move(to: ArtLayer, where: string) {
    if (this.name === 'Stuck') throw new Error('Move is not available');
    if (where === 'INSIDE') {
      if (this instanceof LayerSet) throw new Error('Illegal Argument');
      this.remove();
      (to as LayerSet).put(this, 0);
      return;
    }
    for (let up: unknown = to; up instanceof ArtLayer; up = up.parent) {
      if (up === this) throw new Error('Move is not available');
    }
    this.remove();
    const beside = to.parent as LayerSet;
    beside.layers.splice(beside.layers.indexOf(to), 0, this);
    this.parent = beside;
  }
}

class LayerSet extends ArtLayer {
  override typename = 'LayerSet';
  layers: ArtLayer[] = [];
  artLayers = {
    add: () => {
      const l = new ArtLayer('Layer 1');
      this.put(l, 0);
      this.doc.activeLayer = l;
      return l;
    },
  };
  constructor(
    name: string,
    private doc: { activeLayer: ArtLayer }
  ) {
    super(name);
  }
  put(l: ArtLayer, at: number) {
    this.layers.splice(at, 0, l);
    l.parent = this;
  }
}

/** Runs `script` on a document of `tree` with `active` selected. */
function run(script: string, tree: Tree[], active: string, hidden: string[] = []) {
  let selected: ArtLayer;
  const doc = {
    get activeLayer() {
      return selected;
    },
    // Selecting a hidden layer shows it.
    set activeLayer(l: ArtLayer) {
      selected = l;
      l.visible = true;
    },
    get layers() {
      return root.layers;
    },
    get activeHistoryState() {
      const save = (g: LayerSet): (() => void) => {
        const layers = [...g.layers];
        const inner = layers.filter((l) => l instanceof LayerSet).map((l) => save(l as LayerSet));
        return () => {
          g.layers = [];
          layers.forEach((l, i) => g.put(l, i));
          inner.forEach((f) => f());
        };
      };
      const back = save(root);
      // Photoshop can bring back an older selection than the one the state was read with.
      return () => {
        back();
        selected = root.layers[0]!;
      };
    },
    set activeHistoryState(state: () => void) {
      state();
    },
  };
  const root = new LayerSet('', doc);
  const all: ArtLayer[] = [];
  const build = (into: LayerSet, list: Tree[]) => {
    for (const t of list) {
      const l = typeof t === 'string' ? new ArtLayer(t) : new LayerSet(t[0], doc);
      into.put(l, into.layers.length);
      all.push(l);
      if (typeof t !== 'string') build(l as LayerSet, t[1]);
    }
  };
  build(root, tree);
  const named = (n: string) => all.find((l) => l.name === n)!;
  doc.activeLayer = named(active);
  for (const n of hidden) named(n).visible = false;

  class ActionDescriptor {
    name = '';
    putReference() {}
    putString(_key: string, value: string) {
      this.name = value;
    }
    putObject(_key: string, _cls: string, value: ActionDescriptor) {
      this.name = value.name;
    }
  }
  /** Photoshop makes a group inside the selected group, else above the selected layer. */
  const executeAction = (event: string, d: ActionDescriptor) => {
    expect(event).toBe('Mk  ');
    const made = new LayerSet(d.name, doc);
    if (selected instanceof LayerSet) selected.put(made, 0);
    else (selected.parent as LayerSet).put(made, selected.siblings.indexOf(selected));
    doc.activeLayer = made;
  };
  const same = (s: string) => s;
  const env = {
    app: { documents: [doc], activeDocument: doc },
    LayerSet,
    ActionDescriptor,
    ActionReference: class {
      putClass() {}
    },
    ElementPlacement: { INSIDE: 'INSIDE', PLACEBEFORE: 'PLACEBEFORE' },
    DialogModes: { NO: 'NO' },
    executeAction,
    charIDToTypeID: same,
    stringIDToTypeID: same,
  };
  const body = script.replace('context: getContextInfo()', 'context: null');
  let result: Record<string, unknown> | undefined;
  let error = '';
  try {
    result = new Function(...Object.keys(env), body)(...Object.values(env));
  } catch (e) {
    error = (e as Error).message;
  }
  const show = (list: ArtLayer[]): Tree[] =>
    list.map((l) => (l instanceof LayerSet ? [l.name, show(l.layers)] : l.name));
  return { result, error, tree: show(root.layers), active: selected!.name, named };
}

const group = (name: string, layerNames?: string[]) => goBuild('createGroup', { name, layerNames });
const into = (layerName: string, groupName: string) =>
  goBuild('moveLayerToGroup', { layerName, groupName });

describe.skipIf(!goCoreBinaryAvailable)('a new group', () => {
  it('holds the groups and layers listed, the first on top', async () => {
    const script = await group('Outer', ['Inner', 'Glow', 'Empty']);
    const r = run(script, [['Inner', ['a']], 'Glow', ['Empty', []], 'Photo'], 'Photo');
    expect(r.error).toBe('');
    expect(r.tree).toEqual([['Outer', [['Inner', ['a']], 'Glow', ['Empty', []]]], 'Photo']);
    expect(r.result).toMatchObject({ created: true, groupName: 'Outer', moved_count: 3 });
    expect(r.active).toBe('Outer');
  });

  it.each(['Inner', 'a', 'Photo'])('holds a listed group whichever is selected: %s', async (on) => {
    const script = await group('Outer', ['Inner']);
    const r = run(script, [['Inner', ['a']], 'Photo'], on);
    expect(r.error).toBe('');
    expect(r.tree).toContainEqual(['Outer', [['Inner', ['a']]]]);
  });

  it('is not made when a listed name is missing', async () => {
    const tree: Tree[] = [['Inner', ['a']], 'Photo'];
    const r = run(await group('Outer', ['Inner', 'Nope']), tree, 'Photo');
    expect(r.error).toMatch(/^Layer not found: Nope\. Have: Inner, a, Photo/);
    expect(r.tree).toEqual(tree);
  });

  it('is taken back when a layer cannot be moved', async () => {
    const tree: Tree[] = [['Inner', ['a']], 'Stuck', 'Photo'];
    const r = run(await group('Outer', ['Stuck', 'Inner']), tree, 'Photo');
    expect(r.error).toBe('Move is not available');
    expect(r.tree).toEqual(tree);
    expect(r.active).toBe('Photo');
  });

  it('is empty when no layers are listed', async () => {
    const r = run(await group('Outer'), ['Photo'], 'Photo');
    expect(r.tree).toEqual([['Outer', []], 'Photo']);
    expect(r.result).toMatchObject({ moved_count: 0 });
  });
});

describe.skipIf(!goCoreBinaryAvailable)('moving into a group', () => {
  it.each([
    ['an empty group', [], [['Inner', ['a']]]],
    ['a group with a layer', ['x'], [['Inner', ['a']], 'x']],
    [
      'a group with a group',
      [['Kid', []]],
      [
        ['Inner', ['a']],
        ['Kid', []],
      ],
    ],
  ] as [string, Tree[], Tree[]][])('puts a group on top in %s', async (_name, had, has) => {
    const script = await into('Inner', 'Outer');
    const r = run(script, [['Inner', ['a']], ['Outer', had], 'Photo'], 'Photo');
    expect(r.error).toBe('');
    expect(r.tree).toEqual([['Outer', has], 'Photo']);
    expect(r.result).toMatchObject({ moved: true, layerName: 'Inner', groupName: 'Outer' });
  });

  it('keeps the selection, and a hidden selected layer hidden', async () => {
    const script = await into('Inner', 'Outer');
    const r = run(script, [['Inner', []], ['Outer', []], 'Photo'], 'Photo', ['Photo']);
    expect(r.active).toBe('Photo');
    expect(r.named('Photo').visible).toBe(false);
  });

  it.each(['Outer', 'Kid'])('refuses to move a group into itself or its own: %s', async (to) => {
    const tree: Tree[] = [['Outer', [['Kid', []], 'x']], 'Photo'];
    const r = run(await into('Outer', to), tree, 'Photo');
    expect(r.error).toBe('Cannot move a group into itself or into a group inside it');
    expect(r.tree).toEqual(tree);
  });

  it('moves a layer', async () => {
    const r = run(await into('Glow', 'Outer'), ['Glow', ['Outer', ['x']]], 'Glow');
    expect(r.tree).toEqual([['Outer', ['Glow', 'x']]]);
  });
});

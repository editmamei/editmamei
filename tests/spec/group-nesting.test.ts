/**
 * createGroup and moveLayerToGroup, run against a stand-in document that refuses the moves
 * Photoshop refuses: a group with ElementPlacement.INSIDE, and a group into one it holds.
 */
import { describe, expect, it } from 'vitest';
import { goBuild, goCoreBinaryAvailable } from './_helpers.ts';

/** A layer by name, or a group as [name, its layers top first]. */
type Tree = string | [string, Tree[]];

let ids = 0;
let moves = 0;

class ArtLayer {
  typename = 'ArtLayer';
  id = ++ids;
  /** Its own flag; `visible` counts the groups around it too, and sets only this. */
  shown = true;
  parent!: { layers: ArtLayer[] };
  constructor(public name: string) {}
  get visible(): boolean {
    return this.shown && (!(this.parent instanceof ArtLayer) || this.parent.visible);
  }
  set visible(v: boolean) {
    this.shown = v;
  }
  get siblings() {
    return this.parent.layers;
  }
  remove() {
    this.siblings.splice(this.siblings.indexOf(this), 1);
  }
  get isBackgroundLayer() {
    return this.name === 'Background';
  }
  move(to: ArtLayer, where: string) {
    moves++;
    if (this.isBackgroundLayer) throw new Error('A background layer cannot be moved');
    if (this.name === 'Stuck') throw new Error('Move is not available');
    if (this.name === 'Still') return;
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
function run(script: string, tree: Tree[], active: string | string[], hidden: string[] = []) {
  let picked: ArtLayer[] = [];
  const doc = {
    get activeLayer() {
      return picked[0]!;
    },
    // Selecting a hidden layer shows it.
    set activeLayer(l: ArtLayer) {
      picked = [l];
      l.shown = true;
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
        picked = [root.layers[0]!];
      };
    },
    set activeHistoryState(state: () => void) {
      if (all.some((l) => l.name === 'No way back')) throw new Error('State is gone');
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
  picked = [active].flat().map(named);
  for (const n of hidden) named(n).shown = false;

  class ActionReference {
    ids: number[] = [];
    putClass() {}
    putProperty() {}
    putEnumerated() {}
    putIdentifier(_cls: string, id: number) {
      this.ids.push(id);
    }
  }
  class ActionDescriptor {
    name = '';
    ids: number[] = [];
    makeVisible = true;
    putReference(_key: string, ref: ActionReference) {
      this.ids = ref.ids;
    }
    putBoolean(key: string, value: boolean) {
      expect(key).toBe('makeVisible');
      this.makeVisible = value;
    }
    putString(_key: string, value: string) {
      this.name = value;
    }
    putObject(_key: string, _cls: string, value: ActionDescriptor) {
      this.name = value.name;
    }
  }
  const every = (g: LayerSet): ArtLayer[] =>
    g.layers.flatMap((l) => (l instanceof LayerSet ? [l, ...every(l)] : [l]));
  /** Photoshop makes a group inside the selected group, else above the selected layer. */
  const executeAction = (event: string, d: ActionDescriptor) => {
    if (event === 'selectNoLayers') {
      picked = [];
      return;
    }
    if (event === 'select') {
      picked = every(root).filter((l) => d.ids.includes(l.id));
      if (d.makeVisible) picked.forEach((l) => (l.shown = true));
      return;
    }
    expect(event).toBe('Mk  ');
    const made = new LayerSet(d.name, doc);
    const selected = picked[0];
    if (!selected) root.put(made, 0);
    else if (selected instanceof LayerSet) selected.put(made, 0);
    else (selected.parent as LayerSet).put(made, selected.siblings.indexOf(selected));
    doc.activeLayer = made;
  };
  const same = (s: string) => s;
  const env = {
    app: { documents: [doc], activeDocument: doc },
    LayerSet,
    ActionDescriptor,
    ActionReference,
    executeActionGet: () => ({
      hasKey: () => true,
      getList: () => ({
        count: picked.length,
        getReference: (i: number) => ({ getIdentifier: () => picked[i]!.id }),
      }),
    }),
    ElementPlacement: { INSIDE: 'INSIDE', PLACEBEFORE: 'PLACEBEFORE' },
    DialogModes: { NO: 'NO' },
    executeAction,
    charIDToTypeID: same,
    stringIDToTypeID: same,
  };
  const body = script.replace('context: getContextInfo()', 'context: null');
  let result: Record<string, unknown> | undefined;
  let error = '';
  moves = 0;
  try {
    result = new Function(...Object.keys(env), body)(...Object.values(env));
  } catch (e) {
    error = (e as Error).message;
  }
  const show = (list: ArtLayer[]): Tree[] =>
    list.map((l) => (l instanceof LayerSet ? [l.name, show(l.layers)] : l.name));
  return {
    result,
    error,
    tree: show(root.layers),
    moves,
    active: picked.map((l) => l.name).join(),
    named,
  };
}

const group = (name: string, layerNames?: string[], more: Record<string, unknown> = {}) =>
  goBuild('createGroup', { name, layerNames, ...more });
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
    expect(r.tree).toEqual([['Outer', [['Inner', ['a']]]], 'Photo']);
  });

  it('holds a listed group when it was to go into the active one', async () => {
    const script = await group('Outer', ['Inner'], { into_active_group: true });
    const r = run(script, [['Inner', ['a']], 'Photo'], 'Inner');
    expect(r.error).toBe('');
    expect(r.tree).toEqual([['Outer', [['Inner', ['a']]]], 'Photo']);
  });

  it('finds a listed name whatever its case and dashes', async () => {
    const r = run(
      await group('Outer', ['sky - warm']),
      [['Sky \u2014 Warm', []], 'Photo'],
      'Photo'
    );
    expect(r.tree).toEqual([['Outer', [['Sky \u2014 Warm', []]]], 'Photo']);
  });

  it.each([
    ['a layer twice', ['Photo', 'Photo'], /^layers names "Photo" twice\.$/],
    [
      'one layer in two spellings',
      ['photo', 'Photo'],
      /^"photo" and "Photo" both match the layer "Photo": .* Leave one out\.$/,
    ],
    ['a group and a layer in it', ['Inner', 'a'], /^"a" is already inside a group the list names/],
  ])('is not made when the list names %s', async (_what, layers, says) => {
    const tree: Tree[] = [['Inner', ['a']], 'Photo'];
    const r = run(await group('Outer', layers), tree, 'Photo');
    expect(r.error).toMatch(says);
    expect(r.tree).toEqual(tree);
  });

  it.each([
    ['last', ['Glow', 'Background']],
    ['first, in another case', ['background', 'Glow']],
  ])('is refused before anything moves when the Background is listed %s', async (_at, layers) => {
    const tree: Tree[] = ['Glow', 'Photo', 'Background'];
    const r = run(await group('Outer', layers), tree, 'Photo');
    expect(r.error).toBe(
      '"Background" is the Background layer, which Photoshop cannot move into a group: leave it out of layers, or list a duplicate of it instead. No group was made.'
    );
    expect(r.tree).toEqual(tree);
    expect(r.moves).toBe(0);
  });

  it('is refused when its parent has no name', async () => {
    await expect(group('New', [], { parentGroup: '' })).rejects.toThrow(
      'parent_group needs the name of a group'
    );
  });

  it('is not made when a listed name is missing', async () => {
    const tree: Tree[] = [['Inner', ['a']], 'Photo'];
    const r = run(await group('Outer', ['Inner', 'Nope']), tree, 'Photo');
    expect(r.error).toMatch(/^Layer not found: Nope\. Have: Inner, a, Photo/);
    expect(r.tree).toEqual(tree);
  });

  it.each([
    ['layer', 'Stuck'],
    ['group', ['Stuck', ['s']]],
  ] as [string, Tree][])('is taken back when a %s cannot be moved', async (_kind, stuck) => {
    const tree: Tree[] = [['Inner', ['a']], stuck, 'Photo'];
    const r = run(await group('Outer', ['Stuck', 'Inner']), tree, 'Photo', ['Photo']);
    expect(r.error).toBe('Move is not available');
    expect(r.tree).toEqual(tree);
    expect(r.active).toBe('Photo');
    expect(r.named('Photo').shown).toBe(false);
  });

  it('says so when a failed call cannot be taken back', async () => {
    const r = run(await group('Outer', ['Stuck']), ['Stuck', 'No way back'], 'Stuck');
    expect(r.error).toBe(
      'Move is not available. The document could not be put back and may be partly changed.'
    );
  });

  it('goes into its parent, not a layer or an older group of the same name', async () => {
    const script = await group('Sky', ['Sky'], { parentGroup: 'Outer' });
    const r = run(script, ['Sky', ['Sky', ['old']], ['Outer', ['x']], 'Photo'], 'Photo');
    expect(r.error).toBe('');
    expect(r.tree).toEqual([['Sky', ['old']], ['Outer', [['Sky', ['Sky']], 'x']], 'Photo']);
    expect(r.result).toMatchObject({ moved_count: 1, parent_path: ['Outer'] });
    expect(r.active).toBe('Sky');
  });

  it.each(['Outer', 'Kid'])('is not made in a parent it would hold: %s', async (parentGroup) => {
    const tree: Tree[] = [['Outer', [['Kid', []]]], 'Photo'];
    const r = run(await group('New', ['Outer'], { parentGroup }), tree, 'Photo');
    expect(r.error).toMatch(/^The new group cannot go into ".*" and also hold it/);
    expect(r.tree).toEqual(tree);
  });

  it('is not made when its parent is missing or only a layer', async () => {
    const r = run(await group('New', ['Photo'], { parentGroup: 'x' }), ['x', 'Photo'], 'Photo');
    expect(r.error).toMatch(/^Group not found: x/);
    expect(r.tree).toEqual(['x', 'Photo']);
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
    expect(r.named('Photo').shown).toBe(false);
  });

  it.each([
    ['nothing', []],
    ['several layers', ['Photo', 'Glow']],
  ] as [string, string[]][])('keeps %s selected', async (_what, on) => {
    const r = run(
      await into('Inner', 'Outer'),
      [['Inner', []], ['Outer', []], 'Photo', 'Glow'],
      on
    );
    expect(r.error).toBe('');
    expect(r.active).toBe(on.join());
  });

  it('leaves the own visibility of layers in a hidden group as it was', async () => {
    const script = await into('Inner', 'Outer');
    const tree: Tree[] = [
      ['Dark', [['Inner', []], 'off']],
      ['Outer', []],
    ];
    const out = run(script, tree, 'Inner', ['Dark']);
    expect(out.named('Inner').visible).toBe(true);
    const off = run(script, tree, 'off', ['Dark', 'off']);
    expect(off.named('off').shown).toBe(false);
    expect(off.named('Dark').shown).toBe(false);
  });

  it.each(['a layer', 'a group'])('is an error when %s silently stays put', async (what) => {
    const tree: Tree[] = [what === 'a layer' ? 'Still' : ['Still', []], ['Outer', ['x']]];
    const r = run(await into('Still', 'Outer'), tree, 'x');
    expect(r.error).toBe('Photoshop did not move "Still" into "Outer"');
    expect(r.tree).toEqual(tree);
    expect(r.active).toBe('x');
  });

  it('is taken back when Photoshop refuses the move', async () => {
    const tree: Tree[] = [['Stuck', ['s']], ['Outer', ['x']], 'Photo'];
    const r = run(await into('Stuck', 'Outer'), tree, 'Photo');
    expect(r.error).toBe('Move is not available');
    expect(r.tree).toEqual(tree);
    expect(r.active).toBe('Photo');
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

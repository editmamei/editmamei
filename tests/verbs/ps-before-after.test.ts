/** compare op=before_after in Photoshop, its script run against a stand-in Photoshop. */
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { OP_TIERS } from '@editmamei/core/op-tiers.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopLook } from '@editmamei/verbs/families/look/photoshop.ts';
import { compare } from '@editmamei/verbs/families/look/spec.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';

type Filter = { on: boolean };
type Spec = {
  name: string;
  visible?: boolean;
  adjustment?: boolean;
  filters?: boolean[];
  layers?: Spec[];
};
type Layer = {
  id: number;
  name: string;
  visible: boolean;
  typename: string;
  adjustment: boolean;
  filters?: Filter[];
  layers: Layer[];
};
type Doc = Record<string, any> & { name: string; layers: Layer[] };

const px = (n: number) => ({ as: () => n });

/** A Photoshop with one open photo. Each live edit that shows makes the picture 10 levels brighter. */
function photoshop(
  specs: Spec[],
  faults: { save?: boolean; close?: string; deafFilters?: boolean } = {}
) {
  let ids = 0;
  const layerOf = (s: Spec): Layer => ({
    id: ++ids,
    name: s.name,
    visible: s.visible !== false,
    typename: s.layers ? 'LayerSet' : 'ArtLayer',
    adjustment: s.adjustment === true,
    ...(s.filters ? { filters: s.filters.map((on) => ({ on })) } : {}),
    layers: (s.layers ?? []).map(layerOf),
  });
  const copyLayer = (l: Layer): Layer => ({
    ...l,
    id: ++ids,
    ...(l.filters ? { filters: l.filters.map((f) => ({ ...f })) } : {}),
    layers: l.layers.map(copyLayer),
  });
  const all = (ls: Layer[]): Layer[] => ls.flatMap((l) => [l, ...all(l.layers)]);
  const shown = (ls: Layer[]): number =>
    ls.reduce(
      (n, l) =>
        !l.visible
          ? n
          : n +
            (l.adjustment ? 1 : 0) +
            (l.filters ?? []).filter((f) => f.on).length +
            shown(l.layers),
      0
    );
  const docs: Doc[] = [];
  const selected: unknown[] = [];
  const saved: string[] = [];
  let targeted: number | undefined;
  const open = (name: string, layers: Layer[], size: [number, number], live: number): Doc => {
    const doc: Doc = {
      name,
      layers,
      bitsPerChannel: 16,
      mode: 'CMYK',
      width: px(size[0]),
      height: px(size[1]),
      changes: [] as string[],
      activeHistoryState: 'as it was',
      changeMode: () => doc.changes.push('mode'),
      resizeImage(w: { as(): number }, h: { as(): number }) {
        [doc.width, doc.height] = [w, h];
      },
      selection: {
        select: (corners: unknown) => selected.push(corners),
        deselect: () => doc.changes.push('deselect'),
      },
      duplicate(as: string, merged: boolean) {
        const now = merged ? shown(doc.layers) : live;
        const copy = open(
          as,
          merged ? [] : doc.layers.map(copyLayer),
          [doc.width.as(), doc.height.as()],
          now
        );
        app.activeDocument = copy;
        return copy;
      },
      saveAs(file: { path: string }) {
        if (faults.save) throw new Error('The disk is full.');
        saved.push(name);
        writeFileSync(file.path, name);
      },
      close() {
        if (faults.close === name) throw new Error('not now');
        docs.splice(docs.indexOf(doc), 1);
        app.activeDocument = docs[0];
      },
    };
    const histogram = () => {
      const counts = new Array(256).fill(0);
      counts[100 + live * 10] = 50;
      return counts;
    };
    Object.defineProperty(doc, 'histogram', { get: histogram });
    doc.componentChannels = [0, 1, 2].map(() => ({
      get histogram() {
        return histogram();
      },
    }));
    docs.push(doc);
    return doc;
  };
  const app: { activeDocument: Doc } = { activeDocument: undefined as never };
  const photo = open('photo.psd', specs.map(layerOf), [4000, 2000], 0);
  app.activeDocument = photo;

  class ActionReference {
    id?: number;
    filter?: number;
    putIdentifier(_c: string, id: number) {
      this.id = id;
    }
    putIndex(_c: string, i: number) {
      this.filter = i;
    }
    putEnumerated() {}
  }
  class ActionDescriptor {
    ref!: ActionReference;
    putReference(_c: string, r: ActionReference) {
      this.ref = r;
    }
    putBoolean() {}
  }
  const find = (id: number) => all(app.activeDocument.layers).find((l) => l.id === id)!;
  const names: Record<string, unknown> = {
    app,
    ActionReference,
    ActionDescriptor,
    charIDToTypeID: (s: string) => s,
    stringIDToTypeID: (s: string) => s,
    executeActionGet: (r: ActionReference) => {
      const l = find(r.id!);
      return {
        getInteger: () => (l.adjustment ? 2 : 1),
        hasKey: () => l.filters !== undefined,
        getObjectValue: () => ({
          hasKey: () => true,
          getList: () => ({
            count: l.filters!.length,
            getObjectValue: (i: number) => ({
              hasKey: () => true,
              getBoolean: () => l.filters![i]!.on,
            }),
          }),
        }),
      };
    },
    executeAction: (event: string, d: ActionDescriptor) => {
      if (event === 'slct') targeted = d.ref.id;
      else if (event === 'Hd  ' && !faults.deafFilters)
        find(targeted!).filters![d.ref.filter! - 1]!.on = false;
    },
    DialogModes: {},
    JPEGSaveOptions: class {},
    File: class {
      constructor(public path: string) {}
    },
    UnitValue: px,
    BitsPerChannelType: { EIGHT: 8 },
    DocumentMode: { RGB: 'RGB' },
    ChangeMode: {},
    ResampleMethod: {},
    SelectionType: {},
    SaveOptions: {},
  };
  const ctx: BindContext = {
    doc: { editor: 'photoshop', id: '1' },
    has: () => true,
    invoke: async () => {
      throw new Error('no tool is called');
    },
    executeScript: async (body) =>
      new Function(...Object.keys(names), body)(...Object.values(names)),
  };
  const before = JSON.stringify(photo.layers);
  return {
    docs,
    selected,
    saved,
    compare: (args: Record<string, unknown> = {}) =>
      photoshopLook.compare!.before_after!.run({ op: 'before_after', ...args }, ctx),
    /** The photo is in front again, with its layers, selection and history as they were. */
    untouched: () =>
      app.activeDocument === photo &&
      JSON.stringify(photo.layers) === before &&
      photo.changes.length === 0 &&
      photo.activeHistoryState === 'as it was',
  };
}

const LIVE: Spec[] = [
  { name: 'Curves', adjustment: true },
  { name: 'Off', adjustment: true, visible: false },
  { name: 'Looks', layers: [{ name: 'Warmth', adjustment: true }] },
  { name: 'Unused', visible: false, layers: [{ name: 'Old look', adjustment: true }] },
  { name: 'Portrait', filters: [true, false, true] },
  { name: 'Background' },
];

const sc = (r: ToolResult) => r.structuredContent as Record<string, any>;
const textOf = (r: ToolResult) =>
  (r.content ?? []).map((c) => ('text' in c ? c.text : '')).join('\n');

describe('compare op=before_after in Photoshop', () => {
  // A shipped edition refuses it in Photoshop, so its words name the editors that do run it.
  // Promoting the op changes both lines: reword the summary with it.
  it('is not promised for Photoshop while it is held at dev', () => {
    expect(OP_TIERS.compare_before_after_photoshop).toBe('dev');
    const { summary } = compare.ops.find((o) => o.name === 'before_after')!;
    expect(summary).toMatch(/GIMP.*PhotoCraft/);
    expect(summary).not.toContain('Photoshop');
  });

  it('measures the photo without and with what is live, and names it', async () => {
    const ps = photoshop(LIVE);
    const r = await ps.compare();
    expect(sc(r).live_filters).toEqual({
      adjustment_layers: ['Curves', 'Warmth'],
      smart_filters: ['Portrait'],
    });
    // Two adjustment layers and two filters that are on, 10 levels each.
    expect(sc(r).before.channels.luminance.mean).toBe(100);
    expect(sc(r).after.channels.luminance.mean).toBe(140);
    expect(sc(r).difference.luminance.mean).toBe(40);
    expect(sc(r).note).toContain('show on both sides');
    expect(r.content?.map((c) => c.type)).toEqual(['text']);
    expect(ps.saved).toEqual([]);
    expect(ps.docs).toHaveLength(1);
    expect(ps.untouched()).toBe(true);
  });

  it('gives both pictures when asked, the one without the edits first', async () => {
    const ps = photoshop(LIVE);
    const r = await ps.compare({ include_previews: true });
    const pictures = r.content!.filter((c) => c.type === 'image') as { data: string }[];
    expect(pictures.map((p) => Buffer.from(p.data, 'base64').toString())).toEqual([
      'editmamei-before',
      'editmamei-after',
    ]);
  });

  it('measures a region at the size of the small copies', async () => {
    const ps = photoshop(LIVE);
    const region = { x: 400, y: 200, width: 800, height: 400 };
    const r = await ps.compare({ region, max_px: 1000, channels: ['red'] });
    const corners = [
      [100, 50],
      [300, 50],
      [300, 150],
      [100, 150],
    ];
    expect(ps.selected).toEqual([corners, corners]);
    expect(sc(r).region).toEqual(region);
    expect(Object.keys(sc(r).difference)).toEqual(['red']);
  });

  it('refuses a region outside the photo before it copies anything', async () => {
    const ps = photoshop(LIVE);
    await expect(ps.compare({ region: { x: 3900, y: 0, width: 200, height: 10 } })).rejects.toThrow(
      'which is 4000 x 2000 px'
    );
    expect(ps.docs).toHaveLength(1);
  });

  it('says so when nothing is live, and shows the one picture on both sides', async () => {
    const ps = photoshop([{ name: 'Retouched' }, { name: 'Background' }]);
    const r = await ps.compare({ include_previews: true });
    expect(textOf(r)).toContain('before and after are the same image');
    expect(ps.saved).toEqual(['editmamei-after']);
    expect(r.content!.filter((c) => c.type === 'image')).toHaveLength(2);
    expect(sc(r).difference.luminance.mean).toBe(0);
  });

  it('closes its copies and goes back to the photo when it fails part way', async () => {
    for (const ps of [photoshop(LIVE, { save: true }), photoshop(LIVE, { deafFilters: true })]) {
      await expect(ps.compare({ include_previews: true })).rejects.toThrow(
        /disk is full|did not turn off the Smart Filters of "Portrait"/
      );
      expect(ps.docs).toHaveLength(1);
      expect(ps.untouched()).toBe(true);
    }
  });

  it('names a copy that did not close, on a result and on an error', async () => {
    const ps = photoshop(LIVE, { close: 'editmamei-layers' });
    const r = await ps.compare();
    expect(sc(r).warning).toContain('still open in Photoshop: editmamei-layers');
    expect(textOf(r)).toContain('editmamei-layers');
    expect(ps.untouched()).toBe(true);
    await expect(
      photoshop(LIVE, { close: 'editmamei-layers', deafFilters: true }).compare()
    ).rejects.toThrow('still open in Photoshop: editmamei-layers.');
  });
});

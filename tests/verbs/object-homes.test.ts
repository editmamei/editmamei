/**
 * The jobs the retired object tools did, in the verbs that took them over: retouch removes an
 * object by name (its box or its outline), retouch generative_remove hands the area to
 * Photoshop's generative Remove, text sits on an object by name, and transform_layer distorts a
 * layer onto the selection's corners. The scripts can't be run here; the live check is in
 * Photoshop.
 */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { legacyToVerb } from '@editmamei/verbs/legacy.ts';
import { photoshopRetouch } from '@editmamei/verbs/families/retouch/photoshop.ts';
import { photoshopText, textScript } from '@editmamei/verbs/families/text/photoshop.ts';
import { gimpText } from '@editmamei/verbs/families/text/gimp.ts';
import { photoshopLayers } from '@editmamei/verbs/families/layers/photoshop.ts';
import { objectSelectionScript } from '@editmamei/verbs/families/core/photoshop.ts';
import {
  homographyAt,
  meshFromSurface,
  outlinePolyline,
  outlineSides,
  pickOutline,
  selectionCorners,
  type RawPathPoint,
  type RawSubpath,
} from '@editmamei/perception/selection-outline.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;
type Box = [number, number, number, number];

const text = (t: string, sc: Args = {}): ToolResult => ({
  content: [{ type: 'text', text: t }],
  structuredContent: sc,
});
const textOf = (r: ToolResult) =>
  (r.content ?? []).map((c) => (c as { text?: string }).text).join(' ');
const verb = (name: string) => CORE_VERBS.find((v) => v.name === name)!;

const obj = (label: string, bbox: Box, confidence = 0.9) => ({ label, bbox, confidence });

/** A Photoshop the bindings can talk to: the finder sees `objects`; scripts answer by content. */
function fakeCtx(
  objects: unknown[],
  opts: { cut?: boolean; has?: boolean; addMisses?: boolean } = {}
) {
  const calls: { name: string; args: Args }[] = [];
  const scripts: string[] = [];
  const ctx: BindContext = {
    has: () => true,
    invoke: async (name, args) => {
      calls.push({ name, args });
      if (name === 'ps_detect') {
        return text('found', { objects, image: { width: 2000, height: 1500 } });
      }
      if (name === 'ps_retouch') return text('filled', { target_layer_name: 'Layer 1 copy' });
      if (name === 'ps_generative_remove') return text('removed', { removed: true });
      return text('ok');
    },
    executeScript: async (body) => {
      scripts.push(body);
      if (body.includes("t('deepSelect')")) {
        const add = body.includes("c('AddT'),d");
        return { selected: opts.cut ?? true, grew: !(add && opts.addMisses) };
      }
      if (body.includes('has_selection')) return { has_selection: opts.has ?? false };
      return { selected: true };
    },
  };
  return { ctx, calls, scripts };
}

const fill = (a: Args, ctx: BindContext) =>
  photoshopRetouch.retouch!.fill!.run(
    checkVerbArgs(verb('retouch'), 'fill', { op: 'fill', ...a }),
    ctx
  );

describe('retouch fill on an object by name', () => {
  const MAN = obj('person', [100, 100, 300, 600]);

  it('fills the whole padded box with around=box, then puts the selection back', async () => {
    const { ctx, calls, scripts } = fakeCtx([MAN]);
    const r = await fill({ object: { label: 'person' }, around: 'box' }, ctx);
    expect(calls.map((c) => c.name)).toEqual(['ps_detect', 'ps_retouch']);
    expect(calls[1].args).toMatchObject({ method: 'content_aware_fill' });
    // 4% of 200 is 8 px a side; 4% of 500 is 20.
    expect(scripts.some((s) => /c\('Left'\),c\('#Pxl'\),92\)/.test(s))).toBe(true);
    expect(scripts.some((s) => s.includes("t('deepSelect')"))).toBe(false);
    expect(scripts.at(-1)).toContain('editmamei-retouch-area');
    expect(textOf(r)).toContain('Removed the person, replacing its whole box (around=box)');
    expect(r.structuredContent).toMatchObject({ object: 'person', around: 'box', count: 1 });
  });

  it('cuts the outline and grows it with around=outline', async () => {
    const { ctx, scripts } = fakeCtx([MAN]);
    const r = await fill({ object: { label: 'person' }, around: 'outline' }, ctx);
    expect(scripts.some((s) => s.includes("t('deepSelect')"))).toBe(true);
    expect(scripts.some((s) => s.includes("c('Expn')"))).toBe(true);
    expect(r.structuredContent).toMatchObject({ around: 'outline' });
  });

  it('picks the outline when another object overlaps the box', async () => {
    const { ctx, scripts } = fakeCtx([MAN, obj('person', [280, 120, 480, 600], 0.8)]);
    const r = await fill({ object: { label: 'person', which: 'leftmost' } }, ctx);
    expect(scripts.some((s) => s.includes("t('deepSelect')"))).toBe(true);
    expect(textOf(r)).toContain('a person overlaps its box');
    expect(r.structuredContent).toMatchObject({ around: 'outline' });
  });

  it('picks the box when nothing else overlaps it, without cutting an outline', async () => {
    const { ctx, scripts } = fakeCtx([MAN, obj('dog', [1200, 900, 1400, 1100])]);
    const r = await fill({ object: { label: 'person' } }, ctx);
    expect(scripts.some((s) => s.includes("t('deepSelect')"))).toBe(false);
    expect(textOf(r)).toContain('nothing else found overlaps its box');
    expect(r.structuredContent).toMatchObject({ around: 'box' });
  });

  it('counts a find lying inside the object as part of it, not an overlap', async () => {
    const { ctx } = fakeCtx([
      obj('boat', [100, 100, 500, 500]),
      obj('person', [400, 400, 420, 430]),
    ]);
    const r = await fill({ object: { label: 'boat' } }, ctx);
    expect(r.structuredContent).toMatchObject({ around: 'box' });
  });

  it('falls back to the box when Object Selection finds no edge, unless outline was asked', async () => {
    const a = fakeCtx([MAN, obj('person', [280, 120, 480, 600], 0.8)], { cut: false });
    const r = await fill({ object: { label: 'person', which: 'leftmost' } }, a.ctx);
    expect(r.structuredContent).toMatchObject({ around: 'box' });
    const b = fakeCtx([MAN], { cut: false });
    await expect(fill({ object: { label: 'person' }, around: 'outline' }, b.ctx)).rejects.toThrow(
      /Try around=box/
    );
    // The selection there was is put back after a refusal too.
    expect(b.scripts.at(-1)).toContain('editmamei-retouch-area');
  });

  it('removes every match with which=all, in one fill', async () => {
    const { ctx, calls, scripts } = fakeCtx([MAN, obj('person', [900, 100, 1100, 600])]);
    const r = await fill({ object: { label: 'person', which: 'all' }, around: 'box' }, ctx);
    expect(calls.filter((c) => c.name === 'ps_retouch')).toHaveLength(1);
    expect(scripts.some((s) => s.includes("c('AddT')"))).toBe(true);
    expect(textOf(r)).toContain('Removed 2 person objects');
  });

  it('falls back to the boxes when a later box adds nothing to the outlines', async () => {
    const both = [MAN, obj('person', [900, 100, 1100, 600])];
    const a = fakeCtx(both, { addMisses: true });
    const r = await fill({ object: { label: 'person', which: 'all' }, around: 'auto' }, a.ctx);
    // No overlap, so auto picks the boxes without cutting at all.
    expect(r.structuredContent).toMatchObject({ around: 'box' });
    const b = fakeCtx(both, { addMisses: true });
    await expect(
      fill({ object: { label: 'person', which: 'all' }, around: 'outline' }, b.ctx)
    ).rejects.toThrow(/Try around=box/);
    const c = fakeCtx(both);
    const ok = await fill({ object: { label: 'person', which: 'all' }, around: 'outline' }, c.ctx);
    expect(ok.structuredContent).toMatchObject({ around: 'outline', count: 2 });
  });

  it('passes the finder its confidence and image size', async () => {
    const { ctx, calls } = fakeCtx([MAN]);
    await fill(
      { object: { label: 'person', min_confidence: 0.6, max_px: 2048 }, around: 'box' },
      ctx
    );
    expect(calls[0].args).toEqual({
      target: 'objects',
      object_threshold: 0.6,
      max_dimension: 2048,
    });
  });

  it('refuses object with region, around without object, and an unknown label', async () => {
    const { ctx } = fakeCtx([MAN]);
    await expect(
      fill({ object: { label: 'person' }, region: { x: 0, y: 0, width: 5, height: 5 } }, ctx)
    ).rejects.toThrow(/object or region, not both/);
    await expect(fill({ around: 'box' }, ctx)).rejects.toThrow(/around goes with object/);
    await expect(fill({ object: { label: 'dog' } }, ctx)).rejects.toThrow(
      /No dog found\. The finder saw: person/
    );
  });
});

describe('retouch generative_remove', () => {
  const run = (a: Args, ctx: BindContext) =>
    photoshopRetouch.retouch!.generative_remove!.run(
      checkVerbArgs(verb('retouch'), 'generative_remove', { op: 'generative_remove', ...a }),
      ctx
    );

  it('runs through the credit-asking tool, which the op is bound to', async () => {
    expect(photoshopRetouch.retouch!.generative_remove!.tool).toBe('ps_generative_remove');
    const { ctx, calls, scripts } = fakeCtx([obj('car', [10, 10, 400, 300])]);
    const r = await run(
      { object: { label: 'car' }, around: 'box', confirm_adobe_credits: true },
      ctx
    );
    expect(calls.at(-1)).toEqual({
      name: 'ps_generative_remove',
      args: { confirm_adobe_credits: true },
    });
    expect(scripts.at(-1)).toContain('editmamei-retouch-area');
    expect(textOf(r)).toContain('Removed the car');
  });

  it('works on the selection there is, and refuses with nothing to remove', async () => {
    const withSel = fakeCtx([], { has: true });
    await run({}, withSel.ctx);
    expect(withSel.calls.map((c) => c.name)).toEqual(['ps_generative_remove']);
    const none = fakeCtx([], { has: false });
    await expect(run({}, none.ctx)).rejects.toThrow(/needs something to remove/);
    expect(none.calls).toEqual([]);
  });
});

describe('text on an object', () => {
  it('sizes the text to the object and centers it there', async () => {
    const { ctx, scripts } = fakeCtx([obj('dog', [100, 200, 500, 600])]);
    const r = await photoshopText.text!.create!.run(
      checkVerbArgs(verb('text'), 'create', {
        op: 'create',
        text: 'GOOD DOG',
        on_object: { label: 'dog', width_share: 0.5 },
        warp: { style: 'arc_lower', bend: 20 },
      }),
      ctx
    );
    const s = scripts.at(-1)!;
    expect(s).toContain('*200/fw'); // half of the 400 px box
    expect(s).toContain('L.translate(300-');
    expect(s).toContain('WarpStyle.ARCLOWER');
    expect(s).toContain('T.warpBend=20');
    expect(textOf(r)).toContain('on the dog');
  });

  it('takes at or on_object, one of them, and GIMP refuses the Photoshop-only fields', async () => {
    const { ctx } = fakeCtx([]);
    await expect(photoshopText.text!.create!.run({ op: 'create', text: 'x' }, ctx)).rejects.toThrow(
      /at or on_object/
    );
    await expect(
      gimpText.text!.create!.run({ op: 'create', text: 'x', on_object: { label: 'dog' } }, {
        ...ctx,
        doc: { editor: 'gimp', id: '1' },
      } as BindContext)
    ).rejects.toThrow(/on_object is Photoshop only/);
  });

  it('warps a text layer it restyles, and takes a warp off with none', () => {
    expect(textScript({ warp: { style: 'none' } }, false)).toContain('T.warpStyle=WarpStyle.NONE;');
    expect(textScript({ warp: { style: 'none' } }, false)).not.toContain('warpBend');
    expect(textScript({ warp: { style: 'flag' } }, false)).toContain('T.warpBend=30;');
  });
});

describe('transform_layer distort from the selection', () => {
  /** A quad outline, read as corner anchors with no handles. */
  const quad: RawSubpath = {
    closed: true,
    points: (
      [
        [410, 220],
        [900, 260],
        [880, 940],
        [400, 900],
      ] as const
    ).map(([x, y]) => [x, y, x, y, x, y]),
  };
  const read = {
    subpaths: [quad],
    selection_bounds: { left: 400, top: 220, right: 900, bottom: 940 },
    layer_bounds: { left: 0, top: 0, right: 1000, bottom: 1000 },
    resolution: 72,
  };

  it('finds the four corners on the outline', () => {
    expect(selectionCorners(read).corners).toEqual([
      [410, 220],
      [900, 260],
      [880, 940],
      [400, 900],
    ]);
  });

  it('distorts onto them, keeping the selection', async () => {
    const scripts: string[] = [];
    const ctx: BindContext = {
      has: () => true,
      invoke: async () => text('ok'),
      executeScript: async (body) => {
        scripts.push(body);
        if (body.includes('makeWorkPath')) return read;
        if (body.includes("c('Trnf')")) return { bounds: {} };
        return { kept: true };
      },
    };
    const r = await photoshopLayers.transform_layer!.distort!.run(
      checkVerbArgs(verb('transform_layer'), 'distort', { op: 'distort', from_selection: true }),
      ctx
    );
    const t = scripts.find((s) => s.includes("c('Trnf')"))!;
    expect(t).toContain('var G=[[410,220],');
    expect(r.structuredContent).toMatchObject({
      corners: [
        [410, 220],
        [900, 260],
        [880, 940],
        [400, 900],
      ],
    });
    await expect(
      photoshopLayers.transform_layer!.distort!.run({ op: 'distort' }, ctx)
    ).rejects.toThrow(/corners, or from_selection true/);
  });
});

describe('old calls to the retired object tools', () => {
  it('names the verbs that took them over', () => {
    expect(legacyToVerb('ps_edit_object')).toBe('retouch');
    expect(legacyToVerb('ps_add_text_to_object')).toBe('text');
    for (const gone of ['edit_object', 'text_on_object']) {
      expect(CORE_VERBS.some((v) => v.name === gone)).toBe(false);
    }
  });

  it('turns a remove into retouch fill on the object, box and all', () => {
    expect(
      convertCall('ps_edit_object', {
        op: 'remove',
        label: 'person',
        all: true,
        object_threshold: 0.5,
      })
    ).toEqual({
      verb: 'retouch',
      args: {
        op: 'fill',
        object: { label: 'person', which: 'all', min_confidence: 0.5 },
        around: 'box',
      },
      exact: true,
    });
  });

  it('gives blur_background and spotlight their two calls', () => {
    const c = convertCall('ps_edit_object', { op: 'blur_background', label: 'dog' });
    expect(c.exact).toBe(false);
    expect((c as { reason: string }).reason).toMatch(
      /select mode=named_object .* invert true, then add_effect type=gaussian_blur/
    );
  });

  it('turns text on an object into text create, arced as the old default was', () => {
    expect(
      convertCall('ps_add_text_to_object', {
        text: 'GOOD DOG',
        label: 'dog',
        fill: 0.8,
        color: { red: 255, green: 0, blue: 0 },
      })
    ).toEqual({
      verb: 'text',
      args: {
        op: 'create',
        text: 'GOOD DOG',
        on_object: { label: 'dog', width_share: 0.8 },
        warp: { style: 'arc', bend: 30 },
        color: '#ff0000',
      },
      exact: true,
    });
    const flat = convertCall('ps_add_text_to_object', {
      text: 'x',
      label: 'dog',
      warp_style: 'none',
    });
    expect((flat as { args: Args }).args.warp).toBeUndefined();
  });
});

describe('selection outline geometry', () => {
  const corner = (x: number, y: number): RawPathPoint => [x, y, x, y, x, y];
  const rect = (l: number, t: number, r: number, b: number): RawSubpath => ({
    closed: true,
    points: [corner(l, t), corner(r, t), corner(r, b), corner(l, b)],
  });
  const close = (a: { x: number; y: number }, x: number, y: number) => {
    expect(a.x).toBeCloseTo(x, 4);
    expect(a.y).toBeCloseTo(y, 4);
  };

  it('the perspective fit lands the corners exactly and keeps a square square', () => {
    const quad = {
      tl: { x: 10, y: 10 },
      tr: { x: 200, y: 40 },
      br: { x: 190, y: 160 },
      bl: { x: 20, y: 120 },
    };
    close(homographyAt(quad, 0, 0), 10, 10);
    close(homographyAt(quad, 1, 0), 200, 40);
    close(homographyAt(quad, 1, 1), 190, 160);
    close(homographyAt(quad, 0, 1), 20, 120);
    const sq = {
      tl: { x: 0, y: 0 },
      tr: { x: 100, y: 0 },
      br: { x: 100, y: 100 },
      bl: { x: 0, y: 100 },
    };
    close(homographyAt(sq, 0.3, 0.7), 30, 70);
  });

  it('a flat surface gives an evenly spaced control grid', () => {
    const mesh = meshFromSurface((u, v) => ({ x: 100 * u, y: 50 * v }), 2, 1);
    expect(mesh).toHaveLength(7 * 4);
    mesh.forEach((p, k) => close(p, (100 * (k % 7)) / 6, (50 * Math.floor(k / 7)) / 3));
  });

  it('picks the largest closed part and the unit scale that matches the selection', () => {
    // Anchors in points on a 300 ppi document: 72/300 of the pixel values.
    const k = 72 / 300;
    const big = rect(100 * k, 100 * k, 900 * k, 500 * k);
    const small = rect(0, 0, 10 * k, 10 * k);
    const { polyline, ignored } = pickOutline(
      [small, big],
      { left: 100, top: 100, right: 900, bottom: 500 },
      300
    );
    expect(ignored).toBe(1);
    const s = outlineSides(polyline);
    close(s.corners.br, 900, 500);
  });

  it('refuses an outline without four corners', () => {
    const tri: RawSubpath = {
      closed: true,
      points: [corner(0, 0), corner(100, 0), corner(50, 100)],
    };
    expect(() => outlineSides(outlinePolyline(tri))).toThrow(/four distinct corners/);
  });
});

describe('Object Selection on the layer that shows the object', () => {
  const s = objectSelectionScript({ x: 10, y: 10, width: 100, height: 100 }, 'add');
  it('looks at the bottom visible picture layer only when the active one is not the picture', () => {
    expect(s).toContain('if(!(__px(__al)&&__whole(__al)))');
    expect(s).toContain('__px(__ls[__i])&&__ls[__i].visible');
  });
  it('reads the kind of the active layer without throwing on a Clarity layer', () => {
    expect(s).toContain('__kindOf(l)');
    expect(s).not.toContain('l.kind');
  });
  it('restores the active layer and both layers’ visibility, only after a swap', () => {
    expect(s).toContain(
      'finally{if(__to){__doc.activeLayer=__al;__al.visible=__alVis;__to.visible=__toVis;}}'
    );
  });
  it('says whether an added box grew the selection', () => {
    expect(s).toContain('n1>__n0');
    // Where Photoshop keeps no histogram the box counts as added, as before.
    expect(s).toContain('catch(e){return -1;}');
    expect(s).toContain('__n0<0||n1<0||');
    expect(objectSelectionScript({ x: 0, y: 0, width: 5, height: 5 }, 'replace')).toContain(
      'var __grew=true'
    );
  });
});

describe('text fitted to an object', () => {
  it('warps before it measures, so the warped text is the width asked', () => {
    const t = textScript({ text: 'HI', warp: { style: 'arc', bend: 20 }, color: '#ffffff' }, true, {
      cx: 500,
      cy: 400,
      width: 300,
    });
    expect(t.indexOf('T.warpStyle=WarpStyle.ARC')).toBeGreaterThan(-1);
    expect(t.indexOf('T.warpStyle=WarpStyle.ARC')).toBeLessThan(t.indexOf('var fw='));
    expect(t).toContain('*300/fw');
  });
});

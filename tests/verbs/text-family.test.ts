/**
 * The text and drawing family's bindings: text measured the same in both editors (pixels, and
 * the layer's top-left corner), shapes, paths, guides and paint onto Photoshop's own tools, and
 * the old calls that convert to these verbs or stay under their names.
 */
import { describe, expect, it } from 'vitest';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import {
  js,
  paintArgs,
  pathFromPointsScript,
  photoshopText,
  shapeArgs,
  strokePathScript,
  textScript,
} from '@editmamei/verbs/families/text/photoshop.ts';
import { gimpText, pointsAt } from '@editmamei/verbs/families/text/gimp.ts';
import { paint, path, shape, text } from '@editmamei/verbs/families/text/spec.ts';
import { hideLayerScript } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import { VerbError, type BindContext } from '@editmamei/verbs/types.ts';
import { fail, recorder } from './helpers.ts';

const ps = (verb: string, op: string) => photoshopText[verb]![op]!;
const gimp = (verb: string, op: string) => gimpText[verb]![op]!;

const reply = (structured: Record<string, unknown>) => () => ({
  content: [{ type: 'text' as const, text: 'ok' }],
  structuredContent: structured,
});

describe('text in Photoshop', () => {
  it('sizes in points from pixels at the ppi, and puts the bounds corner at `at`', () => {
    const s = textScript(
      { text: 'Hi\nthere', at: [120, 80], font: 'Arial Bold', size_px: 96, color: '#ff0000' },
      true
    );
    expect(s).toContain('findFont("Arial Bold")');
    expect(s).toContain('var px=96;var pt=px===null?null:px*72/res;');
    expect(s).toContain('T.contents="Hi\\rthere";');
    expect(s).toContain('col.rgb.red=255;col.rgb.green=0;col.rgb.blue=0;');
    expect(s).toContain('var x=120,y=80;');
    expect(s).toContain("L.translate(x-b[0].as('px'),y-b[1].as('px'))");
  });

  it('restyles only what was given, keeping the corner where it was', () => {
    const s = textScript({ align: 'justify' }, false);
    expect(s).toContain('T.justification=Justification.FULLYJUSTIFIED;');
    expect(s).toContain("var x=b0[0].as('px'),y=b0[1].as('px');");
    expect(s).not.toContain('T.font=');
    expect(s).not.toContain('T.size=');
    expect(s).not.toContain('artLayers.add');
  });

  it('escapes the line separators that end an ExtendScript string', () => {
    const sep = String.fromCharCode(0x2028);
    expect(js(`a${sep}b`)).toBe('"a\\u2028b"');
  });

  it('create fills the defaults; set selects the layer and refuses an empty change', async () => {
    const r = recorder();
    await ps('text', 'create').run({ text: 'A', at: [0, 0] }, r.ctx());
    expect(r.scripts[0]).toContain('var px=48;');
    expect(r.scripts[0]).toContain('Justification.LEFT');
    await ps('text', 'set').run({ layer: 'Title', size_px: 20 }, r.ctx());
    expect(r.calls).toEqual([{ tool: 'ps_select_layer', args: { name: 'Title' } }]);
    await expect(ps('text', 'set').run({ layer: 'Title' }, r.ctx())).rejects.toThrow(VerbError);
  });

  it('says when none of the text shows, and passes that on', async () => {
    const warning = 'None of the text shows.';
    const r = recorder();
    const ctx = { ...r.ctx(), executeScript: async () => ({ layer: 'Title', warning }) };
    const box = { width: 90, height: 10 };
    for (const [op, args] of [
      ['create', { text: 'A', at: [0, 0], box }],
      ['set', { layer: 'Title', size_px: 90 }],
    ] as const) {
      const said = await ps('text', op).run(args, ctx);
      expect(said.content[0]).toMatchObject({ text: expect.stringContaining(warning) });
      expect(said.structuredContent).toMatchObject({ warning });
    }
    expect(textScript({ size_px: 90 }, false)).toContain("out.warning='None of the text shows");
  });

  it('moves no text that does not show: it has no place to be put back to', () => {
    expect(textScript({ size_px: 90 }, false)).toContain(
      "if(shown&&b[2].as('px')>b[0].as('px')){L.translate("
    );
  });

  describe('set on a hidden layer', () => {
    /** A context whose show script found the active layer hidden, and collects the clean-up steps. */
    function hiddenCtx(textScriptFails = false) {
      const r = recorder();
      const deferred: Array<() => Promise<void>> = [];
      const ctx: BindContext = {
        ...r.ctx(),
        defer: (step) => void deferred.push(step),
        executeScript: async (body: string) => {
          r.scripts.push(body);
          if (body.includes('__l.visible||')) return { layer: 41, name: 'Title', doc: 7 };
          if (textScriptFails && body.includes('T.contents')) {
            throw new Error('Transform is not currently available');
          }
          return { layer: 'Title' };
        },
      };
      return { r, deferred, ctx };
    }

    it('shows the active layer before the text script, and hides it again after', async () => {
      const { r, deferred, ctx } = hiddenCtx();
      await ps('text', 'set').run({ text: 'New words' }, ctx);
      expect(r.scripts).toHaveLength(2);
      expect(r.scripts[0]).toContain('if(__l.visible||');
      expect(r.scripts[1]).toContain('T.contents="New words";');
      expect(deferred).toHaveLength(1);
      await deferred[0]!();
      expect(r.scripts[2]).toBe(hideLayerScript(41, 7, 'Title'));
    });

    it('still hides it again when the text script throws', async () => {
      const { r, deferred, ctx } = hiddenCtx(true);
      await expect(ps('text', 'set').run({ text: 'New words' }, ctx)).rejects.toThrow('Transform');
      expect(deferred).toHaveLength(1);
      await deferred[0]!();
      expect(r.scripts[r.scripts.length - 1]).toBe(hideLayerScript(41, 7, 'Title'));
    });

    it('shows nothing extra when the call names the layer', async () => {
      const { r, deferred, ctx } = hiddenCtx();
      await ps('text', 'set').run({ layer: 'Title', text: 'New words' }, ctx);
      expect(r.scripts).toHaveLength(1);
      expect(r.scripts[0]).toContain('T.contents="New words";');
      expect(deferred).toHaveLength(0);
    });
  });
});

describe('text in GIMP', () => {
  const doc = { editor: 'gimp' as const, id: '4' };

  it('converts pixels to points at the image ppi', () => {
    expect(pointsAt(96, 300)).toBe(23.04);
    expect(pointsAt(96, 72)).toBe(96);
    expect(() => pointsAt(1300, 72)).toThrow(/at most 1296 px at 72 ppi/);
  });

  it('creates at the corner, sized from the ppi it reads first', async () => {
    const r = recorder({
      gimp_inspect: reply({ resolution: { x: 300, y: 300 } }),
      gimp_text: reply({ name: 'Summer Sale' }),
    });
    const res = await gimp('text', 'create').run(
      { text: 'Summer Sale', at: [120.4, 80], size_px: 96, align: 'center' },
      r.ctx(doc)
    );
    expect(r.calls[0]).toEqual({ tool: 'gimp_inspect', args: { what: 'document', image: 4 } });
    expect(r.calls[1].args).toEqual({
      image: 4,
      op: 'create',
      text: 'Summer Sale',
      x: 120,
      y: 80,
      font_size: 23.04,
      red: 0,
      green: 0,
      blue: 0,
      alignment: 'CENTER',
    });
    expect(res.structuredContent).toMatchObject({ layer: 'Summer Sale' });
  });

  it('sets the font first, then the rest, and stops at the first refusal', async () => {
    const r = recorder({ gimp_text: reply({ name: 'T' }) });
    await gimp('text', 'set').run(
      { layer: 'T', text: 'New', font: 'Serif', color: '#00ff00', align: 'right' },
      r.ctx(doc)
    );
    expect(r.calls.map((c) => c.args.op)).toEqual([
      'set_font',
      'set_content',
      'set_color',
      'set_alignment',
    ]);
    expect(r.calls[0].args).toEqual({ image: 4, layer: 'T', op: 'set_font', font_name: 'Serif' });

    const bad = recorder({ gimp_text: () => fail('No font "Nope".') });
    await expect(
      gimp('text', 'set').run({ font: 'Nope', text: 'x' }, bad.ctx(doc))
    ).rejects.toThrow(/No font/);
    expect(bad.calls).toHaveLength(1);
    await expect(gimp('text', 'set').run({ layer: 'T' }, r.ctx(doc))).rejects.toThrow(VerbError);
  });
});

describe('shape in Photoshop', () => {
  it('maps a region with an outline onto the tool fields', () => {
    expect(
      shapeArgs({
        op: 'rectangle',
        region: { x: 10, y: 20, width: 100, height: 50 },
        fill: '#ff0000',
        stroke: '#0000ff',
        corner_radius_px: 8,
      })
    ).toEqual({
      type: 'rectangle',
      left: 10,
      top: 20,
      right: 110,
      bottom: 70,
      fill_color: { r: 255, g: 0, b: 0 },
      stroke_width: 2,
      stroke_color: { r: 0, g: 0, b: 255 },
      corner_radius: 8,
    });
  });

  it('draws a line in its stroke color, 4 px by default', () => {
    expect(
      shapeArgs({
        op: 'line',
        points: [
          [0, 0],
          [100, 50],
        ],
      })
    ).toEqual({
      type: 'line',
      start_x: 0,
      start_y: 0,
      end_x: 100,
      end_y: 50,
      weight: 4,
      fill_color: { r: 0, g: 0, b: 0 },
    });
  });

  it('names the created layer under the shared key', async () => {
    const r = recorder({ ps_shape: reply({ layer_name: 'Ellipse 1' }) });
    const res = await ps('shape', 'ellipse').run(
      { op: 'ellipse', region: { x: 0, y: 0, width: 10, height: 10 } },
      r.ctx()
    );
    expect(res.structuredContent).toMatchObject({ layer: 'Ellipse 1' });
  });

  it('refuses a line with one point', () => {
    expect(() => checkVerbArgs(shape, 'line', { op: 'line', points: [[0, 0]] })).toThrow();
  });
});

describe('path in Photoshop', () => {
  it('builds a path from points, refusing a name in use', () => {
    const s = pathFromPointsScript(
      'Arc',
      [
        [0, 0],
        [10, 5],
      ],
      true
    );
    expect(s).toContain('var nm="Arc";');
    expect(s).toContain('exists already');
    expect(s).toContain('sp.closed=true;');
    expect(s).toContain('doc.pathItems.add(nm,[sp]);');
  });

  // Photoshop reads DOM path points as points (1/72 inch) whatever the ruler units are, so the
  // script scales pixels by 72 / resolution. Run it against a stand-in document at two resolutions.
  const anchorsAt = (resolution: number) => {
    let added: { entireSubPath: Record<string, number[]>[] }[] = [];
    const doc = {
      resolution,
      pathItems: {
        length: 0,
        add: (_name: string, subs: typeof added) => {
          added = subs;
        },
      },
    };
    const script = pathFromPointsScript(
      'Arc',
      [
        [100, 100],
        [300, 200],
      ],
      false,
      [{ in: [80, 100], out: [120, 100] }, {}]
    );
    new Function('app', 'PathPointInfo', 'SubPathInfo', 'PointKind', 'ShapeOperation', script)(
      { activeDocument: doc },
      function () {},
      function () {},
      { SMOOTHPOINT: 'smooth', CORNERPOINT: 'corner' },
      { SHAPEADD: 'add' }
    );
    return added[0].entireSubPath;
  };

  it('places path points in pixels on a 72 ppi document', () => {
    const [a, b] = anchorsAt(72);
    expect(a.anchor).toEqual([100, 100]);
    expect(a.leftDirection).toEqual([120, 100]);
    expect(a.rightDirection).toEqual([80, 100]);
    expect(b.anchor).toEqual([300, 200]);
  });

  it('scales path points by 72 / resolution so a 300 ppi photo lands where asked', () => {
    const [a, b] = anchorsAt(300);
    const k = 72 / 300;
    expect(a.anchor).toEqual([100 * k, 100 * k]);
    expect(a.leftDirection).toEqual([120 * k, 100 * k]);
    expect(a.rightDirection).toEqual([80 * k, 100 * k]);
    expect(b.anchor).toEqual([300 * k, 200 * k]);
  });

  it('strokes with a sized paintbrush onto a new layer, restoring the tool', () => {
    const s = strokePathScript(undefined, 12, '#336699');
    expect(s).toContain('var nm=null;');
    expect(s).toContain("putUnitDouble(t('masterDiameter'),c('#Pxl'),12)");
    expect(s).toContain("kd.putClass(c('Usng'),t('paintbrushTool'));executeAction(c('Strk')");
    expect(s).toContain('col.rgb.red=51;col.rgb.green=102;col.rgb.blue=153;');
    expect(s).toContain('app.currentTool=tool;');
  });

  it('saves a path made from the selection when it is named', async () => {
    const r = recorder();
    const res = await ps('path', 'from_selection').run({ name: 'Edge', tolerance_px: 2 }, r.ctx());
    expect(r.calls).toEqual([
      { tool: 'ps_path', args: { op: 'create_from_selection', tolerance: 2 } },
      { tool: 'ps_path', args: { op: 'save', name: 'Edge' } },
    ]);
    expect(res.structuredContent).toMatchObject({ path: 'Edge' });
  });

  it('loads, lists and deletes through the tool', async () => {
    const r = recorder();
    await ps('path', 'to_selection').run(
      { path: 'Edge', combine: 'subtract', feather_px: 3 },
      r.ctx()
    );
    await ps('path', 'list').run({}, r.ctx());
    await ps('path', 'delete').run({ path: 'Edge' }, r.ctx());
    expect(r.calls.map((c) => c.args)).toEqual([
      { op: 'load_as_selection', name: 'Edge', operation: 'subtract', feather: 3 },
      { op: 'list' },
      { op: 'delete', name: 'Edge' },
    ]);
  });

  it('fills onto a new layer, and removes it when the fill fails', async () => {
    const r = recorder();
    const res = await ps('path', 'fill').run({ path: 'Edge', color: '#ffffff' }, r.ctx());
    expect(r.calls).toEqual([
      { tool: 'ps_create_layer', args: { name: 'Edge fill' } },
      {
        tool: 'ps_path',
        args: {
          op: 'fill',
          name: 'Edge',
          color: { red: 255, green: 255, blue: 255 },
          apply_to_active_layer: true,
        },
      },
    ]);
    expect(res.structuredContent).toMatchObject({ layer: 'Edge fill' });

    const bad = recorder({ ps_path: () => fail('No path named "Edge".') });
    await expect(ps('path', 'fill').run({ path: 'Edge' }, bad.ctx())).rejects.toThrow(/No path/);
    expect(bad.calls.at(-1)).toEqual({ tool: 'ps_delete_layer', args: { name: 'Edge fill' } });
  });

  it('keeps the new path name and the target path apart', () => {
    expect(() => checkVerbArgs(path, 'stroke', { op: 'stroke', name: 'X' })).toThrow();
  });
});

describe('guides in Photoshop', () => {
  it('maps add, and refuses a layout with no columns or rows', async () => {
    const r = recorder();
    await ps('guides', 'add').run({ orientation: 'horizontal', position_px: 300 }, r.ctx());
    expect(r.calls[0].args).toEqual({ op: 'add', orientation: 'horizontal', position: 300 });
    expect(() => ps('guides', 'layout').run({ columns: 0 }, r.ctx())).toThrow(VerbError);
  });
});

describe('paint in Photoshop', () => {
  it('maps onto the brush-stroke tool, on a copy unless in_place', () => {
    expect(
      paintArgs('brush', {
        points: [
          [1, 2],
          [3, 4],
        ],
        size_px: 12,
        color: '#ff8000',
        hardness: 50,
        opacity: 80,
        flow: 60,
        jitter_px: 2,
        closed: true,
        in_place: true,
      })
    ).toEqual({
      tool: 'brush',
      path: [
        { x: 1, y: 2 },
        { x: 3, y: 4 },
      ],
      brush_size: 12,
      foreground_color: { red: 255, green: 128, blue: 0 },
      hardness_pct: 50,
      opacity_pct: 80,
      flow_pct: 60,
      closed: true,
      jitter_px: 2,
      apply_to_active_layer: true,
    });
  });

  it('takes a color for the brush and pencil only', () => {
    const points = [
      [0, 0],
      [5, 5],
    ];
    expect(() =>
      checkVerbArgs(paint, 'dodge', { tool: 'dodge', points, size_px: 9, color: '#ffffff' })
    ).toThrow();
    expect(() =>
      checkVerbArgs(paint, 'pencil', { tool: 'pencil', points, size_px: 9, color: '#ffffff' })
    ).not.toThrow();
  });

  it('names the painted layer under the shared key', async () => {
    const r = recorder({ ps_apply_brush_stroke: reply({ target_layer_name: 'Photo copy' }) });
    const res = await ps('paint', 'burn').run(
      {
        tool: 'burn',
        layer: 'Photo',
        points: [
          [0, 0],
          [9, 9],
        ],
        size_px: 30,
      },
      r.ctx()
    );
    expect(r.calls[0]).toEqual({ tool: 'ps_select_layer', args: { name: 'Photo' } });
    expect(res.structuredContent).toMatchObject({ layer: 'Photo copy' });
  });
});

describe('old calls', () => {
  it('keeps text creates and point sizes under their old names', () => {
    expect(convertCall('ps_text', { op: 'create', text: 'A', x: 0, y: 0 }).exact).toBe(false);
    expect(
      convertCall('gimp_text', { image: 2, op: 'set_font', font_name: 'Serif', font_size: 20 })
        .exact
    ).toBe(false);
  });

  it('converts a GIMP restyle with its document and layer', () => {
    expect(
      convertCall('gimp_text', { image: 2, op: 'set_alignment', layer: 'T', alignment: 'RIGHT' })
    ).toMatchObject({
      verb: 'text',
      args: { document: 'gimp:2', op: 'set', layer: 'T', align: 'right' },
      exact: true,
    });
  });

  it('keeps strokes whose handles aren’t [x, y] pairs, and the face contour stroke', () => {
    expect(
      convertCall('ps_apply_brush_stroke', {
        tool: 'brush',
        brush_size: 5,
        path: [
          { x: 0, y: 0, out: { x: 5, y: 0 } },
          { x: 9, y: 9 },
        ],
      }).exact
    ).toBe(false);
    expect(convertCall('ps_stroke_face_contour', { feature: 'jaw' }).exact).toBe(false);
  });

  it('places text on create only', () => {
    expect(() =>
      checkVerbArgs(text, 'create', { op: 'create', text: 'x', at: [0, 0] })
    ).not.toThrow();
    expect(() => checkVerbArgs(text, 'set', { op: 'set', text: 'x', at: [0, 0] })).toThrow();
  });
});

describe('shape into a group', () => {
  const args = { op: 'ellipse', region: { x: 0, y: 0, width: 10, height: 10 }, group: 'Buttons' };

  it('draws nothing when the group is not in the document', async () => {
    const r = recorder({ ps_shape: reply({ layer_name: 'Ellipse 1' }) });
    const ctx = { ...r.ctx(), executeScript: async () => ({ found: false }) };
    await expect(ps('shape', 'ellipse').run(args, ctx)).rejects.toMatchObject({
      code: 'bad_input',
    });
    expect(r.calls).toEqual([]);
  });

  it('writes a non-ASCII group name into the script as escapes', async () => {
    const r = recorder({ ps_shape: reply({ layer_name: 'Ellipse 1' }) });
    const bodies: string[] = [];
    const ctx = {
      ...r.ctx(),
      executeScript: async (body: string) => {
        bodies.push(body);
        return { found: true };
      },
    };
    await ps('shape', 'ellipse').run({ ...args, group: 'Ébauche — 2' }, ctx);
    expect(bodies[0]).toContain('\\u00c9bauche \\u2014 2');
  });

  it('draws, then moves the new layer into a group that exists', async () => {
    const r = recorder({ ps_shape: reply({ layer_name: 'Ellipse 1' }) });
    const after: string[][] = [];
    const ctx = {
      ...r.ctx(),
      executeScript: async (body: string) => {
        after.push([body, ...r.calls.map((c) => c.tool)]);
        return { found: true };
      },
    };
    await ps('shape', 'ellipse').run(args, ctx);
    expect(after).toEqual([
      [expect.stringContaining('return {found:')],
      [expect.stringContaining('l.move(g,ElementPlacement.INSIDE)'), 'ps_shape'],
    ]);
  });
});

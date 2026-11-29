import { describe, it, expect, beforeEach } from 'vitest';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createSelectionTools } from '@editmamei/tools/selection-tools.ts';
import type { PhotoshopConnection } from '@editmamei/platform/connection.ts';
import { makeConnection, FakePhotoshopConnection } from '../fixtures/fake-connection.ts';
import { assertToolShape, callTool, textOf } from '../fixtures/tool-helpers.ts';
import { makeSnippetClient, FakeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import { FakeDetectionClient, CANNED, EXPORT_RESULT } from '../fixtures/fake-detection-client.ts';

/**
 * Combined CE + Pro selection surface. 2026-06-20 Phase 1 consolidation:
 *  - select_rectangle / color_range / luminance_range / magic_wand / select_all /
 *    deselect / invert_selection → ps_select(mode)
 *  - feather_selection / refine_edge → ps_modify_selection(op)
 *  - save/load selection channel → ps_selection_channel(op)
 *  - create/delete/apply layer mask → ps_layer_mask(op)
 * get_selection_info merged into ps_inspect(what='selection_info') in
 * Phase 1b (2026-06-26); get_selection_preview stays separate (image-returning
 * verification primitive). The Sensei selectors (select_subject / select_sky) were
 * are community tier and live in createSelectionTools. select_focus_area folded
 * into ps_select(mode='focus_area') — no standalone tool remains. Per-mode/op
 * handlers are unchanged; these tests pin the (name, params) forwarded to the
 * SnippetClient, reached via the discriminator.
 */
function createAllSelectionTools(conn: PhotoshopConnection, sc: FakeSnippetClient) {
  // Sensei is folded into createSelectionTools now; alias kept for the call sites below.
  return createSelectionTools(conn, sc);
}

describe('createSelectionTools', () => {
  let conn: FakePhotoshopConnection;
  let snippetClient: FakeSnippetClient;

  beforeEach(() => {
    conn = makeConnection();
    snippetClient = makeSnippetClient();
  });

  it('CE factory registers exactly these 7 tools, including the re-tiered Sensei pair', () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    assertToolShape(tools);
    // get_selection_info merged into ps_inspect(what='selection_info') — Phase 1b.
    // ps_select_subject / ps_select_sky are community tier (now here).
    expect(tools.map((t) => t.tool.name)).toEqual([
      'ps_select',
      'ps_modify_selection',
      'ps_get_selection_preview',
      'ps_layer_mask',
      'ps_selection_channel',
      'ps_select_subject',
      'ps_select_sky',
    ]);
  });

  // ps_select_focus_area folded into ps_select as mode=focus_area — a
  // standalone dev-tier tool never appeared in a shipped edition, so there is
  // no alias and no deprecation window.
  it('ps_select_focus_area is no longer a registered tool', () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    expect(tools.map((t) => t.tool.name)).not.toContain('ps_select_focus_area');
  });

  it('the re-tiered Sensei pair advertises idempotent + Sensei title', () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const sensei = tools.filter((t) =>
      ['ps_select_subject', 'ps_select_sky'].includes(t.tool.name)
    );
    expect(sensei.map((t) => t.tool.name)).toEqual(['ps_select_subject', 'ps_select_sky']);
    for (const t of sensei) {
      const ann = (t.tool.annotations ?? {}) as { idempotentHint?: boolean; title?: string };
      expect(ann.idempotentHint).toBe(true);
      expect(ann.title).toMatch(/Sensei/);
    }
  });

  it('the select mode field enumerates all fourteen modes', () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const tool = tools.find((t) => t.tool.name === 'ps_select')!;
    const schema = tool.tool.inputSchema as unknown as {
      properties: { mode: { enum: string[] } };
    };
    expect(schema.properties.mode.enum).toEqual([
      'all',
      'none',
      'inverse',
      'rectangle',
      'ellipse',
      'color_range',
      'luminance_range',
      'magic_wand',
      'grow',
      'similar',
      'skin_tones',
      'out_of_gamut',
      'polygon',
      'focus_area',
    ]);
  });

  // get_selection_info now lives in ps_inspect(what='selection_info')
  // — see tests/tools/inspect-tools.test.ts. The getSelectionState dispatch +
  // the "no active selection" summary are covered there.

  // ---------- ps_select ----------

  it('mode=rectangle passes bounds and defaults selection_type to replace', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'rectangle',
      left: 10,
      top: 20,
      right: 110,
      bottom: 220,
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('selectRectangle');
    expect(build.params.left).toBe(10);
    expect(build.params.bottom).toBe(220);
    expect(build.params.selectionType).toBe('replace');
  });

  it('mode=rectangle with selection_type=add passes the mapped type', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'rectangle',
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      selection_type: 'add',
    });
    expect(snippetClient.lastBuild().params.selectionType).toBe('add');
  });

  it('mode=rectangle rejects an out-of-enum selection_type at the schema layer', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_select', {
      mode: 'rectangle',
      left: 0,
      top: 0,
      right: 50,
      bottom: 50,
      selection_type: 'multiply',
    });
    expect(result.isError).toBe(true);
  });

  // ---------- grounded placement (rectangle/ellipse → region, magic_wand → point) ----------
  describe('grounded placement', () => {
    const groundedConn = () =>
      makeConnection({
        resultFor: (s: string) =>
          s.includes('__mcp_detect__') ? EXPORT_RESULT : { selected: true, selection_info: {} },
      });
    // Two dogs → their gap region → bbox [300,100,600,300] on the 1000² doc.
    const dogGap = {
      anchors: [
        { id: 'd0', kind: 'object', label: 'dog', pick: 'leftmost' },
        { id: 'd1', kind: 'object', label: 'dog', pick: 'rightmost' },
      ],
      relation: { type: 'gap', anchors: ['d0', 'd1'] },
    };
    const dogCentroid = {
      anchors: [{ id: 'd', kind: 'object', label: 'dog', pick: 'leftmost' }],
      relation: { type: 'centroid', anchor: 'd' },
    };

    it('rectangle placement resolves a region → the selection bbox (wins over raw edges)', async () => {
      const conn2 = groundedConn();
      const sc2 = makeSnippetClient();
      const tools = createSelectionTools(
        conn2.asConnection(),
        sc2,
        new FakeDetectionClient(CANNED)
      );
      const res = await callTool(tools, 'ps_select', {
        mode: 'rectangle',
        left: 9,
        top: 9,
        right: 9,
        bottom: 9,
        placement: dogGap,
      });
      expect(res.isError).toBeFalsy();
      const build = sc2.allBuilds().find((b) => b.name === 'selectRectangle')!;
      expect(build.params).toMatchObject({ left: 300, top: 100, right: 600, bottom: 300 });
      const pl = (res.structuredContent as { placement?: { gate: { pass: boolean } } }).placement;
      expect(pl?.gate.pass).toBe(true);
    });

    it('ellipse placement resolves a region → the bbox', async () => {
      const conn2 = groundedConn();
      const sc2 = makeSnippetClient();
      const tools = createSelectionTools(
        conn2.asConnection(),
        sc2,
        new FakeDetectionClient(CANNED)
      );
      await callTool(tools, 'ps_select', { mode: 'ellipse', placement: dogGap });
      expect(sc2.allBuilds().find((b) => b.name === 'selectEllipse')!.params).toMatchObject({
        left: 300,
        top: 100,
        right: 600,
        bottom: 300,
      });
    });

    it('magic_wand placement resolves a point → the click x/y', async () => {
      const conn2 = groundedConn();
      const sc2 = makeSnippetClient();
      const tools = createSelectionTools(
        conn2.asConnection(),
        sc2,
        new FakeDetectionClient(CANNED)
      );
      await callTool(tools, 'ps_select', { mode: 'magic_wand', placement: dogCentroid });
      // dog leftmost centroid → (200,200)
      expect(sc2.allBuilds().find((b) => b.name === 'magicWand')!.params).toMatchObject({
        x: 200,
        y: 200,
      });
    });

    it('rectangle without bounds or placement errors before dispatch', async () => {
      const conn2 = groundedConn();
      const sc2 = makeSnippetClient();
      const tools = createSelectionTools(
        conn2.asConnection(),
        sc2,
        new FakeDetectionClient(CANNED)
      );
      const res = await callTool(tools, 'ps_select', { mode: 'rectangle' });
      expect(res.isError).toBe(true);
      expect(sc2.allBuilds().some((b) => b.name === 'selectRectangle')).toBe(false);
    });

    it('rectangle placement resolving a POINT is fail-closed (needs a region)', async () => {
      const conn2 = groundedConn();
      const sc2 = makeSnippetClient();
      const tools = createSelectionTools(
        conn2.asConnection(),
        sc2,
        new FakeDetectionClient(CANNED)
      );
      const res = await callTool(tools, 'ps_select', { mode: 'rectangle', placement: dogCentroid });
      expect(res.isError).toBe(true); // a point ≠ region → LocateError, nothing selected
      expect(sc2.allBuilds().some((b) => b.name === 'selectRectangle')).toBe(false);
    });
  });

  it('mode=color_range passes RGB and fuzziness params to the snippet', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'color_range',
      red: 200,
      green: 50,
      blue: 50,
      fuzziness: 60,
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('selectColorRange');
    expect(build.params.red).toBe(200);
    expect(build.params.fuzziness).toBe(60);
  });

  it('mode=color_range says so when it matched no pixels, instead of reporting a selection', async () => {
    const emptyConn = makeConnection({
      result: { selected: false, method: 'color_range', selection_info: { has_selection: false } },
    });
    const tools = createSelectionTools(emptyConn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_select', {
      mode: 'color_range',
      red: 255,
      green: 0,
      blue: 255,
    });
    expect(textOf(result)).toMatch(/matched no pixels/);
    expect(textOf(result)).not.toMatch(/Color range selected/);
  });

  it('mode=magic_wand says so when it selected nothing', async () => {
    const emptyConn = makeConnection({
      result: { selected: false, method: 'magic_wand', selection_info: { has_selection: false } },
    });
    const tools = createSelectionTools(emptyConn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_select', { mode: 'magic_wand', x: 5, y: 5 });
    expect(textOf(result)).toMatch(/selection is empty/);
  });

  it('mode=luminance_range passes mode + limits to the snippet', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'luminance_range',
      luminance: 'highlights',
      fuzziness: 30,
      lower_limit: 190,
      selection_type: 'replace',
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('selectLuminanceRange');
    expect(build.params.mode).toBe('highlights');
    expect(build.params.lowerLimit).toBe(190);
  });

  it('mode=ellipse passes bounds, anti_alias, feather and selection_type to the snippet', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'ellipse',
      left: 100,
      top: 150,
      right: 400,
      bottom: 450,
      feather_px: 12,
      anti_alias: false,
      selection_type: 'add',
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('selectEllipse');
    expect(build.params.left).toBe(100);
    expect(build.params.bottom).toBe(450);
    expect(build.params.featherPx).toBe(12);
    expect(build.params.antiAlias).toBe(false);
    expect(build.params.selectionType).toBe('add');
  });

  it('mode=ellipse defaults anti_alias true, feather 0, selection_type replace', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'ellipse',
      left: 0,
      top: 0,
      right: 50,
      bottom: 50,
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('selectEllipse');
    expect(build.params.antiAlias).toBe(true);
    expect(build.params.featherPx).toBe(0);
    expect(build.params.selectionType).toBe('replace');
  });

  it.each(['ellipse', 'rectangle'])(
    'mode=%s accepts a box that starts off the canvas (negative left/top)',
    async (mode) => {
      const tools = createSelectionTools(conn.asConnection(), snippetClient);
      const res = await callTool(tools, 'ps_select', {
        mode,
        left: -250,
        top: -120,
        right: 2250,
        bottom: 1620,
      });
      expect(res.isError).toBeFalsy();
      const build = snippetClient.lastBuild();
      expect(build.params.left).toBe(-250);
      expect(build.params.top).toBe(-120);
    }
  );

  it('mode=grow / similar dispatch growSelection with the right mode + tolerance', async () => {
    const cases = [
      { mode: 'grow', tolerance: 50 },
      { mode: 'similar', tolerance: 12 },
    ];
    for (const { mode, tolerance } of cases) {
      snippetClient = makeSnippetClient();
      const tools = createSelectionTools(conn.asConnection(), snippetClient);
      await callTool(tools, 'ps_select', { mode, tolerance });
      const build = snippetClient.lastBuild();
      expect(build.name, mode).toBe('growSelection');
      expect(build.params.mode, mode).toBe(mode);
      expect(build.params.tolerance, mode).toBe(tolerance);
    }
  });

  it('mode=grow defaults tolerance to 32 and anti_alias to true', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'grow' });
    const build = snippetClient.lastBuild();
    expect(build.params.tolerance).toBe(32);
    expect(build.params.antiAlias).toBe(true);
  });

  it('mode=skin_tones dispatches selectColorPreset with fuzziness + use_faces', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'skin_tones',
      fuzziness: 55,
      use_faces: true,
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('selectColorPreset');
    expect(build.params.preset).toBe('skin_tones');
    expect(build.params.fuzziness).toBe(55);
    expect(build.params.useFaces).toBe(true);
  });

  it('mode=skin_tones says so when it matched no pixels', async () => {
    const emptyConn = makeConnection({
      result: { selected: false, selection_info: { has_selection: false } },
    });
    const tools = createSelectionTools(emptyConn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_select', { mode: 'skin_tones' });
    expect(textOf(result)).toMatch(/selection is empty/);
    expect(textOf(result)).not.toMatch(/^Selected/);
  });

  it('mode=skin_tones defaults use_faces false (no Sensei dependency)', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'skin_tones' });
    const build = snippetClient.lastBuild();
    expect(build.params.useFaces).toBe(false);
    expect(build.params.fuzziness).toBe(40);
  });

  it('mode=out_of_gamut dispatches selectColorPreset with the out_of_gamut preset', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'out_of_gamut', selection_type: 'subtract' });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('selectColorPreset');
    expect(build.params.preset).toBe('out_of_gamut');
    expect(build.params.selectionType).toBe('subtract');
  });

  it('mode=polygon forwards the points array + anti_alias + selection_type', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'polygon',
      points: [
        { x: 100, y: 100 },
        { x: 300, y: 120 },
        { x: 200, y: 280 },
      ],
      anti_alias: false,
      selection_type: 'add',
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('selectPolygon');
    const pts = build.params.points as Array<{ x: number; y: number }>;
    expect(pts).toHaveLength(3);
    expect(pts[1]).toEqual({ x: 300, y: 120 });
    expect(build.params.antiAlias).toBe(false);
    expect(build.params.selectionType).toBe('add');
  });

  it('mode=polygon rejects fewer than 3 points', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_select', {
      mode: 'polygon',
      points: [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
      ],
    });
    expect(result.isError).toBe(true);
    expect(conn.executions.length).toBe(0);
  });

  it('mode=magic_wand passes click point and flags to the snippet', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'magic_wand',
      x: 512,
      y: 384,
      tolerance: 18,
      contiguous: false,
      anti_alias: false,
      sample_all_layers: true,
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('magicWand');
    expect(build.params.x).toBe(512);
    expect(build.params.tolerance).toBe(18);
    expect(build.params.contiguous).toBe(false);
    expect(build.params.sampleAllLayers).toBe(true);
  });

  it('mode=magic_wand defaults contiguous + anti_alias to true and sample_all_layers to false', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'magic_wand', x: 100, y: 100 });
    const build = snippetClient.lastBuild();
    expect(build.params.tolerance).toBe(32);
    expect(build.params.contiguous).toBe(true);
    expect(build.params.antiAlias).toBe(true);
    expect(build.params.sampleAllLayers).toBe(false);
  });

  it('mode=all / none / inverse dispatch to their respective snippets', async () => {
    const cases = [
      { mode: 'all', snippetName: 'selectAll' },
      { mode: 'none', snippetName: 'deselect' },
      { mode: 'inverse', snippetName: 'invertSelection' },
    ];
    for (const { mode, snippetName } of cases) {
      snippetClient = makeSnippetClient();
      const tools = createSelectionTools(conn.asConnection(), snippetClient);
      await callTool(tools, 'ps_select', { mode });
      expect(snippetClient.lastBuild().name, mode).toBe(snippetName);
    }
  });

  it('an unknown select mode returns an error without dispatching', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_select', { mode: 'bogus' });
    expect(result.isError).toBe(true);
    expect(conn.executions.length).toBe(0);
  });

  // ---------- ps_modify_selection ----------

  it('op=feather passes the radius param to the snippet', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_modify_selection', { op: 'feather', radius_px: 80 });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('featherSelection');
    expect(build.params.radiusPx).toBe(80);
  });

  it('op=refine_edge forwards the edge sliders', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_modify_selection', {
      op: 'refine_edge',
      smooth: 13,
      feather: 1.8,
      contrast: 12,
      shift_edge: 0,
      decontaminate: false,
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('refineEdge');
    expect(build.params.smooth).toBe(13);
    expect(build.params.feather).toBe(1.8);
    expect(build.params.decontaminate).toBe(false);
  });

  it('the modify_selection op field enumerates all nine ops', () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const tool = tools.find((t) => t.tool.name === 'ps_modify_selection')!;
    const schema = tool.tool.inputSchema as unknown as {
      properties: { op: { enum: string[] } };
    };
    expect(schema.properties.op.enum).toEqual([
      'feather',
      'refine_edge',
      'expand',
      'contract',
      'border',
      'smooth',
      'transform',
      'grow',
      'similar',
    ]);
  });

  it('op=grow / similar dispatch growSelection with the right mode + tolerance', async () => {
    const cases = [
      { op: 'grow', tolerance: 50 },
      { op: 'similar', tolerance: 12 },
    ];
    for (const { op, tolerance } of cases) {
      snippetClient = makeSnippetClient();
      const tools = createSelectionTools(conn.asConnection(), snippetClient);
      await callTool(tools, 'ps_modify_selection', { op, tolerance });
      const build = snippetClient.lastBuild();
      expect(build.name, op).toBe('growSelection');
      expect(build.params.mode, op).toBe(op);
      expect(build.params.tolerance, op).toBe(tolerance);
    }
  });

  it('op=grow defaults tolerance to 32 and anti_alias to true', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_modify_selection', { op: 'grow' });
    const build = snippetClient.lastBuild();
    expect(build.params.tolerance).toBe(32);
    expect(build.params.antiAlias).toBe(true);
  });

  // The important equivalence: moving grow/similar from ps_select's mode to
  // ps_modify_selection's op must not change behaviour. Both paths dispatch
  // the identical growSelection snippet with the identical param object —
  // this is what proves the move is behaviour-preserving, not a rewrite.
  it('deprecated ps_select mode=grow/similar builds the identical snippet + params as ps_modify_selection op=grow/similar', async () => {
    for (const mode of ['grow', 'similar'] as const) {
      const selectClient = makeSnippetClient();
      const modifyClient = makeSnippetClient();
      const selectTools = createSelectionTools(conn.asConnection(), selectClient);
      const modifyTools = createSelectionTools(conn.asConnection(), modifyClient);

      await callTool(selectTools, 'ps_select', { mode, tolerance: 44, anti_alias: false });
      await callTool(modifyTools, 'ps_modify_selection', {
        op: mode,
        tolerance: 44,
        anti_alias: false,
      });

      const selectBuild = selectClient.lastBuild();
      const modifyBuild = modifyClient.lastBuild();
      expect(selectBuild.name, mode).toBe(modifyBuild.name);
      expect(selectBuild.name, mode).toBe('growSelection');
      expect(selectBuild.params, mode).toEqual(modifyBuild.params);
    }
  });

  it('op=transform forwards scale / rotate / offset (defaulting identity)', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_modify_selection', {
      op: 'transform',
      scale_x_percent: 120,
      rotate_degrees: 15,
      offset_y: 40,
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('transformSelection');
    expect(build.params.scaleXPercent).toBe(120);
    expect(build.params.scaleYPercent).toBe(100);
    expect(build.params.rotateDegrees).toBe(15);
    expect(build.params.offsetX).toBe(0);
    expect(build.params.offsetY).toBe(40);
  });

  it('op=expand / contract / border / smooth dispatch modifySelectionEdge with mode + amount', async () => {
    const cases = [
      { op: 'expand', amount: 12, at_canvas_bounds: true },
      { op: 'contract', amount: 15, at_canvas_bounds: false },
      { op: 'border', amount: 8 },
      { op: 'smooth', amount: 6, at_canvas_bounds: false },
    ];
    for (const c of cases) {
      snippetClient = makeSnippetClient();
      const tools = createSelectionTools(conn.asConnection(), snippetClient);
      await callTool(tools, 'ps_modify_selection', c);
      const build = snippetClient.lastBuild();
      expect(build.name, c.op).toBe('modifySelectionEdge');
      expect(build.params.mode, c.op).toBe(c.op);
      expect(build.params.amount, c.op).toBe(c.amount);
      expect(build.params.atCanvasBounds, c.op).toBe(c.at_canvas_bounds ?? false);
    }
  });

  it('op=expand requires amount (schema rejects when missing)', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_modify_selection', { op: 'expand' });
    expect(result.isError).toBe(true);
  });

  it('an unknown modify_selection op returns an error without dispatching', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_modify_selection', { op: 'bogus' });
    expect(result.isError).toBe(true);
    expect(conn.executions.length).toBe(0);
  });

  // ---------- ps_selection_channel ----------

  it('op=save dispatches saveSelectionToChannel with the channel name', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_selection_channel', { op: 'save', channel_name: 'sky' });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('saveSelectionToChannel');
    expect(build.params.channelName).toBe('sky');
  });

  it('op=load dispatches loadSelectionFromChannel with channel + operation', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_selection_channel', {
      op: 'load',
      channel_name: 'sky',
      operation: 'add',
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('loadSelectionFromChannel');
    expect(build.params.channelName).toBe('sky');
    expect(build.params.operation).toBe('add');
  });

  it('selection_channel requires channel_name', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_selection_channel', { op: 'save' });
    expect(result.isError).toBe(true);
  });

  it('the selection_channel op field enumerates save/load/duplicate/delete', () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const tool = tools.find((t) => t.tool.name === 'ps_selection_channel')!;
    const schema = tool.tool.inputSchema as unknown as {
      properties: { op: { enum: string[] } };
    };
    expect(schema.properties.op.enum).toEqual(['save', 'load', 'duplicate', 'delete']);
  });

  // 2026-06-29 — duplicate/delete added after a ScriptListener capture
  // (DOM channel.duplicate() / .remove()).
  it('op=duplicate dispatches duplicateChannel with channel + optional new name', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_selection_channel', {
      op: 'duplicate',
      channel_name: 'sky',
      new_channel_name: 'sky-2',
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('duplicateChannel');
    expect(build.params.channelName).toBe('sky');
    expect(build.params.newName).toBe('sky-2');
  });

  it('op=duplicate omits newName when new_channel_name is not given', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_selection_channel', { op: 'duplicate', channel_name: 'sky' });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('duplicateChannel');
    expect(build.params.newName).toBeUndefined();
  });

  it('op=delete dispatches deleteChannel with the channel name', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_selection_channel', { op: 'delete', channel_name: 'sky' });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('deleteChannel');
    expect(build.params.channelName).toBe('sky');
  });

  it('an unknown selection_channel op returns an error without dispatching', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_selection_channel', {
      op: 'bogus',
      channel_name: 'x',
    });
    expect(result.isError).toBe(true);
    expect(conn.executions.length).toBe(0);
  });

  // ---------- ps_layer_mask ----------

  it('op=create / delete / apply dispatch to their mask snippets', async () => {
    const cases = [
      { op: 'create', snippetName: 'createLayerMask' },
      { op: 'delete', snippetName: 'deleteLayerMask' },
      { op: 'apply', snippetName: 'applyLayerMask' },
    ];
    for (const { op, snippetName } of cases) {
      snippetClient = makeSnippetClient();
      const tools = createSelectionTools(conn.asConnection(), snippetClient);
      await callTool(tools, 'ps_layer_mask', { op });
      expect(snippetClient.lastBuild().name, op).toBe(snippetName);
    }
  });

  // 2026-08 gradient build — op=gradient draws a fade into the mask via the
  // maskGradient snippet. Defaults + explicit params pinned across the bridge.
  it('op=gradient dispatches maskGradient with defaults', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_layer_mask', { op: 'gradient' });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('maskGradient');
    expect(build.params.fade_to).toBe('bottom');
    expect(build.params.start).toBe(0);
    expect(build.params.end).toBe(1);
    expect(build.params.extent).toBe('layer');
  });

  it('op=gradient forwards fade_to / start / end / extent', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_layer_mask', {
      op: 'gradient',
      fade_to: 'top',
      start: 0.25,
      end: 0.9,
      extent: 'canvas',
    });
    const build = snippetClient.lastBuild();
    expect(build.name).toBe('maskGradient');
    expect(build.params.fade_to).toBe('top');
    expect(build.params.start).toBe(0.25);
    expect(build.params.end).toBe(0.9);
    expect(build.params.extent).toBe('canvas');
  });

  it('layer_mask description keeps the adjustment-layer + frame-opening + mask-script guidance', () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const tool = tools.find((t) => t.tool.name === 'ps_layer_mask')!;
    const desc = tool.tool.description ?? '';
    expect(desc).toMatch(/[Aa]djustment layers/);
    expect(desc).toMatch(/If a selection is active.*reveals the selection/i);
    expect(desc).toMatch(/frame opening/i);
    // Keeps the model from hand-rolling what this tool already does.
    expect(desc).toMatch(/hand-written mask script/i);
  });

  it('an unknown layer_mask op returns an error without dispatching', async () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_layer_mask', { op: 'bogus' });
    expect(result.isError).toBe(true);
    expect(conn.executions.length).toBe(0);
  });

  // ---------- Sensei selectors (community tier) ----------
  // selectSubject/selectSky/focus_area each issue exactly ONE script
  // execution: the go-core snippet embeds selection_info (getSelectionInfo())
  // in its own return, computed inside that same execution right after the
  // op, so the handler reads result.selection_info directly rather than
  // re-reading it with a second script (which would pay getSelectionInfo's
  // doc.channels.add() + full-canvas-histogram cost twice for an identical
  // answer). Dispatch/param assertions below use lastBuild()/lastTimeout()
  // as usual — there is no second call to shift them.

  it('select_subject dispatches the selectSubject snippet via the SnippetClient', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_subject', {});
    expect(snippetClient.lastBuild().name).toBe('selectSubject');
  });

  it('select_subject issues exactly one script execution — no separate selection-info round trip', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_subject', {});
    expect(conn.executions.length).toBe(1);
    expect(snippetClient.allBuilds().map((b) => b.name)).toEqual(['selectSubject']);
  });

  it('select_subject result carries the bounds and coverage embedded in the snippet result', async () => {
    const infoConn = makeConnection({
      result: {
        selected: true,
        method: 'subject',
        selection_info: {
          has_selection: true,
          bounds: { left: 10, top: 20, right: 110, bottom: 220 },
          area_percent: 42.5,
        },
      },
    });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select_subject', {});
    expect(infoConn.executions.length).toBe(1);
    const structured = result.structuredContent as {
      selection_info?: { has_selection: boolean; area_percent?: number };
    };
    expect(structured.selection_info?.has_selection).toBe(true);
    expect(structured.selection_info?.area_percent).toBe(42.5);
    expect(textOf(result)).toContain('(10, 20) to (110, 220)');
    expect(textOf(result)).toContain('42.5%');
  });

  it('select_subject reports an empty result explicitly, not as a completed selection with no area', async () => {
    const infoConn = makeConnection({
      result: {
        selected: true,
        method: 'subject',
        selection_info: { has_selection: false },
      },
    });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select_subject', {});
    const structured = result.structuredContent as { selection_info?: { has_selection: boolean } };
    expect(structured.selection_info?.has_selection).toBe(false);
    expect(textOf(result)).toMatch(/empty/i);
  });

  // fragments_context.go's getSelectionInfo() histogram try/catch returns
  // `{ has_selection: true, error: '...' }` when the channel-store/histogram
  // step itself fails — a real selection exists but was not measured. Pinned
  // separately from the empty case: it must not read as "0.0% of canvas".
  it('select_subject reports unmeasured facts (not 0% coverage) when has_selection is true but bounds are missing', async () => {
    const infoConn = makeConnection({
      result: {
        selected: true,
        method: 'subject',
        selection_info: { has_selection: true, error: 'selection_info_failed: some PS error' },
      },
    });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select_subject', {});
    const text = textOf(result);
    expect(text).not.toMatch(/0\.0% of canvas/);
    expect(text).not.toMatch(/empty/i);
    expect(text).toContain('bounds/coverage could not be measured');
    expect(text).toContain('selection_info_failed: some PS error');
  });

  // A malformed/absent selection_info is UNKNOWN, never reported as "empty" —
  // an unreadable result is not evidence there is no selection.
  it('select_subject reports selection facts as unknown, not empty, when the result carries no selection_info', async () => {
    const infoConn = makeConnection({ result: { selected: true, method: 'subject' } });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select_subject', {});
    const text = textOf(result);
    expect(text).not.toMatch(/empty/i);
    expect(text).toMatch(/unknown/i);
  });

  // Phase 3c — pre-existing inline 120000 literal, now centralized in
  // src/utils/operation-timeouts.ts. Pins the value survived the move.
  it('select_subject forwards a 120s timeout to the executor', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_subject', {});
    expect(conn.lastTimeout()).toBe(120000);
  });

  it('select_sky forwards a 120s timeout to the executor', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_sky', {});
    expect(conn.lastTimeout()).toBe(120000);
  });

  it('select_subject defaults sample_all_layers to TRUE (PS 2026 active-layer-only workaround)', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_subject', {});
    expect(snippetClient.lastBuild().params.sampleAllLayers).toBe(true);
  });

  it('select_subject with selection_type=subtract forwards the right token', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_subject', { selection_type: 'subtract' });
    expect(snippetClient.lastBuild().params.selectionType).toBe('subtract');
  });

  // Migrated from the deleted selection-tools-pro.test.ts — schema-validation paths
  // for the now-CE-shipped Sensei tool.
  it('select_subject honors sample_all_layers=false', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_subject', { sample_all_layers: false });
    expect(snippetClient.lastBuild().params.sampleAllLayers).toBe(false);
  });

  it('select_subject accepts "add" selection_type', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_subject', { selection_type: 'add' });
    expect(snippetClient.lastBuild().params.selectionType).toBe('add');
  });

  it('select_subject rejects an out-of-enum selection_type', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_select_subject', { selection_type: 'multiply' });
    expect(result.isError).toBe(true);
  });

  it('select_sky dispatches the selectSky snippet via the SnippetClient', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select_sky', {});
    expect(snippetClient.lastBuild().name).toBe('selectSky');
  });

  it('select_sky result carries the bounds and coverage embedded in the snippet result', async () => {
    const infoConn = makeConnection({
      result: {
        selected: true,
        method: 'sky',
        selection_info: {
          has_selection: true,
          bounds: { left: 5, top: 400, right: 800, bottom: 600 },
          area_percent: 18.2,
        },
      },
    });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select_sky', {});
    expect(infoConn.executions.length).toBe(1);
    const structured = result.structuredContent as {
      selection_info?: { has_selection: boolean; area_percent?: number };
    };
    expect(structured.selection_info?.has_selection).toBe(true);
    expect(structured.selection_info?.area_percent).toBe(18.2);
    expect(textOf(result)).toContain('(5, 400) to (800, 600)');
    expect(textOf(result)).toContain('18.2%');
  });

  it('select_sky reports an empty result explicitly, not as a completed selection with no area', async () => {
    const infoConn = makeConnection({
      result: { selected: true, method: 'sky', selection_info: { has_selection: false } },
    });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select_sky', {});
    const structured = result.structuredContent as { selection_info?: { has_selection: boolean } };
    expect(structured.selection_info?.has_selection).toBe(false);
    expect(textOf(result)).toMatch(/empty/i);
  });

  it('select_sky surfaces connection failures as an error result', async () => {
    const errConn = makeConnection({ throwOnExecute: new Error('parameters not valid') });
    const tools = createSelectionTools(errConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select_sky', {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/parameters not valid/);
  });

  // ---------- mode=focus_area (folded from the retired ps_select_focus_area) ----------
  // Depth-of-field selection. Live-verified against PS 27.2.0: 12,344,844 px /
  // 0 partial pixels at the defaults below.

  it('mode=focus_area dispatches the selectFocusArea snippet', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'focus_area' });
    expect(snippetClient.lastBuild().name).toBe('selectFocusArea');
  });

  it('mode=focus_area issues exactly one script execution — no separate selection-info round trip', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'focus_area' });
    expect(conn.executions.length).toBe(1);
  });

  it('mode=focus_area forwards a 120s timeout to the executor', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'focus_area' });
    expect(conn.lastTimeout()).toBe(120000);
  });

  it('mode=focus_area defaults to the PS dialog radius and a hard edge', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'focus_area' });
    const { params } = snippetClient.lastBuild();
    expect(params.inFocusRadius).toBe(4.07);
    expect(params.softMask).toBe(false);
    expect(params.selectionType).toBe('replace');
  });

  it('mode=focus_area forwards in_focus_radius and soft_mask', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', {
      mode: 'focus_area',
      in_focus_radius: 12.5,
      soft_mask: true,
    });
    const { params } = snippetClient.lastBuild();
    expect(params.inFocusRadius).toBe(12.5);
    expect(params.softMask).toBe(true);
  });

  it('mode=focus_area combines via selection_type', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    await callTool(tools, 'ps_select', { mode: 'focus_area', selection_type: 'intersect' });
    expect(snippetClient.lastBuild().params.selectionType).toBe('intersect');
  });

  it('mode=focus_area rejects an out-of-range in_focus_radius', async () => {
    const tools = createAllSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_select', { mode: 'focus_area', in_focus_radius: 999 });
    expect(result.isError).toBe(true);
  });

  it('mode=focus_area result carries the bounds and coverage embedded in the snippet result', async () => {
    const infoConn = makeConnection({
      result: {
        selected: true,
        method: 'focus_area',
        whole_canvas_selected: false,
        warning: null,
        selection_info: {
          has_selection: true,
          bounds: { left: 0, top: 0, right: 400, bottom: 300 },
          area_percent: 60,
        },
      },
    });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select', { mode: 'focus_area' });
    expect(infoConn.executions.length).toBe(1);
    const structured = result.structuredContent as {
      selection_info?: { has_selection: boolean; area_percent?: number };
    };
    expect(structured.selection_info?.has_selection).toBe(true);
    expect(structured.selection_info?.area_percent).toBe(60);
    expect(textOf(result)).toContain('(0, 0) to (400, 300)');
    expect(textOf(result)).toContain('60.0%');
  });

  it('mode=focus_area reports an empty result explicitly, not as a completed selection with no area', async () => {
    const infoConn = makeConnection({
      result: {
        selected: true,
        method: 'focus_area',
        whole_canvas_selected: false,
        warning: null,
        selection_info: { has_selection: false },
      },
    });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select', { mode: 'focus_area' });
    const structured = result.structuredContent as { selection_info?: { has_selection: boolean } };
    expect(structured.selection_info?.has_selection).toBe(false);
    expect(textOf(result)).toMatch(/empty/i);
  });

  // whole_canvas_selected/warning diagnose the RAW pre-combine detection — the
  // schema tells the model to check this FIRST — so both must survive into
  // structuredContent, AND the warning must reach the text even when the
  // post-combine selection_info looks like an ordinary clean selection (the
  // exact case a selection_type='subtract' against a whole-canvas raw result
  // produces).
  it('mode=focus_area preserves whole_canvas_selected/warning in structuredContent and surfaces the warning in the text', async () => {
    const warningText =
      "Focus Area's detection covered the ENTIRE canvas before any selection_type combine, which is usually a non-result.";
    const infoConn = makeConnection({
      result: {
        selected: true,
        method: 'focus_area',
        whole_canvas_selected: true,
        warning: warningText,
        selection_type: 'subtract',
        selection_info: {
          has_selection: true,
          bounds: { left: 0, top: 0, right: 120, bottom: 100 },
          area_percent: 12.0,
        },
      },
    });
    const tools = createAllSelectionTools(infoConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select', {
      mode: 'focus_area',
      selection_type: 'subtract',
    });
    const structured = result.structuredContent as {
      whole_canvas_selected?: boolean;
      warning?: string | null;
    };
    expect(structured.whole_canvas_selected).toBe(true);
    expect(structured.warning).toBe(warningText);
    const text = textOf(result);
    expect(text).toContain('12.0% of canvas');
    expect(text).toMatch(/WARNING/);
    expect(text).toContain('ENTIRE canvas');
  });

  it('mode=focus_area surfaces connection failures as an error result', async () => {
    const errConn = makeConnection({ throwOnExecute: new Error('parameters not valid') });
    const tools = createSelectionTools(errConn.asConnection(), makeSnippetClient());
    const result = await callTool(tools, 'ps_select', { mode: 'focus_area' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/parameters not valid/);
  });

  // ---------- get_selection_preview (kept) ----------

  // DISTINCT bytes per file — a test that writes the same bytes to both paths
  // can't tell an overlay from a mask, so it still passes if the handler swaps
  // overlayBytes/maskBytes or pushes the overlay twice for 'both'. These must
  // differ so the assertions below actually pin which file landed where.
  const FAKE_OVERLAY_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x01]);
  const FAKE_MASK_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x02]);

  /** A fake connection that renders the (fake) overlay + mask JPEGs to disk,
   *  same as PS would, so getSelectionPreview's readFile calls succeed
   *  regardless of which `image` the tool actually asks for. Overlay and mask
   *  get DIFFERENT bytes so a test can assert which one actually came back,
   *  not just that some image did. */
  function makeRenderedPreviewConn(): FakePhotoshopConnection {
    const resultFor = ((script: string) => {
      const paths = Array.from(script.matchAll(/"([^"]+\.jpg)"/g))
        .map((m) => m[1].replace(/\\\\/g, '\\'))
        .filter((p, i, arr) => arr.indexOf(p) === i);
      const [overlayPath, maskPath] = paths;
      const writes = [
        mkdir(dirname(overlayPath), { recursive: true })
          .catch(() => undefined)
          .then(() => writeFile(overlayPath, FAKE_OVERLAY_JPEG)),
        mkdir(dirname(maskPath), { recursive: true })
          .catch(() => undefined)
          .then(() => writeFile(maskPath, FAKE_MASK_JPEG)),
      ];
      return Promise.all(writes).then(() => ({
        rendered: true,
        overlay_path: overlayPath,
        mask_path: maskPath,
        max_dimension: 800,
        selection_info: {
          has_selection: true,
          bounds: { left: 0, top: 0, right: 100, bottom: 100 },
          pixel_count: 10000,
          area_percent: 25,
          edge_complexity: 0.05,
        },
      }));
    }) as unknown as (script: string) => unknown;
    return makeConnection({ resultFor });
  }

  it('image defaults to overlay — one image is returned, not two', () => {
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const preview = tools.find((t) => t.tool.name === 'ps_get_selection_preview');
    const schema = preview?.tool.inputSchema as unknown as {
      properties: { image: { enum: string[]; default: string } };
    };
    expect(schema.properties.image.enum).toEqual(['overlay', 'mask', 'both']);
    expect(schema.properties.image.default).toBe('overlay');
  });

  it('get_selection_preview DEFAULTS to a single overlay image (no image param)', async () => {
    conn = makeRenderedPreviewConn();
    snippetClient = makeSnippetClient();
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_get_selection_preview', {});
    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toMatchObject({
      type: 'image',
      mimeType: 'image/jpeg',
      data: FAKE_OVERLAY_JPEG.toString('base64'),
    });
    expect(result.structuredContent).toMatchObject({ rendered: true });
  });

  it("get_selection_preview image:'mask' returns a single mask image", async () => {
    conn = makeRenderedPreviewConn();
    snippetClient = makeSnippetClient();
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_get_selection_preview', { image: 'mask' });
    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(2);
    expect(result.content[1]).toMatchObject({
      type: 'image',
      mimeType: 'image/jpeg',
      data: FAKE_MASK_JPEG.toString('base64'),
    });
  });

  it("get_selection_preview image:'both' returns overlay THEN mask, each with its own bytes", async () => {
    conn = makeRenderedPreviewConn();
    snippetClient = makeSnippetClient();
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_get_selection_preview', { image: 'both' });
    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(3);
    expect(result.content[1]).toMatchObject({
      type: 'image',
      mimeType: 'image/jpeg',
      data: FAKE_OVERLAY_JPEG.toString('base64'),
    });
    expect(result.content[2]).toMatchObject({
      type: 'image',
      mimeType: 'image/jpeg',
      data: FAKE_MASK_JPEG.toString('base64'),
    });
  });

  it('get_selection_preview returns text-only when no active selection', async () => {
    conn = makeConnection({
      result: {
        rendered: false,
        reason: 'no_active_selection',
        selection_info: { has_selection: false },
      },
    });
    snippetClient = makeSnippetClient();
    const tools = createSelectionTools(conn.asConnection(), snippetClient);
    const result = await callTool(tools, 'ps_get_selection_preview', {});
    expect(result.isError).toBeUndefined();
    expect(result.content).toHaveLength(1);
    expect(textOf(result)).toMatch(/no_active_selection/);
  });
});

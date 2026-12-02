import { describe, it, expect, beforeEach } from 'vitest';
import { createCameraRawTools } from '@editmamei/tools/camera-raw-tools.ts';
import { makeConnection, FakePhotoshopConnection } from '../fixtures/fake-connection.ts';
import { makeSnippetClient, FakeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import { assertToolShape, callTool } from '../fixtures/tool-helpers.ts';

// The go-core 'applyCameraRaw' snippet BODY +
// invocation shapes are pinned in go-core (camera_raw_test); these tests pin
// the handler contract — the snake_case -> ACR charID mapping and the {mode, keys}
// payload forwarded to the emitter.
describe('createCameraRawTools', () => {
  let conn: FakePhotoshopConnection;
  let sc: FakeSnippetClient;
  beforeEach(() => {
    conn = makeConnection();
    sc = makeSnippetClient();
  });

  const keysOf = (): Record<string, unknown> =>
    (sc.lastBuild().params as { keys: Record<string, unknown> }).keys;

  it('returns the ps_apply_camera_raw tool', () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    assertToolShape(tools);
    expect(tools.map((t) => t.tool.name)).toEqual(['ps_apply_camera_raw']);
  });

  it('mode enumerates apply/adjust_existing/read and defaults to apply', () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    const schema = tools[0].tool.inputSchema as unknown as {
      properties: { mode: { enum: string[]; default: string } };
    };
    expect(schema.properties.mode.enum).toEqual(['apply', 'adjust_existing', 'read']);
    expect(schema.properties.mode.default).toBe('apply');
  });

  it('apply maps Basic sliders to their ACR charIDs and auto-selects Custom WB', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    await callTool(tools, 'ps_apply_camera_raw', {
      temperature: 15,
      tint: -8,
      exposure: 0.5,
      contrast: 20,
      highlights: -40,
    });
    const b = sc.lastBuild();
    expect(b.name).toBe('applyCameraRaw');
    expect((b.params as { mode: string }).mode).toBe('apply');
    const keys = keysOf();
    expect(keys.Temp).toBe(15);
    expect(keys.Tint).toBe(-8);
    expect(keys.Ex12).toBe(0.5);
    expect(keys.Cr12).toBe(20);
    expect(keys.Hi12).toBe(-40);
    // Temp/Tint imply Custom white balance
    expect(keys.WBal).toBe('Cst ');
  });

  it('does NOT add a white-balance key when neither temperature nor tint is set', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    await callTool(tools, 'ps_apply_camera_raw', { exposure: 1.2, clarity: 10 });
    const keys = keysOf();
    expect(keys.Ex12).toBe(1.2);
    expect(keys.Cl12).toBe(10);
    expect('WBal' in keys).toBe(false);
  });

  it('maps nested detail/curve/color-grade/grain/vignette groups to their charIDs', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    await callTool(tools, 'ps_apply_camera_raw', {
      sharpening: { amount: 50, radius: 1.2, detail: 30, masking: 20 },
      noise_reduction: { luminance: 25, color: 30 },
      parametric_curve: { highlights: 20, shadows: -20 },
      color_grade: { shadow_hue: 188, balance: 20 },
      grain: { amount: 25 },
      post_crop_vignette: { amount: 30, roundness: 0 },
    });
    const keys = keysOf();
    expect(keys.Shrp).toBe(50);
    expect(keys.ShpR).toBe(1.2);
    expect(keys.ShpM).toBe(20);
    // trailing-space charIDs
    expect(keys['LNR ']).toBe(25);
    expect(keys['CNR ']).toBe(30);
    expect(keys.PC_H).toBe(20);
    expect(keys.PC_S).toBe(-20);
    expect(keys.STSH).toBe(188);
    expect(keys['STB ']).toBe(20);
    expect(keys.GRNA).toBe(25);
    expect(keys.PCVA).toBe(30);
    expect(keys.PCVR).toBe(0);
  });

  it('maps the lens (optics) group to VigA/VigM + defringe charIDs', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    await callTool(tools, 'ps_apply_camera_raw', {
      lens: {
        vignette_amount: -13,
        vignette_midpoint: 58,
        defringe_purple_amount: 4,
        defringe_green_hue_high: 69,
      },
    });
    const keys = keysOf();
    expect(keys.VigA).toBe(-13);
    expect(keys.VigM).toBe(58);
    expect(keys.DfPA).toBe(4);
    expect(keys.DPGH).toBe(69);
  });

  it('maps HSL groups to HA_/SA_/LA_ channel charIDs', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    await callTool(tools, 'ps_apply_camera_raw', {
      hsl: {
        hue: { orange: 10 },
        saturation: { red: 30 },
        luminance: { blue: -20 },
      },
    });
    const keys = keysOf();
    expect(keys.HA_O).toBe(10);
    expect(keys.SA_R).toBe(30);
    expect(keys.LA_B).toBe(-20);
  });

  it('adjust_existing forwards the mode and the changed keys', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    await callTool(tools, 'ps_apply_camera_raw', { mode: 'adjust_existing', exposure: -0.25 });
    const b = sc.lastBuild();
    expect((b.params as { mode: string }).mode).toBe('adjust_existing');
    expect(keysOf().Ex12).toBe(-0.25);
  });

  it('read forwards mode=read with an empty keys map', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    await callTool(tools, 'ps_apply_camera_raw', { mode: 'read', exposure: 1 });
    const b = sc.lastBuild();
    expect((b.params as { mode: string }).mode).toBe('read');
    // read ignores slider inputs (collects no keys)
    expect(Object.keys(keysOf()).length).toBe(0);
  });

  it('rejects an unknown mode via schema validation without dispatching', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    const result = await callTool(tools, 'ps_apply_camera_raw', { mode: 'bogus' });
    expect(result.isError).toBe(true);
    expect(conn.executions.length).toBe(0);
  });

  // The Camera Raw filter is structurally exposed to the same
  // first-engine-init cliff as ps_open_document; it gets the same 120s
  // budget (centralized in src/utils/operation-timeouts.ts) instead of the
  // bare 30s executor default.
  it('forwards a 120s timeout to the executor', async () => {
    const tools = createCameraRawTools(conn.asConnection(), sc);
    await callTool(tools, 'ps_apply_camera_raw', { exposure: 0.5 });
    expect(conn.lastTimeout()).toBe(120000);
  });
});

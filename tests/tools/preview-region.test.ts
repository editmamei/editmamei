import { describe, it, expect } from 'vitest';
import { createPreviewTools } from '@editmamei/tools/preview-tools.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import { makeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import { callTool } from '../fixtures/tool-helpers.ts';

async function previewScript(args: Record<string, unknown>): Promise<string> {
  const conn = makeConnection({ result: { ok: true, width_px: 10, height_px: 10 } });
  const tools = createPreviewTools(conn.asConnection(), makeSnippetClient());
  await callTool(tools, 'ps_get_preview', args);
  return conn.executions.map((e) => e.script).join('\n');
}

describe('ps_get_preview region', () => {
  it('crops to the box before the resize, clamped to the canvas', async () => {
    const script = await previewScript({
      region: { left: 100.4, top: 50, right: 700, bottom: 400.2 },
    });
    expect(script).toContain('Math.max(0, 100)');
    expect(script).toContain("Math.min(dup.width.as('px'), 700)");
    expect(script).toContain("Math.min(dup.height.as('px'), 401)");
    expect(script.indexOf('dup.crop(')).toBeGreaterThan(-1);
    expect(script.indexOf('dup.crop(')).toBeLessThan(script.indexOf('dup.resizeImage('));
  });

  it('never upscales: only reduces when the long edge passes the cap', async () => {
    const script = await previewScript({ region: { left: 0, top: 0, right: 10, bottom: 10 } });
    expect(script).toMatch(/if \(longEdge > 2048\)/);
  });

  it('keeps an explicit max_dimension with a region', async () => {
    const script = await previewScript({
      region: { left: 0, top: 0, right: 10, bottom: 10 },
      max_dimension: 512,
    });
    expect(script).toMatch(/if \(longEdge > 512\)/);
  });

  it('adds no crop without a region', async () => {
    const script = await previewScript({});
    expect(script).not.toContain('dup.crop(');
    expect(script).toMatch(/if \(longEdge > 1024\)/);
  });

  it.each([
    { left: 10, top: 10, right: 10, bottom: 50 },
    { left: 10, top: 60, right: 50, bottom: 50 },
    { left: 'a', top: 0, right: 5, bottom: 5 },
  ])('refuses an unusable region %j without touching Photoshop', async (region) => {
    const conn = makeConnection({ result: { ok: true } });
    const tools = createPreviewTools(conn.asConnection(), makeSnippetClient());
    const res = await callTool(tools, 'ps_get_preview', { region });
    expect(res.isError).toBe(true);
    expect(conn.executions).toHaveLength(0);
  });
});

describe('ps_get_preview layered copy', () => {
  it('flattens the copy before it is cropped or resized, as the export does', async () => {
    const script = await previewScript({ region: { left: 0, top: 0, right: 10, bottom: 10 } });
    const flatten = script.indexOf('dup.flatten()');
    expect(flatten).toBeGreaterThan(-1);
    expect(flatten).toBeLessThan(script.indexOf('dup.crop('));
    expect(flatten).toBeLessThan(script.indexOf('dup.resizeImage('));
  });
});

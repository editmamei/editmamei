import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createPreviewTools } from '@editmamei/tools/preview-tools.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import { makeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import { callTool } from '../fixtures/tool-helpers.ts';

/** A Photoshop that saves the preview where the script says and reports these sizes. */
function photoshop(sizes: Record<string, unknown>) {
  return makeConnection({
    resultFor: (script) => {
      const path = /var outFile = new File\(("(?:[^"\\]|\\.)*")\)/.exec(script)?.[1];
      if (path) writeFileSync(JSON.parse(path) as string, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
      return { ok: true, width_px: 1024, height_px: 768, ...sizes };
    },
  });
}

async function preview(sizes: Record<string, unknown>, args: Record<string, unknown> = {}) {
  const conn = photoshop(sizes);
  const res = await callTool(
    createPreviewTools(conn.asConnection(), makeSnippetClient()),
    'ps_get_preview',
    args
  );
  expect(res.isError).toBeFalsy();
  return { res, text: (res.content?.at(-1) as { text: string }).text, script: conn.lastScript() };
}

describe('ps_get_preview says how its pixels map to the document', () => {
  it('whole document', async () => {
    const { res, text } = await preview({ document_width_px: 4096, document_height_px: 3072 });
    expect(text).toContain('The document is 4096x3072 px');
    expect(text).toContain('multiply by 4.');
    expect(res.structuredContent).toMatchObject({
      document_width: 4096,
      document_height: 3072,
      scale: 4,
      positions: expect.stringContaining('multiply by 4.'),
    });
  });

  it('a region, as Photoshop clamped it', async () => {
    const { res, text } = await preview(
      {
        document_width_px: 4096,
        document_height_px: 3072,
        shown: { left: 2048, top: 1536, right: 4096, bottom: 3072 },
      },
      { region: { left: 2048, top: 1536, right: 9000, bottom: 9000 } }
    );
    expect(text).toContain('shows x 2048 to 4096, y 1536 to 3072 of it');
    expect(text).toContain('multiply by 2, then add 2048 to x and 1536 to y.');
    expect(res.structuredContent).toMatchObject({ scale: 2, offset_x: 2048, offset_y: 1536 });
  });

  it('reads the document size after the flatten and before the crop and the resize', async () => {
    const { script } = await preview({}, { region: { left: 0, top: 0, right: 10, bottom: 10 } });
    const at = script.indexOf("var docW = dup.width.as('px')");
    expect(at).toBeGreaterThan(script.indexOf('dup.flatten()'));
    expect(at).toBeLessThan(script.indexOf('dup.crop('));
    expect(at).toBeLessThan(script.indexOf('dup.resizeImage('));
  });

  it('says nothing about sizes it was not given', async () => {
    const { res, text } = await preview({});
    expect(text).not.toContain('The document is');
    expect(res.structuredContent).not.toHaveProperty('scale');
  });
});

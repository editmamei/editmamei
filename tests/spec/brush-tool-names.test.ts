/**
 * The brush-stroke tool tables, checked through the shipping Go core.
 *
 * `UNSCRIPTABLE_BRUSH_TOOLS` (TS) mirrors `unscriptableBrushTools` in
 * go-core/brushes.go. Building every schema tool through the binary pins the
 * mirror both ways: a tool TS refuses must be refused by Go too, and every
 * other tool must build. It also pins the Photoshop tool name each stroke
 * selects, for the names Photoshop 28.0.1 (Windows 11) refused.
 */

import { describe, it, expect } from 'vitest';
import { goBuild, goCoreBinaryAvailable } from './_helpers.ts';
import {
  SUPPORTED_BRUSH_TOOLS,
  UNSCRIPTABLE_BRUSH_TOOLS,
} from '@editmamei/api/brush-tool-names.ts';

const path = [
  { x: 10, y: 10 },
  { x: 90, y: 10 },
];
const paramsFor = (tool: string): Record<string, unknown> => ({
  tool,
  path,
  brush_size: 20,
  ...(tool === 'clone_stamp' || tool === 'healing_brush' ? { source_point: { x: 5, y: 5 } } : {}),
});

describe.skipIf(!goCoreBinaryAvailable)('spec: brush tool names', () => {
  it('the Go core refuses exactly the tools TS refuses, and builds every other one', async () => {
    for (const tool of SUPPORTED_BRUSH_TOOLS) {
      const build = goBuild('applyBrushStroke', paramsFor(tool));
      if (tool in UNSCRIPTABLE_BRUSH_TOOLS) {
        await expect(build, `${tool} should be refused by Go`).rejects.toThrow("can't run");
      } else {
        await expect(build, `${tool} should build`).resolves.toContain('var __bw_toolNm = "');
      }
    }
  });

  it('strokes the art history brush as artBrushTool, never the refused artHistoryBrushTool', async () => {
    const jsx = await goBuild('applyBrushStroke', paramsFor('art_history_brush'));
    expect(jsx).toContain('var __bw_toolNm = "artBrushTool";');
    expect(jsx).not.toContain('artHistoryBrushTool');
  });
});

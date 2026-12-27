import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { TOOL_TIERS } from '@editmamei/core/tool-tiers.ts';
import { CutObjectError, type cutObject } from '@editmamei/detection/cut-object.ts';
import { ModelMissingError } from '@editmamei/detection/runtime.ts';
import { decodePng } from '@editmamei/editors/photocraft/image.ts';
import { createGimpObjectTools } from '@editmamei/tools/gimp-object-tools.ts';
import { TOOL_TIMEOUT_BUDGETS_MS } from '@editmamei/utils/operation-timeouts.ts';
import {
  gimpSelection,
  resetGimpSelections,
  setGimpSelection,
} from '@editmamei/verbs/adapters/gimp-state.ts';
import { gimpCore } from '@editmamei/verbs/families/core/gimp.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';
import { makeGimpBackend } from '../fixtures/fake-gimp-session.ts';
import { maskJpeg } from '../fixtures/ps-see.ts';
import { assertToolShape, callTool } from '../fixtures/tool-helpers.ts';

type Cut = typeof cutObject;
const textOf = (r: ToolResult) =>
  (r.content ?? []).map((c) => (c as { text?: string }).text).join();

function harness(cut: Cut) {
  const dir = mkdtempSync(join(tmpdir(), 'em-gimp-object-'));
  const files: string[] = [];
  let mask: ReturnType<typeof decodePng> | undefined;
  const gimp = makeGimpBackend({
    resultFor: (op, args) => {
      if (op === 'preview') {
        files.push(String(args.out_path));
        writeFileSync(String(args.out_path), maskJpeg(0.25));
        return { document_width: 8, document_height: 4 };
      }
      if (op === 'load_mask') {
        files.push(String(args.path));
        mask = decodePng(readFileSync(String(args.path)));
        return { channel: args.name, selected_pixels: 8, fraction: 0.25 };
      }
      return undefined;
    },
  });
  gimp.tempPath = (name) => join(dir, name);
  const tools = createGimpObjectTools(gimp.asBackend(), { cut });
  return { gimp, tools, files, mask: () => mask };
}

const quarter: Cut = async (_sam, _img, { width, height }) => ({
  gray: new Uint8Array(width * height).map((_, i) => (i % width < width / 4 ? 255 : 0)),
  width,
  height,
  quality: 0.9,
  coverage: 0.25,
  found: { prompt: 'box' },
});

describe('gimp_select_object', () => {
  it('is one well-formed dev-tier tool with a time budget', () => {
    const { tools } = harness(quarter);
    expect(tools.map((t) => t.tool.name)).toEqual(['gimp_select_object', 'gimp_cut_out']);
    assertToolShape(tools);
    expect(TOOL_TIERS['gimp_select_object']).toBe('dev');
    expect(TOOL_TIMEOUT_BUDGETS_MS['gimp_select_object']).toBeGreaterThanOrEqual(60_000);
  });

  it('cuts in photo pixels, saves the mask as the named channel, and leaves no file behind', async () => {
    const prompts: unknown[] = [];
    const h = harness((sam, img, doc, prompt) => {
      prompts.push(prompt);
      return quarter(sam, img, doc, prompt);
    });
    const region = { x: 1, y: 1, width: 4, height: 2 };
    const r = await callTool(h.tools, 'gimp_select_object', { image: 3, name: 'Cut', region });
    expect(r.isError).toBeFalsy();
    expect(prompts).toEqual([{ box: [1, 1, 5, 3] }]);
    expect(h.gimp.allOps()).toEqual(['preview', 'load_mask']);
    expect(h.gimp.calls[0]!.args).toMatchObject({ image: 3, filters: false });
    expect(h.mask()).toMatchObject({ width: 8, height: 4 });
    expect([h.mask()!.data[0], h.mask()!.data[2 * 4]]).toEqual([255, 0]);
    expect(r.structuredContent).toMatchObject({ channel: 'Cut', mask_quality: 0.9 });
    expect(h.files).toHaveLength(2);
    expect(h.files.filter((f) => existsSync(f))).toEqual([]);
  });

  it('takes one of region, label and sky, never two or none', async () => {
    const h = harness(quarter);
    const region = { x: 1, y: 1, width: 4, height: 2 };
    for (const a of [{}, { sky: false }, { region, label: 'dog' }, { region, sky: true }]) {
      const r = await callTool(h.tools, 'gimp_select_object', { image: 3, name: 'Cut', ...a });
      expect(textOf(r)).toContain('Give region, label or sky');
    }
    expect(h.gimp.calls).toEqual([]);
  });

  it('a failed cut or a missing model is said in words, saves no channel, and cleans up', async () => {
    for (const e of [
      new CutObjectError('No dog found in the image.', 'bad_input'),
      new ModelMissingError('pro/x.onnx'),
    ]) {
      const h = harness(async () => {
        throw e;
      });
      const r = await callTool(h.tools, 'gimp_select_object', {
        image: 3,
        name: 'C',
        label: 'dog',
      });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain(e.message);
      expect(h.gimp.allOps()).toEqual(['preview']);
      expect(h.files.filter((f) => existsSync(f))).toEqual([]);
    }
  });
});

describe('select mode=object and named_object in GIMP', () => {
  afterEach(() => resetGimpSelections());

  function bound(fail?: string) {
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const ctx: BindContext = {
      doc: { editor: 'gimp', id: '3' },
      has: () => true,
      invoke: async (tool, args) => {
        calls.push({ tool, args });
        if (tool === fail) return { content: [{ type: 'text', text: 'no' }], isError: true };
        return tool === 'gimp_select_object'
          ? { content: [], structuredContent: { found: { label: 'dog' }, mask_quality: 0.9 } }
          : { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
      },
    };
    return { calls, ctx };
  }
  const run = (mode: string, a: Record<string, unknown>, ctx: BindContext) =>
    gimpCore.select![mode]!.run({ mode, ...a }, ctx);

  it('the cut meets the current selection as any shape does, and its own channel goes', async () => {
    setGimpSelection('3', 'before');
    const { calls, ctx } = bound();
    const r = await run('named_object', { label: 'dog', combine: 'add', feather_px: 4 }, ctx);
    const cut = calls[0]!.args.name;
    expect(calls[0]).toMatchObject({
      tool: 'gimp_select_object',
      args: { image: 3, label: 'dog' },
    });
    const [copy, shape] = calls.filter((c) => c.tool === 'gimp_select');
    expect(copy!.args).toMatchObject({ mode: 'channel', source: 'before' });
    expect(shape!.args).toMatchObject({
      mode: 'channel',
      source: cut,
      name: copy!.args.name,
      combine: 'add',
      feather_px: 4,
    });
    expect(gimpSelection('3')).toBe(copy!.args.name);
    expect(JSON.stringify(calls.slice(3))).toContain(String(cut));
    expect(r.structuredContent).toMatchObject({ has_selection: true, mask_quality: 0.9 });
  });

  it('a cut that fails leaves the current selection as it was', async () => {
    setGimpSelection('3', 'before');
    const { calls, ctx } = bound('gimp_select_object');
    const region = { x: 0, y: 0, width: 9, height: 9 };
    expect((await run('object', { region }, ctx)).isError).toBe(true);
    expect(calls).toHaveLength(1);
    expect(gimpSelection('3')).toBe('before');
  });
});

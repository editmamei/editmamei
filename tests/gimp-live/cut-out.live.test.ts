/**
 * gimp_cut_out and gimp_select_object against real headless GIMP, checked by the pixels: what a
 * channel selects in one image lands in another at the size and place given, masked, and its own
 * image stays as it was. An outline is redrawn along the fur it runs through.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { detectGimp, type GimpInstall } from '@editmamei/backends/gimp/detect.ts';
import { GimpBackend } from '@editmamei/backends/gimp/backend.ts';
import type { ToolDefinition } from '@editmamei/core/tool-registry.ts';
import { createGimpAdjustmentTools } from '@editmamei/tools/gimp-adjustment-tools.ts';
import { createGimpCoreTools } from '@editmamei/tools/gimp-core-tools.ts';
import { createGimpDocumentTools } from '@editmamei/tools/gimp-document-tools.ts';
import { createGimpInspectTools } from '@editmamei/tools/gimp-inspect-tools.ts';
import { createGimpObjectTools } from '@editmamei/tools/gimp-object-tools.ts';
import { createGimpSelectionTools } from '@editmamei/tools/gimp-selection-tools.ts';
import { callTool } from '../fixtures/tool-helpers.ts';
import {
  LIVE_READY_TIMEOUT_MS,
  pixelAt,
  readPng,
  readyGimpRegistry,
  maxAbsDiff,
  type PngKind,
  writeFur,
  writeRgbaFlat,
  writeRgbaSquare,
} from './support.ts';

vi.setConfig({ testTimeout: 60_000 });

const REQUIRE_GIMP = process.env.EDITMAMEI_REQUIRE_GIMP === '1';
const install: GimpInstall | null = await detectGimp();

it('GIMP must actually be detected when EDITMAMEI_REQUIRE_GIMP=1 (cut-out)', () => {
  if (!REQUIRE_GIMP) return;
  expect(install, 'EDITMAMEI_REQUIRE_GIMP=1 but detectGimp() found no install').not.toBeNull();
});

describe.skipIf(!install)('gimp_cut_out against real headless GIMP', () => {
  let workDir: string;
  let backend: GimpBackend;
  let tools: ToolDefinition[];
  let reach = 16;

  const run = async (name: string, args: Record<string, unknown>) => {
    const r = await callTool(tools, name, args);
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    return r.structuredContent as Record<string, unknown>;
  };
  const open = async (file_path: string) =>
    Number((await run('gimp_open_document', { file_path })).image);
  const exported = async (image: number, name: string) => {
    const file_path = join(workDir, name);
    await run('gimp_export', { image, file_path });
    return readPng(file_path);
  };

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'em-gimp-cut-out-'));
    backend = new GimpBackend(install, {
      sessionOptions: { rootDir: join(workDir, 'session-root') },
    });
    tools = [
      ...createGimpCoreTools(backend),
      ...createGimpDocumentTools(backend),
      ...createGimpAdjustmentTools(backend),
      ...createGimpInspectTools(backend),
      ...createGimpSelectionTools(backend),
      // The model's part is a plain block, as it draws fur: GIMP does the edge.
      ...createGimpObjectTools(backend, {
        cut: async (_sam, _img, { width, height }) => {
          const px = width / 160;
          return {
            gray: new Uint8Array(width * height).map((_, i) => {
              const [x, y] = [(i % width) / px, Math.floor(i / width) / px];
              return x >= 40 && x < 120 && y >= 40 && y < 120 ? 255 : 0;
            }),
            width,
            height,
            quality: 0.9,
            coverage: 0.25,
            found: { prompt: 'main' },
            hair: reach * px,
          };
        },
      }),
    ];
    await readyGimpRegistry((name, args) => callTool(tools, name, args));
    writeRgbaFlat(join(workDir, 'black.png'), 200, 160, [0, 0, 0], 255);
    writeRgbaFlat(join(workDir, 'red.png'), 80, 60, [200, 0, 0], 255);
    // Green from (20, 10) to (40, 30), see-through around it.
    writeRgbaSquare(join(workDir, 'square.png'), 80, 60, 20, 10, 20, [0, 200, 0]);
  }, LIVE_READY_TIMEOUT_MS);

  afterAll(async () => {
    await backend.shutdown();
    rmSync(workDir, { recursive: true, force: true });
  });

  it('copies, measures and places, masked, at the size and place given', async () => {
    const image = await open(join(workDir, 'black.png'));
    const source = await open(join(workDir, 'red.png'));
    const copy = Number((await run('gimp_cut_out', { op: 'copy', image: source })).image);
    expect(copy).not.toBe(source);
    const shape = { x: 20, y: 10, width: 20, height: 20 };
    await run('gimp_select', { image: copy, mode: 'rectangle', name: 'Cut', ...shape });
    expect(await run('gimp_cut_out', { op: 'measure', image: copy, channel: 'Cut' })).toMatchObject(
      { width: 80, height: 60, box: [20, 10, 20, 20] }
    );
    const strip = { op: 'measure', image: copy, channel: 'Cut', keep: [0, 25, 30, 10] };
    expect((await run('gimp_cut_out', strip)).box).toEqual([20, 25, 10, 5]);
    const none = await run('gimp_cut_out', { op: 'measure', image: copy });
    expect(none.box ?? null).toBeNull();

    // The thing doubled, at (60, 40): the 10 px kept around it land outside that.
    const placed = await run('gimp_cut_out', {
      op: 'place',
      image,
      from_image: copy,
      channel: 'Cut',
      keep: [10, 0, 40, 40],
      to: [40, 20, 80, 80],
      name: 'Thing',
    });
    expect(placed).toMatchObject({ layer: 'Thing', x: 40, y: 20, width: 80, height: 80 });
    const shown = await exported(image, 'placed.png');
    for (const [x, y] of [
      [63, 43],
      [96, 76],
      [80, 60],
    ] as const) {
      expect(pixelAt(shown, x, y)[0], `${x},${y}`).toBeGreaterThan(190);
    }
    // Red came along behind the mask, and none of it shows.
    for (const [x, y] of [
      [55, 60],
      [105, 60],
      [80, 35],
      [80, 85],
    ] as const) {
      expect(pixelAt(shown, x, y), `${x},${y}`).toEqual([0, 0, 0]);
    }
    const tree = (await run('gimp_inspect', { what: 'layers', image: source })).layers;
    expect(tree).toHaveLength(1);
    expect(pixelAt(await exported(source, 'source.png'), 5, 5)).toEqual([200, 0, 0]);
    for (const i of [copy, source, image]) await run('gimp_close_document', { image: i });
  });

  it('keeps what was see-through see-through, and refuses a part outside the image', async () => {
    const image = await open(join(workDir, 'black.png'));
    const source = await open(join(workDir, 'square.png'));
    const copy = Number((await run('gimp_cut_out', { op: 'copy', image: source })).image);
    const all = { x: 0, y: 0, width: 80, height: 60 };
    await run('gimp_select', { image: copy, mode: 'rectangle', name: 'Cut', ...all });
    const place = { op: 'place', image, from_image: copy, channel: 'Cut', name: 'Square' };
    await run('gimp_cut_out', { ...place, keep: [0, 0, 80, 60], to: [0, 0, 80, 60] });
    const shown = await exported(image, 'square-placed.png');
    expect(pixelAt(shown, 30, 20)).toEqual([0, 200, 0]);
    expect(pixelAt(shown, 5, 5)).toEqual([0, 0, 0]);
    const r = await callTool(tools, 'gimp_cut_out', {
      ...place,
      keep: [60, 0, 40, 40],
      to: [0, 0, 40, 40],
    });
    expect(r.isError).toBe(true);
    const tree = (await run('gimp_inspect', { what: 'layers', image })).layers;
    expect(tree).toHaveLength(2);
    for (const i of [copy, source, image]) await run('gimp_close_document', { image: i });
  });

  /** The fur picture, selected and placed over black: what shows is what was selected. */
  async function furOverBlack(kind: PngKind, scale = 1, strand = 14) {
    const side = 160 * scale;
    writeFur(join(workDir, `fur-${kind}-${scale}.png`), kind, scale, strand);
    writeRgbaFlat(join(workDir, `blank-${scale}.png`), side, side, [0, 0, 0], 255);
    const source = await open(join(workDir, `fur-${kind}-${scale}.png`));
    const image = await open(join(workDir, `blank-${scale}.png`));
    const got = await run('gimp_select_object', { image: source, name: 'Fur', subject: true });
    const whole = [0, 0, side, side];
    const place = { op: 'place', image, from_image: source, channel: 'Fur', name: 'Fur' };
    await run('gimp_cut_out', { ...place, keep: whole, to: whole });
    const shown = await exported(image, `placed-${kind}-${scale}.png`);
    for (const i of [source, image]) await run('gimp_close_document', { image: i });
    return { got, green: (x: number, y: number) => pixelAt(shown, x, y)[1] };
  }

  // Of the green that is behind the fur, 45 to 50 shows where it was selected too.
  it.each(['rgb', 'rgb16', 'gray', 'indexed'] as const)(
    'redraws the outline along the strands that stand out of it: %s',
    async (kind) => {
      const { got, green } = await furOverBlack(kind);
      expect(got).toMatchObject({ channel: 'Fur', hair_edge_px: 16 });
      expect(green(76, 33), 'halfway up a strand').toBeGreaterThan(90);
      expect(green(80, 33), 'between two strands').toBeLessThan(15);
      expect(green(30, 100), 'beside the block, within reach').toBeLessThan(15);
      expect(green(80, 100), 'inside').toBeGreaterThan(170);
      expect(green(10, 100), 'far off').toBe(0);
    }
  );

  it('does the same in a large area, which it mats on a smaller copy, and moves nothing', async () => {
    const k = 28;
    reach = 5;
    const { got, green } = await furOverBlack('rgb', k, 3).finally(() => (reach = 16));
    expect(got).toMatchObject({ hair_edge_px: 5 * k });
    expect(green(77 * k, 38 * k), 'up a strand').toBeGreaterThan(150);
    expect(green(81 * k, 38 * k), 'between two strands').toBeLessThan(15);
    for (const [inside, outside] of [
      [40 * k + 8, 40 * k - 8],
      [120 * k - 8, 120 * k + 8],
    ] as const) {
      expect(green(inside, 100 * k), `${inside} across`).toBeGreaterThan(150);
      expect(green(outside, 100 * k), `${outside} across`).toBeLessThan(20);
    }
    expect(green(80 * k, 120 * k - 8), 'inside the lower edge').toBeGreaterThan(150);
    expect(green(80 * k, 120 * k + 8), 'under the lower edge').toBeLessThan(20);
  });

  it('leaves the document as it was, and a smooth outline where the band takes all of it', async () => {
    writeFur(join(workDir, 'fur-kept.png'));
    const image = await open(join(workDir, 'fur-kept.png'));
    await run('gimp_add_adjustment', { image, type: 'gaussian_blur', radius: 6 });
    const layers = async () => (await run('gimp_inspect', { what: 'layers', image })).layers;
    const before = await layers();
    const photo = await exported(image, 'kept-before.png');
    const drawn = await run('gimp_select_object', { image, name: 'Fur', subject: true });
    expect(drawn).toMatchObject({ hair_edge_px: 16 });
    reach = 60;
    try {
      const smooth = await run('gimp_select_object', { image, name: 'Smooth', subject: true });
      expect(smooth).not.toHaveProperty('hair_edge_px');
    } finally {
      reach = 16;
    }
    expect((await run('gimp_cut_out', { op: 'measure', image, channel: 'Smooth' })).box).toEqual([
      40, 40, 80, 80,
    ]);
    expect(await layers()).toEqual(before);
    expect(maxAbsDiff(await exported(image, 'kept-after.png'), photo)).toBe(0);
    await run('gimp_close_document', { image });
  });
});

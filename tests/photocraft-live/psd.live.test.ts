/**
 * Export and the PSD round trip: a document with a whole-image adjustment and a masked one is
 * saved as a PSD, closed, and opened again. The layers come back as editable adjustment layers
 * (same names, kinds, settings, masks and order), and the reopened PSD renders the same pixels as
 * the document did before the save. The flattened formats are checked by their own bytes.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toneChart } from '@editmamei/verbs/reference/charts.ts';
import { encodePng } from '@editmamei/verbs/reference/image.ts';
import { compare } from '@editmamei/verbs/reference/metrics.ts';
import {
  CALL_TIMEOUT_MS,
  liveSettings,
  openInPhotoCraft,
  readImage,
  requireMode,
  startEngine,
  START_TIMEOUT_MS,
  textOf,
  type LiveEngine,
} from './support.ts';

interface LayerRow {
  name: string;
  kind: string;
  mask: boolean;
  visible: boolean;
  adjustment?: string;
  settings?: Record<string, unknown>;
}

let engine: LiveEngine;
let chart: string;

beforeAll(async () => {
  engine = await startEngine('psd', liveSettings());
  await requireMode(engine);
  chart = join(engine.home, 'tone.png');
  writeFileSync(chart, encodePng(toneChart(), { alpha: false }));
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

async function layers(document: string): Promise<LayerRow[]> {
  const r = await engine.ok('inspect', { document });
  const rows = r.structuredContent?.layers;
  if (!Array.isArray(rows)) throw new Error(`inspect listed no layers: ${JSON.stringify(r)}`);
  return (rows as LayerRow[]).map(({ name, kind, mask, visible, adjustment, settings }) => ({
    name,
    kind,
    mask,
    visible,
    adjustment,
    settings,
  }));
}

/** Open the chart and add an inverting layer, then an exposure layer masked to a rectangle. */
async function layeredDocument(): Promise<string> {
  const document = await openInPhotoCraft(engine, chart);
  await engine.ok('add_adjustment', { document, type: 'invert' });
  await engine.ok('select', {
    document,
    mode: 'rectangle',
    region: { x: 100, y: 60, width: 200, height: 200 },
  });
  await engine.ok('add_adjustment', { document, type: 'exposure', exposure: 1 });
  return document;
}

describe('PhotoCraft export and the PSD round trip', () => {
  it(
    'a PSD keeps its adjustment layers and masks, and renders the same when reopened',
    async () => {
      const document = await layeredDocument();
      const before = join(engine.writeRoot, 'roundtrip-before.png');
      const psd = join(engine.writeRoot, 'roundtrip.psd');
      const after = join(engine.writeRoot, 'roundtrip-after.png');
      let reopened: string | undefined;
      try {
        const saved = await layers(document);
        expect(saved.map((l) => [l.kind, l.adjustment, l.mask])).toEqual([
          ['Adjustment', 'exposure', true],
          // Made with nothing selected, so it has no mask to hide anything with.
          ['Adjustment', 'invert', false],
          ['Pixel', undefined, false],
        ]);
        await engine.ok('export_photo', { document, file_path: before, overwrite: true });
        await engine.ok('export_photo', { document, file_path: psd, overwrite: true });
        expect(readFileSync(psd).subarray(0, 4).toString('latin1')).toBe('8BPS');
        await engine.ok('close_photo', { document });

        reopened = await openInPhotoCraft(engine, psd);
        expect(await layers(reopened)).toEqual(saved);
        await engine.ok('export_photo', { document: reopened, file_path: after, overwrite: true });
        const d = compare(readImage(before), readImage(after));
        expect(d.sameSize).toBe(true);
        expect(d.max).toBeLessThanOrEqual(1);
      } finally {
        await engine.call('close_photo', { document: reopened ?? document });
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    'JPEG, WebP and TIFF exports are flattened copies in their own format',
    async () => {
      const document = await layeredDocument();
      try {
        const png = join(engine.writeRoot, 'formats.png');
        await engine.ok('export_photo', { document, file_path: png, overwrite: true });
        const jpg = join(engine.writeRoot, 'formats.jpg');
        await engine.ok('export_photo', { document, file_path: jpg, quality: 95, overwrite: true });
        // A JPEG at quality 95 sits close to the lossless PNG of the same composite.
        const d = compare(readImage(png), readImage(jpg));
        expect(d.sameSize).toBe(true);
        expect(d.p95).toBeLessThanOrEqual(3);

        const webp = join(engine.writeRoot, 'formats.webp');
        await engine.ok('export_photo', { document, file_path: webp, overwrite: true });
        const w = readFileSync(webp);
        expect([w.subarray(0, 4).toString('latin1'), w.subarray(8, 12).toString('latin1')]).toEqual(
          ['RIFF', 'WEBP']
        );

        const tif = join(engine.writeRoot, 'formats.tif');
        await engine.ok('export_photo', { document, file_path: tif, overwrite: true });
        expect(['II*\0', 'MM\0*']).toContain(readFileSync(tif).subarray(0, 4).toString('latin1'));

        // Flattened copies leave the open document as it was: still layered, still the PNG chart.
        expect((await layers(document)).length).toBe(3);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    'refuses an export outside the write folder and writes nothing',
    async () => {
      const document = await openInPhotoCraft(engine, chart);
      try {
        const outside = join(engine.home, 'outside.png');
        rmSync(outside, { force: true });
        const r = await engine.call('export_photo', { document, file_path: outside });
        expect(r.isError).toBe(true);
        // The refusal itself, naming the folder exports may go to; not any other failure.
        expect(textOf(r)).toMatch(/inside the PhotoCraft output folder/);
        expect(textOf(r)).toContain(engine.writeRoot);
        expect(existsSync(outside)).toBe(false);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );
});

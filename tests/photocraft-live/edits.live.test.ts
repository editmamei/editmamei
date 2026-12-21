/**
 * Edits through the verbs, checked by the pixels: each conformance case (src/verbs/reference)
 * opens its chart in PhotoCraft, runs its verb calls, exports a PNG, and the export is decoded
 * here and compared with the reference's own computation. Adjust, mask and geometry, each
 * through the engine's real path to PhotoCraft.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CASES, CHARTS, type ConformanceCase } from '@editmamei/verbs/reference/cases.ts';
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
  type LiveEngine,
} from './support.ts';

let engine: LiveEngine;
const charts: Partial<Record<ConformanceCase['chart'], string>> = {};

beforeAll(async () => {
  engine = await startEngine('edits', liveSettings());
  await requireMode(engine);
  for (const [name, make] of Object.entries(CHARTS)) {
    const file = join(engine.home, `${name}-chart.png`);
    writeFileSync(file, encodePng(make(), { alpha: false }));
    charts[name as ConformanceCase['chart']] = file;
  }
  // The first open starts PhotoCraft: give it the long wait once, here.
  const warm = await openInPhotoCraft(engine, charts.tone!);
  await engine.ok('close_photo', { document: warm });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

describe('PhotoCraft edits match the reference', () => {
  // The control for every check below: an export with no edit is the chart itself, so a
  // difference measured after an edit is the edit's, not the export's.
  it(
    'an unedited export is the chart',
    async () => {
      const document = await openInPhotoCraft(engine, charts.tone!);
      try {
        const out = join(engine.writeRoot, 'unedited.png');
        await engine.ok('export_photo', { document, file_path: out, overwrite: true });
        const d = compare(readImage(charts.tone!), readImage(out));
        expect(d.sameSize).toBe(true);
        expect(d.max).toBeLessThanOrEqual(1);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );

  for (const c of CASES) {
    it(
      c.name,
      async () => {
        const source = readImage(charts[c.chart]!);
        const document = await openInPhotoCraft(engine, charts[c.chart]!);
        try {
          for (const s of c.steps) await engine.ok(s.verb, { ...s.args, document });
          const out = join(engine.writeRoot, `${c.name}.png`);
          await engine.ok('export_photo', { document, file_path: out, overwrite: true });
          const reference = c.reference(source);
          const d = compare(reference, readImage(out));
          console.log(
            `${c.expect.padEnd(10)} ${c.name.padEnd(24)} ${d.sameSize ? `mean ${d.mean.toFixed(2)} p95 ${d.p95.toFixed(2)} max ${d.max.toFixed(1)} visible ${(d.visible * 100).toFixed(2)}%` : `size ${d.width} x ${d.height}`}`
          );
          expect(d.sameSize).toBe(true);
          if (c.expect === 'exact') {
            // Same math: within rounding everywhere.
            expect(d.p95).toBeLessThanOrEqual(2);
            expect(d.max).toBeLessThanOrEqual(3);
          } else {
            // Same intent, not the same formula (the conformance report is where these are judged
            // by eye). Here: never grossly off, which catches a wrong operation, and, where the
            // size is kept, a change of at least an eighth of the reference's own, which catches
            // an edit that did nothing (a no-op measures about 0). PhotoCraft's gentlest is
            // clarity, a Camera Raw filter there, at about a fifth of the reference's change.
            expect(d.p95).toBeLessThanOrEqual(15);
            const wanted = compare(source, reference);
            if (wanted.sameSize) {
              const made = compare(source, readImage(out));
              expect(made.mean).toBeGreaterThanOrEqual(wanted.mean / 8);
            }
          }
          // A masked edit lands where the selection was. p95 can't see a wrong edge (a misplaced
          // or unexpanded selection, a rectangle for an ellipse covers 2 to 4% of the chart), so
          // the share of visibly different pixels is bounded too: anti-aliased edges, no more.
          // PhotoCraft measures the same on every platform: 0.29% on the ellipse's edge, 0.06% at
          // most on the rectangles, where an edge 1 px out would be about 0.24%.
          if (c.name.startsWith('masked_')) {
            expect(d.p95).toBeLessThanOrEqual(2);
            expect(d.visible).toBeLessThanOrEqual(c.name.includes('ellipse') ? 0.005 : 0.002);
          }
        } finally {
          await engine.call('close_photo', { document });
        }
      },
      CALL_TIMEOUT_MS
    );
  }
});

describe('PhotoCraft preview', () => {
  it(
    "gives the document's own size and the factor from the picture to it",
    async () => {
      const chart = readImage(charts.tone!);
      const document = await openInPhotoCraft(engine, charts.tone!);
      try {
        const r = await engine.ok('preview', { document, max_px: 256 });
        const s = r.structuredContent as Record<string, unknown>;
        const picture = { width: Number(s.width), height: Number(s.height) };
        expect([s.document_width, s.document_height]).toEqual([chart.width, chart.height]);
        expect(Math.max(picture.width, picture.height)).toBeLessThanOrEqual(256);
        const long = Math.max(chart.width, chart.height) / Math.max(picture.width, picture.height);
        expect(s.scale).toBeCloseTo(long, 2);
        expect(String(s.positions)).toContain(`${chart.width}x${chart.height}`);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );
});

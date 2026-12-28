/**
 * Through a real PhotoCraft: an edit that washes the photo out or turns its blacks gray says so,
 * a mild one does not, and what a person without the module's mindsets gets for a plan.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePng, type RgbaImage } from '@editmamei/verbs/reference/image.ts';
import {
  CALL_TIMEOUT_MS,
  liveSettings,
  openInPhotoCraft,
  requireMode,
  startEngine,
  START_TIMEOUT_MS,
  textOf,
  type LiveEngine,
  type ToolResult,
} from './support.ts';

let engine: LiveEngine;
let photo: string;

/** True blacks at the left, then every gray up to a light one. */
function ramp(): RgbaImage {
  const width = 640;
  const height = 400;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const level = Math.round((x / width) * 210);
      data.set([level, level, level, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

beforeAll(async () => {
  engine = await startEngine('tone', liveSettings());
  await requireMode(engine);
  photo = join(engine.home, 'ramp.png');
  writeFileSync(photo, encodePng(ramp(), { alpha: false }));
  const warm = await openInPhotoCraft(engine, photo);
  await engine.ok('close_photo', { document: warm });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

const warningOf = (r: ToolResult) => String(r.structuredContent?.warning ?? '');

describe('an edit of the tones in PhotoCraft', () => {
  it.each([
    ['a strong exposure', { type: 'exposure', exposure: 1.5 }, /near white now/],
    [
      'a curve whose black point is lifted',
      {
        type: 'curves',
        points: [
          [0, 70],
          [255, 235],
        ],
      },
      /blacks have turned gray/,
    ],
    ['a mild gamma', { type: 'levels', gamma: 1.2 }, /^$/],
  ])(
    '%s',
    async (_what, edit, says) => {
      const document = await openInPhotoCraft(engine, photo);
      try {
        expect(warningOf(await engine.ok('add_adjustment', { ...edit, document }))).toMatch(says);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    'is told at the end of a list of steps, beside a crop',
    async () => {
      const document = await openInPhotoCraft(engine, photo);
      try {
        const r = await engine.ok('run_steps', {
          steps: [
            {
              tool: 'crop',
              args: { document, region: { x: 0, y: 0, width: 620, height: 400 } },
            },
            { tool: 'add_adjustment', args: { document, type: 'exposure', exposure: 1.5 } },
          ],
        });
        expect(warningOf(r)).toMatch(/near white now/);
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );
});

describe('without a module', () => {
  it(
    'plan_edit gives the general plan, and status and tool_guide stay short',
    async () => {
      const document = await openInPhotoCraft(engine, photo);
      try {
        const plan = await engine.ok('plan_edit', { op: 'plan', document });
        expect(plan.structuredContent).toMatchObject({ mindset: null, needs_pro: true });
        expect(textOf(plan)).toContain('general way to a good result');
        const design = await engine.ok('plan_edit', { op: 'plan', job: 'design' });
        expect(textOf(design)).toContain('one or two type families');
        const status = await engine.ok('status');
        expect(status.structuredContent).not.toHaveProperty('families');
        expect(JSON.stringify(status.content).length).toBeLessThan(2500);
        const tools = await engine.ok('tool_guide');
        expect(JSON.stringify(tools.structuredContent)).toContain('add_adjustment');
      } finally {
        await engine.call('close_photo', { document });
      }
    },
    CALL_TIMEOUT_MS
  );
});

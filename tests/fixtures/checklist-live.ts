/**
 * One edit and one design with a checklist, through a real editor: the same steps and the same
 * findings in every editor the engine works in. The caller has started the engine with only that
 * editor, and every document here is one these steps open or make.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { encodePng } from '@editmamei/verbs/reference/image.ts';
import {
  painted,
  type Answer,
  type LiveEngine,
  type ToolResult,
} from '../photocraft-live/support.ts';

const CUP = [400, 160, 560, 320] as const;
const PATTERN = [120, 60, 280, 220] as const;
const inside = (x: number, y: number, [x1, y1, x2, y2]: readonly number[]): boolean =>
  x >= x1! && x < x2! && y >= y1! && y < y2!;

/** A gray room with a yellowed white cup, and a pattern finer than what the check compares by. */
const room = () =>
  painted(640, 480, (x, y) => {
    if (inside(x, y, CUP)) return [238, 216, 150];
    if (inside(x, y, PATTERN)) return ((x >> 4) + (y >> 4)) % 2 ? [190, 70, 60] : [60, 90, 170];
    const v = 110 + Math.round(y / 8);
    return [v, v, v];
  });

const fields = (r: ToolResult): Answer => (r.structuredContent ?? {}) as Answer;
const criticOf = (r: ToolResult): Answer => {
  expect(fields(r).critic, JSON.stringify(r.content)).toBeDefined();
  return fields(r).critic as Answer;
};
const results = (r: ToolResult): string[] =>
  (criticOf(r).checklist as Answer[]).map((p) => String(p.result));

/** `folder`: where the editor may read and write. */
export async function editWithChecklist(engine: LiveEngine, folder: string): Promise<void> {
  mkdirSync(folder, { recursive: true });
  const file = join(folder, 'room.png');
  writeFileSync(file, encodePng(room(), { alpha: false }));
  const { document } = fields(await engine.ok('open_photo', { file_path: file }));
  expect(typeof document).toBe('string');
  const on = { document };
  const save = (name: string) =>
    engine.ok('export_photo', { ...on, file_path: join(folder, name), overwrite: true });
  try {
    const planned = await engine.ok('plan_edit', {
      ...on,
      op: 'plan',
      checklist: [
        { goal: 'The cup is white', check: 'neutral', region: [...CUP] },
        { goal: 'The pattern stays as it is', check: 'kept', region: [...PATTERN] },
        { goal: 'Square', check: 'shape', value: '1:1' },
        { goal: 'The cup has no hard edge' },
        { goal: 'The room stays as it is', check: 'kept' },
      ],
    });
    expect((fields(planned).checklist as Answer[])[4]).toMatchObject({
      check: 'look',
      wanted: 'kept',
    });
    const before = await engine.ok('plan_edit', { ...on, op: 'review' });
    expect(results(before)).toEqual(['not_met', 'met', 'not_met', 'look', 'look']);
    expect(criticOf(before).checklist[0].found).toContain('yellow');

    await engine.ok('select', {
      ...on,
      mode: 'rectangle',
      region: { x: CUP[0], y: CUP[1], width: CUP[2] - CUP[0], height: CUP[3] - CUP[1] },
    });
    await engine.ok('add_adjustment', { ...on, type: 'hue_saturation', saturation: -100 });
    await engine.ok('crop', { ...on, region: { x: 97, y: 0, width: 480, height: 480 } });
    const done = await save('done.png');
    expect(results(done).slice(0, 3)).toEqual(['met', 'met', 'met']);
    expect(criticOf(done).problems).toEqual([]);

    const cast = await engine.ok('add_adjustment', {
      ...on,
      type: 'curves',
      channel: 'blue',
      points: [
        [0, 0],
        [255, 150],
      ],
      mask_from_selection: false,
    });
    expect(JSON.stringify(cast.content)).toContain('What was gray or white in the photo');
    const spoiled = criticOf(await save('spoiled.png'));
    expect(spoiled.checklist[1].result).toBe('not_met');
    expect(String(spoiled.problems)).toContain('has turned yellow');
  } finally {
    await engine.call('close_photo', on);
  }
}

/** `smallerCopies`: whether the editor can save a copy smaller than the document. */
export async function designWithChecklist(
  engine: LiveEngine,
  folder: string,
  smallerCopies = true
): Promise<void> {
  mkdirSync(folder, { recursive: true });
  await engine.ok('plan_edit', {
    op: 'plan',
    job: 'design',
    checklist: [
      { goal: 'The title', check: 'words', value: 'Harbor Night' },
      { goal: 'The date', check: 'words', value: '14 March' },
      { goal: 'The size of the file', check: 'size', value: '400x500' },
    ],
  });
  const made = await engine.ok('new_canvas', { width: 800, height: 1000, fill: '#102030' });
  const { document } = fields(made);
  expect(typeof document).toBe('string');
  const on = { document };
  try {
    const write = (text: string, at: [number, number], size_px: number) =>
      engine.ok('text', { ...on, op: 'create', text, at, size_px, color: '#ffffff' });
    await write('Harbor Night', [60, 80], 80);
    await write('Doors at 8', [80, 95], 70);
    await write('By the old lighthouse', [500, 800], 60);
    const advised = criticOf(await engine.ok('plan_edit', { ...on, op: 'review' })).checklist[2];
    if (smallerCopies) expect(advised.found).toContain('long_edge_px 500');
    else {
      expect(advised).toMatchObject({ result: 'not_met', found: 'it is 800 x 1000' });
    }
    const save = (name: string, more: Answer = {}) =>
      engine.ok('export_photo', {
        ...on,
        file_path: join(folder, name),
        overwrite: true,
        ...more,
      });
    const r = await save('design.png', smallerCopies ? { long_edge_px: 500 } : {});
    expect(results(r)).toEqual(['met', 'not_met', smallerCopies ? 'met' : 'not_met']);
    const problems = String(criticOf(r).problems);
    expect(problems).toMatch(/"By the old lighthouse" runs \d+ px off the page/);
    expect(problems).toContain('overlap');
    await engine.ok('resize', { ...on, long_edge_px: 500 });
    expect(results(await save('small.png'))[2]).toBe('met');
  } finally {
    await engine.call('close_photo', on);
  }
}

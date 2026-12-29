/** The checklist and its check on a real PhotoCraft: what is met, what is not, what an edit spoiled. */
import { afterAll, beforeAll, describe, it } from 'vitest';
import { designWithChecklist, editWithChecklist } from '../fixtures/checklist-live.ts';
import {
  CALL_TIMEOUT_MS,
  liveSettings,
  requireMode,
  startEngine,
  START_TIMEOUT_MS,
  type LiveEngine,
} from './support.ts';

let engine: LiveEngine;

beforeAll(async () => {
  engine = await startEngine('checklist', { ...liveSettings(), EDITMAMEI_EDITOR: 'photocraft' });
  await requireMode(engine);
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

describe('a checklist in PhotoCraft', () => {
  it(
    'holds an edit to its points',
    () => editWithChecklist(engine, engine.writeRoot),
    CALL_TIMEOUT_MS
  );
  it(
    'holds a design to its words',
    () => designWithChecklist(engine, engine.writeRoot),
    CALL_TIMEOUT_MS
  );
});

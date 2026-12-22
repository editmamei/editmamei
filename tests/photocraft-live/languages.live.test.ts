/**
 * Text, layer names, saved selections, checkpoints and file names in every language of LANGUAGES,
 * written to a real PhotoCraft and read back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LANGUAGES } from '../fixtures/languages.ts';
import { expectedRound, languageRound, type VerbCall } from '../fixtures/language-round.ts';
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
  engine = await startEngine('languages', liveSettings());
  await requireMode(engine);
  const made = await engine.ok('new_canvas', { width: 64, height: 64, editor: 'photocraft' });
  await engine.ok('close_photo', { document: made.structuredContent!.document });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

const call: VerbCall = async (verb, args) => (await engine.ok(verb, args)).structuredContent ?? {};

describe('PhotoCraft in every language', () => {
  it.each(Object.entries(LANGUAGES))(
    '%s comes back as it was written',
    async (_language, value) => {
      const round = await languageRound(call, 'photocraft', value, engine.writeRoot);
      expect(round).toEqual(expectedRound(value));
    },
    // A call gives up well before its test does, so a hang is reported with the verb that hung.
    3 * CALL_TIMEOUT_MS
  );
});

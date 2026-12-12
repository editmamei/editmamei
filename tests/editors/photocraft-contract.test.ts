/**
 * PhotoCraft's binding contract. Its bindings run PhotoCraft directly (no tool schema to check
 * against, see contract.test.ts), so the check is against PhotoCraft itself: every op's example,
 * run through PhotoCraft's binding, may send only command ids the saved catalogue lists
 * (tests/fixtures/photocraft/commands.json, from scripts/photocraft-commands.ts) with only the
 * parameter names each one documents. A renamed command or parameter in a new PhotoCraft fails
 * here once the catalogue is refreshed, not in someone's window.
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { isDirect, VerbError } from '@editmamei/verbs/types.ts';
import {
  photocraftAdapter,
  resetPhotoCraftSelections,
} from '@editmamei/verbs/adapters/photocraft.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { PINNED_COMMANDS } from '@editmamei/backends/photocraft/backend.ts';
import { CATALOGUE, fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

/**
 * Examples that can't finish against the fake, each for a stated reason. A new one fails until it
 * is looked at and listed here.
 */
const EXPECTED_THROWS = new Set([
  // The fake writes no composite file for the preview to read back.
  'preview default',
  // The examples set options PhotoCraft refuses rather than drops (save, color_profile).
  'close_photo default',
  'export_photo default',
]);

/** Parameters a command takes that its documentation names in prose, not as "name": keys. */
const PROSE_PARAMS: Record<string, string[]> = {};

function problems(id: string, params: Record<string, unknown>): string[] {
  const declared = CATALOGUE.commands[id];
  if (!declared) return [`${id}: PhotoCraft ${CATALOGUE.photocraft} has no such command`];
  const known = new Set([...declared, ...(PROSE_PARAMS[id] ?? [])]);
  return Object.keys(params)
    .filter((k) => !known.has(k))
    .map((k) => `${id}: no parameter ${k} (it takes ${declared.join(', ')})`);
}

// Each case is a fresh PhotoCraft: no selection this session made carries over.
beforeEach(() => resetPhotoCraftSelections());
afterAll(() => {
  setPhotoCraft(undefined);
  resetPhotoCraftSelections();
});

describe('PhotoCraft binding contract', () => {
  it('pins only commands the catalogue lists', () => {
    expect(PINNED_COMMANDS.filter((id) => !CATALOGUE.commands[id])).toEqual([]);
  });

  it('every PhotoCraft binding runs directly', () => {
    const tooled = Object.entries(photocraftAdapter.bindings).flatMap(([verb, ops]) =>
      Object.entries(ops ?? {})
        .filter(([, b]) => b && !isDirect(b))
        .map(([op]) => `${verb} ${op}`)
    );
    expect(tooled).toEqual([]);
  });

  const cases: [string, string][] = [];
  for (const v of CORE_VERBS) {
    for (const o of v.ops)
      if (photocraftAdapter.bindings[v.name]?.[o.name]) cases.push([v.name, o.name]);
  }

  /** Calls PhotoCraft takes, for ops whose own example it refuses: their commands get checked too. */
  const PLAIN: [string, string, Record<string, unknown>][] = [
    ['close_photo', 'default', {}],
    ['export_photo', 'default', { file_path: 'out/plain.psd' }],
  ];
  it.each(PLAIN)(
    '%s %s (plain call) sends only what PhotoCraft has',
    async (verbName, op, args) => {
      const pc = fakePhotoCraft({ mode: 'headless' });
      setPhotoCraft(pc.backend);
      const verb = CORE_VERBS.find((v) => v.name === verbName)!;
      await photocraftAdapter.bindings[verbName]![op]!.run(checkVerbArgs(verb, op, args), {
        doc: { editor: 'photocraft', id: '0' },
        invoke: async (tool) => {
          throw new Error(`a direct binding called the tool ${tool}`);
        },
        has: () => false,
      });
      expect(pc.sent.length + pc.log.filter((l) => l.tool === 'doc_save').length).toBeGreaterThan(
        0
      );
      expect(pc.sent.flatMap((s) => problems(s.id, s.params))).toEqual([]);
    }
  );

  it.each(cases)(
    '%s %s sends only commands and parameters PhotoCraft has',
    async (verbName, op) => {
      const pc = fakePhotoCraft({ mode: 'headless' });
      setPhotoCraft(pc.backend);
      const verb = CORE_VERBS.find((v) => v.name === verbName)!;
      const example = verb.ops.find((o) => o.name === op)!.example;
      expect(example, `${verbName} ${op} has no example`).toBeDefined();
      const binding = photocraftAdapter.bindings[verbName]![op]!;
      const key = `${verbName} ${op}`;
      let threw: unknown;
      try {
        await binding.run(checkVerbArgs(verb, op, example!), {
          doc: { editor: 'photocraft', id: '0' },
          invoke: async (tool) => {
            throw new Error(`a direct binding called the tool ${tool}`);
          },
          has: () => false,
        });
      } catch (e) {
        threw = e;
      }
      if (threw && !EXPECTED_THROWS.has(key)) {
        throw new Error(`${key} refused its own example: ${String(threw)}`);
      }
      if (!threw) {
        expect(EXPECTED_THROWS.has(key), `${key} no longer throws: take it off the list`).toBe(
          false
        );
      }
      if (threw && !(threw instanceof VerbError) && !EXPECTED_THROWS.has(key)) throw threw;
      expect(pc.sent.flatMap((s) => problems(s.id, s.params))).toEqual([]);
    }
  );
});

/**
 * A name asked for with its accents stored one way finds the thing whose name stores them the
 * other way, in every editor, and every other name is passed on as given.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { normNameHelper } from '@editmamei/api/extendscript/_helpers.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { ACCENTED_NAMES } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { namesExisting, respell } from '@editmamei/verbs/respell.ts';
import { LANGUAGES, USER_TEXT, freeTextFields } from '../fixtures/languages.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

const NFC = 'Verão 한글'.normalize('NFC');
const NFD = NFC.normalize('NFD');

const spelled = (names: string[], args: Record<string, unknown>, verb = 'layer', op = 'set') =>
  respell(verb, op, args, async () => names);

describe('respell', () => {
  it('uses the spelling the document has, either way round', async () => {
    expect(NFC).not.toBe(NFD);
    expect(await spelled([NFD], { layer: NFC })).toEqual({ layer: NFD });
    expect(await spelled([NFC], { layer: NFD })).toEqual({ layer: NFC });
  });

  it('keeps a name the document has as given, or lacks', async () => {
    expect(await spelled([NFC, NFD], { layer: NFC })).toEqual({ layer: NFC });
    expect(await spelled(['Other é'], { layer: NFC })).toEqual({ layer: NFC });
  });

  it('keeps a name that matches two spellings, neither as given', async () => {
    const [a, b, c] = ['é é', 'e\u0301 é', 'é e\u0301'];
    expect(await spelled([b, c], { layer: a })).toEqual({ layer: a });
  });

  it('reads the document only for a name with two spellings', async () => {
    const read = async (): Promise<string[]> => {
      throw new Error('read the document');
    };
    for (const layer of ['Curves 1', '夏祭', 'Straße']) {
      expect(await respell('layer', 'set', { layer }, read)).toEqual({ layer });
    }
    await expect(respell('layer', 'set', { layer: NFC }, read)).rejects.toThrow(
      'read the document'
    );
  });

  it('respells lists and the layers annotations point at', async () => {
    expect(await spelled([NFD], { layers: ['Logo', NFC] }, 'layer', 'group')).toEqual({
      layers: ['Logo', NFD],
    });
    const mark = { type: 'rectangle', layer: NFC, label: NFC };
    expect(await spelled([NFD], { annotations: [mark, { label: 'x' }] }, 'preview')).toEqual({
      annotations: [{ ...mark, layer: NFD }, { label: 'x' }],
    });
  });

  it('leaves a new name as typed', async () => {
    expect(await spelled([NFD], { layer: NFC, name: NFC })).toEqual({ layer: NFD, name: NFC });
    const name = { name: NFC };
    expect(await spelled([NFD], name, 'saved_selection', 'save')).toEqual(name);
    expect(await spelled([NFD], name, 'saved_selection', 'load')).toEqual({ name: NFD });
  });

  it('knows for every field that takes words whether it names something in the document', () => {
    // Not found in the document: words and new names, and what belongs to the editor itself.
    const NOT_IN_DOCUMENT = [
      'action_name',
      'action_set_name',
      'annotations[].label',
      'annotations[].layer', // handled inside annotations
      'brush',
      'camera_profile',
      'checkpoint_id',
      'filter',
      'font',
      'name',
      'new_name',
      'preset',
      'save_as',
      'sky',
      'sky_name',
      'text',
    ];
    const fields = new Set(CORE_VERBS.flatMap(freeTextFields).filter((f) => USER_TEXT.has(f)));
    const unsorted = [...fields].filter(
      (f) => namesExisting('any', 'any', f.replace('[]', '')) === NOT_IN_DOCUMENT.includes(f)
    );
    expect(unsorted).toEqual([]);
  });
});

describe('a layer whose accents are stored the other way', () => {
  const setLayer = CORE_VERBS.find((v) => v.name === 'layer')!;
  const call = { op: 'set', layer: NFC, visible: false };

  function engine(replies: (tool: string, args: Record<string, unknown>) => unknown) {
    const sent: { tool: string; args: Record<string, unknown> }[] = [];
    const verbs = new VerbEngine({
      adapters: [photoshopAdapter, gimpAdapter, photocraftAdapter],
      has: () => true,
      invoke: async (tool, args): Promise<ToolResult> => {
        sent.push({ tool, args });
        return {
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: (replies(tool, args) ?? {}) as Record<string, unknown>,
        };
      },
      executeScript: async (body) => (body === ACCENTED_NAMES ? { names: [NFD] } : {}),
    });
    return { verbs, sent };
  }

  it('is found in Photoshop', async () => {
    const { verbs, sent } = engine(() => undefined);
    await verbs.call(setLayer, { ...call, document: 'ps:1' });
    expect(sent.map((s) => s.args.layer_name).filter(Boolean)).toEqual([NFD]);
  });

  it('is found in GIMP, inside a group', async () => {
    const { verbs, sent } = engine((tool, args) =>
      tool === 'gimp_inspect' && args.what === 'layers'
        ? { layers: [{ name: 'Set', is_group: true, children: [{ name: NFD }] }] }
        : undefined
    );
    await verbs.call(setLayer, { ...call, document: 'gimp:1' });
    expect(sent.at(-1)).toMatchObject({ tool: 'gimp_layer', args: { layer: NFD } });
  });

  it('is still asked for as given when the document cannot be read', async () => {
    const { verbs, sent } = engine((tool) => {
      if (tool === 'gimp_inspect') throw new Error('busy');
      return undefined;
    });
    await verbs.call(setLayer, { ...call, document: 'gimp:1' });
    expect(sent.at(-1)).toMatchObject({ tool: 'gimp_layer', args: { layer: NFC } });
  });

  describe('in PhotoCraft', () => {
    beforeAll(() => {
      const pc = fakePhotoCraft({
        mode: 'headless',
        layers: [{ name: 'Set', children: [{ name: NFD }] }],
        savedSelections: [NFD],
        paths: [NFD],
      });
      setPhotoCraft(pc.backend);
    });
    afterAll(() => setPhotoCraft(undefined));

    it.each([
      ['layer', call],
      ['saved_selection', { op: 'load', name: NFC }],
      ['path', { op: 'to_selection', path: NFC }],
    ])('is found by %s', async (name, args) => {
      const { verbs } = engine(() => undefined);
      const verb = CORE_VERBS.find((v) => v.name === name)!;
      const r = await verbs.call(verb, { ...args, document: 'pc:0' });
      expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    });
  });
});

describe("Photoshop's own name match", () => {
  const normName = new Function(`${normNameHelper}; return normName;`)() as (s: string) => string;

  it('tells every language apart, and matches each name with itself', () => {
    const names = Object.values(LANGUAGES);
    expect(names.map(normName).every(Boolean)).toBe(true);
    expect(new Set(names.map(normName)).size).toBe(names.length);
  });

  it('keeps names apart that differ only in an accent, a dotless i or a sharp s', () => {
    for (const [a, b] of [
      ['Avó', 'Avô'],
      ['kış', 'kis'],
      ['Maße', 'Masse'],
    ]) {
      expect(normName(a)).not.toBe(normName(b));
    }
  });
});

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
import { accentedNamesScript } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { kindNamed, respell } from '@editmamei/verbs/respell.ts';
import { VerbError, type DocumentNames } from '@editmamei/verbs/types.ts';
import { LANGUAGES, USER_TEXT, freeTextFields } from '../fixtures/languages.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

const NFC = 'Verão 한글'.normalize('NFC');
const NFD = NFC.normalize('NFD');

const none: DocumentNames = { layers: [], selections: [], paths: [] };
const spelled = (layers: string[], args: Record<string, unknown>, verb = 'layer', op = 'set') =>
  respell(verb, op, args, async () => ({ ...none, layers }));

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
    const read = async (): Promise<DocumentNames> => {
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
  });

  it('compares a name with names of its own kind only', async () => {
    const read = async () => ({ layers: [NFD], selections: [NFC], paths: [NFC] });
    expect(await respell('layer', 'set', { layer: NFC }, read)).toEqual({ layer: NFD });
    const flipped = async () => ({ layers: [NFC], selections: [NFD], paths: [NFC] });
    expect(await respell('layer', 'set', { layer: NFC }, flipped)).toEqual({ layer: NFC });
    const load = await respell('saved_selection', 'load', { name: NFC }, flipped);
    expect(load).toEqual({ name: NFD });
    const paths = async () => ({ layers: [NFC], selections: [NFC], paths: [NFD] });
    expect(await respell('path', 'to_selection', { path: NFC }, paths)).toEqual({ path: NFD });
  });

  it('respells the name of a saved selection an op uses or replaces', async () => {
    const read = async () => ({ ...none, selections: [NFD] });
    for (const op of ['save', 'import', 'load', 'duplicate', 'delete']) {
      const got = await respell('saved_selection', op, { name: NFC, new_name: NFC }, read);
      expect(got, op).toEqual({ name: NFD, new_name: NFC });
    }
    expect(await respell('selection_preview', 'default', { name: NFC }, read)).toEqual({
      name: NFD,
    });
    expect(await respell('modify_selection', 'feather', { save_as: NFC }, read)).toEqual({
      save_as: NFD,
    });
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
      'sky',
      'sky_name',
      'text',
    ];
    const fields = new Set(CORE_VERBS.flatMap(freeTextFields).filter((f) => USER_TEXT.has(f)));
    const unsorted = [...fields].filter(
      (f) =>
        (kindNamed('any', 'any', f.replace('[]', '')) !== undefined) === NOT_IN_DOCUMENT.includes(f)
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
      executeScript: async (body) =>
        body === accentedNamesScript(1) ? { ...none, layers: [NFD] } : {},
      // The names sent are what this is about, not the picture after them.
      previewsAllowed: () => false,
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
      tool === 'gimp_inspect' && args.what === 'document'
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

  it('passes on that GIMP restarted, which it says only once', async () => {
    const { verbs, sent } = engine((tool) => {
      if (tool === 'gimp_inspect') {
        throw new VerbError('gimp_session_restarted: reopen the file', 'edit_failed');
      }
      return undefined;
    });
    const r = await verbs.call(setLayer, { ...call, document: 'gimp:1' });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain('gimp_session_restarted');
    expect(sent.map((s) => s.tool)).toEqual(['gimp_inspect']);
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

describe('the names Photoshop reports', () => {
  const COMPONENT = 'component';
  /** A document as the script sees it: layers by index, the Background at 0 when there is one. */
  function names(doc: { background?: string; layers: string[] }, activeId = 7): DocumentNames {
    const app = {
      activeDocument: {
        id: activeId,
        channels: [
          { name: 'Vermelhó', kind: COMPONENT },
          { name: NFD, kind: 'masked' },
          { name: 'Alpha 1', kind: 'masked' },
        ],
        pathItems: [{ name: 'Traço' }, { name: 'Path 1' }],
      },
    };
    class ActionReference {
      index?: number;
      putProperty() {}
      putEnumerated() {}
      putIndex(_class: string, i: number) {
        this.index = i;
      }
    }
    const executeActionGet = ({ index }: ActionReference) => ({
      getInteger: () => doc.layers.length,
      getBoolean: () => doc.background !== undefined,
      getString: () => {
        const name = index === 0 ? doc.background : doc.layers[index! - 1];
        if (name === undefined) throw new Error(`no layer ${index}`);
        if (name === 'unreadable') throw new Error('unreadable');
        return name;
      },
    });
    const same = (s: string) => s;
    return new Function(
      'app',
      'ActionReference',
      'executeActionGet',
      'ChannelType',
      'charIDToTypeID',
      'stringIDToTypeID',
      accentedNamesScript(7)
    )(app, ActionReference, executeActionGet, { COMPONENT }, same, same) as DocumentNames;
  }

  it('are those with letters outside ASCII, by kind, without the color channels', () => {
    expect(names({ background: 'Plano de fundó', layers: ['Logo', NFD, '夏祭'] })).toEqual({
      layers: ['Plano de fundó', NFD, '夏祭'],
      selections: [NFD],
      paths: ['Traço'],
    });
  });

  it('skip a Background the document lacks, and a layer that cannot be read', () => {
    expect(names({ layers: ['unreadable', NFC] }).layers).toEqual([NFC]);
  });

  it('are none when another document is active', () => {
    expect(names({ layers: [NFC] }, 8)).toEqual(none);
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

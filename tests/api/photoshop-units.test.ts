import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PhotoshopAPIFactory } from '@editmamei/api/photoshop-api.ts';
import { decodeScriptResult } from '@editmamei/platform/script-result.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';

/**
 * Runs the wrapped script against a stand-in for Photoshop that counts what matters, as measured in 28.1: a script that
 * writes a unit preference more than once while a type layer is selected leaves 11 window objects behind, however often
 * it writes and even when the value stays the same. Deselecting the layer before the script ends takes that back.
 */
interface Layer {
  id: number;
  type?: boolean;
  mask?: boolean;
  vectorMask?: boolean;
}
interface Given {
  ruler?: string;
  type?: string;
  layers?: Layer[];
  selected?: number[];
  /** The channel being edited: -1 is the picture itself. */
  channel?: number;
  noDocument?: boolean;
  /** Photoshop refuses to deselect, or to select again. */
  stuck?: 'selectNoLayers' | 'select';
}

const TEXT: Layer[] = [{ id: 7, type: true }, { id: 1 }];

function photoshop(given: Given = {}) {
  const layers = given.layers ?? TEXT;
  const units: Record<string, string> = {
    rulerUnits: given.ruler ?? 'px',
    typeUnits: given.type ?? 'pt',
  };
  const state = {
    selected: given.selected ?? [7],
    leaked: 0,
    shown: undefined as unknown,
    writes: [] as string[],
    events: [] as string[],
  };
  let writesWithType = 0;
  const preferences = {};
  for (const key of ['rulerUnits', 'typeUnits'])
    Object.defineProperty(preferences, key, {
      get: () => units[key],
      set(value: string) {
        units[key] = value;
        state.writes.push(`${key}=${value}`);
        if (layers.some((l) => l.type && state.selected.includes(l.id))) writesWithType++;
      },
    });
  class Reference {
    id?: number;
    ids: number[] = [];
    of?: string;
    property?: string;
    putProperty(_: string, p: string) {
      this.property = p;
    }
    putEnumerated(kind: string) {
      this.of = kind;
    }
    putIdentifier(_: string, id: number) {
      this.id = id;
      this.ids.push(id);
    }
  }
  class Descriptor {
    values: Record<string, unknown> = {};
    putReference(k: string, v: unknown) {
      this.values[k] = v;
    }
    putBoolean(k: string, v: unknown) {
      this.values[k] = v;
    }
  }
  const answer = (values: Record<string, unknown>) => ({
    hasKey: (k: string) => k in values,
    getBoolean: (k: string) => values[k],
    getInteger: (k: string) => values[k],
    getList: (k: string) => {
      const ids = values[k] as number[];
      return { count: ids.length, getReference: (i: number) => ({ getIdentifier: () => ids[i] }) };
    },
  });
  const executeActionGet = (ref: Reference) => {
    if (ref.id !== undefined) {
      const layer = layers.find((l) => l.id === ref.id)!;
      return answer({
        hasUserMask: layer.mask === true,
        hasVectorMask: layer.vectorMask === true,
        ...(layer.type ? { textKey: {} } : {}),
      });
    }
    if (ref.of === 'channel') return answer({ itemIndex: given.channel ?? -1 });
    return answer(state.selected.length ? { targetLayersIDs: state.selected } : {});
  };
  const executeAction = (event: string, desc: Descriptor) => {
    state.events.push(event);
    if (event === given.stuck) throw new Error('The command is not available.');
    if (event === 'selectNoLayers') {
      state.selected = [];
      writesWithType = 0;
    } else if (event === 'select') {
      state.shown = desc.values.makeVisible;
      state.selected = (desc.values.null as Reference).ids;
    }
  };
  const doc = { id: 3 };
  const app = {
    preferences,
    documents: given.noDocument ? [] : [doc],
    activeDocument: doc,
    displayDialogs: 'all',
  };
  const run = (script: string): unknown => {
    writesWithType = 0;
    const names = {
      app,
      $: {},
      Units: { PIXELS: 'px', INCHES: 'in' },
      TypeUnits: { POINTS: 'pt', PIXELS: 'px' },
      DialogModes: { NO: 'no' },
      stringIDToTypeID: (s: string) => s,
      ActionReference: Reference,
      ActionDescriptor: Descriptor,
      executeAction,
      executeActionGet,
    };
    const f = new Function(...Object.keys(names), `return (${script.trim().replace(/;$/, '')})`);
    const out = String(f(...Object.values(names)));
    if (writesWithType > 1) state.leaked += 11;
    return decodeScriptResult(out);
  };
  return { state, units, app, run };
}

async function call(given: Given, script: string) {
  const ps = photoshop(given);
  const conn = makeConnection({ resultFor: ps.run });
  const api = await new PhotoshopAPIFactory(conn.asConnection()).createAPI();
  const result = await api.executeScript(script).catch((e: Error) => e);
  return { ...ps, result };
}

const READ_UNITS = 'return [app.preferences.rulerUnits, app.preferences.typeUnits];';
const READ_UNITS_FOR_TEXT = `var t = 'textItem'; ${READ_UNITS}`;

describe('the units a script runs in', () => {
  it('writes nothing when they are right already', async () => {
    const { state, result } = await call({}, READ_UNITS_FOR_TEXT);
    expect(result).toEqual(['px', 'pt']);
    expect(state.writes).toEqual([]);
    expect(state.events).toEqual([]);
  });

  it('leaves other type units alone for a script that has no text item', async () => {
    const { state, result } = await call(
      { type: 'px' },
      `return app.preferences['type' + 'Units'];`
    );
    expect(result).toBe('px');
    expect(state.writes).toEqual([]);
  });

  it.each([
    ['a text item', `app.x = function (l) { l.textItem.size = 12; }; ${READ_UNITS}`],
    ['the type units', `var u = app.preferences.typeUnits; ${READ_UNITS}`],
    ['eval', `eval('1'); ${READ_UNITS}`],
    ['an include', `/*\n#include "x.jsx"\n*/ ${READ_UNITS}`],
    ['another file', `if (false) $.evalFile('x'); ${READ_UNITS}`],
  ])('are points for a script that names %s', async (_name, script) => {
    const { units, result } = await call({ type: 'px' }, script);
    expect(result).toEqual(['px', 'pt']);
    expect(units).toEqual({ rulerUnits: 'px', typeUnits: 'px' });
  });

  it.each([
    ['rulers in inches', { ruler: 'in' }, READ_UNITS],
    ['type in pixels', { type: 'px' }, READ_UNITS_FOR_TEXT],
    ['both', { ruler: 'in', type: 'px' }, READ_UNITS_FOR_TEXT],
  ])('go back with no type layer selected: %s', async (_name, given, script) => {
    const { state, units, app, result } = await call({ ...given, selected: [7, 1] }, script);
    expect(result).toEqual(['px', 'pt']);
    expect(units).toEqual({ rulerUnits: 'px', typeUnits: 'pt', ...toUnits(given) });
    expect(state.events).toEqual(['selectNoLayers', 'select']);
    expect(state.selected).toEqual([7, 1]);
    expect(state.leaked).toBe(0);
    expect(state.shown).toBe(false);
    expect(app.displayDialogs).toBe('all');
  });

  it('go back after a script that failed, and what it said comes through', async () => {
    const { state, units, result } = await call(
      { ruler: 'in' },
      `throw new Error('no such layer');`
    );
    expect((result as Error).message).toContain('no such layer');
    expect(units.rulerUnits).toBe('in');
    expect(state.selected).toEqual([7]);
  });

  it('go back when a script changed them itself', async () => {
    const { units } = await call({}, `app.preferences.rulerUnits = Units.INCHES; return 1;`);
    expect(units.rulerUnits).toBe('px');
  });

  // Nothing is lost while no type layer is selected. With one that has to stay selected, the 11 are the price.
  it.each<[string, Given, number]>([
    ['no type layer is selected', { selected: [1] }, 0],
    ['nothing is selected', { selected: [] }, 0],
    ['the type layer has a mask', { layers: [{ id: 7, type: true, mask: true }] }, 11],
    ['it has a vector mask', { layers: [{ id: 7, type: true, vectorMask: true }] }, 11],
    [
      'another selected layer has a mask',
      { layers: [...TEXT, { id: 9, mask: true }], selected: [7, 9] },
      11,
    ],
    ['one channel is being edited', { channel: 1 }, 11],
    ['no document is open', { noDocument: true, selected: [] }, 0],
  ])('leave the selection alone when %s', async (_name, given, leaked) => {
    const { state, units } = await call({ ruler: 'in', ...given }, 'return 1;');
    expect(state.events).toEqual([]);
    expect(units.rulerUnits).toBe('in');
    expect(state.leaked).toBe(leaked);
  });

  it.each(['selectNoLayers', 'select'] as const)(
    'still go back, with the result, when Photoshop refuses "%s"',
    async (stuck) => {
      const { units, result } = await call({ ruler: 'in', stuck }, 'return 1;');
      expect(result).toBe(1);
      expect(units.rulerUnits).toBe('in');
    }
  );
});

/** A unit written inside a snippet is one write more than the wrapper knows of. */
describe('no snippet writes a unit preference itself', () => {
  const WRITES = /\b(?:rulerUnits|typeUnits)\s*=(?!=)/;
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const files = (dir: string, end: string): string[] =>
    readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith(end))
      .map((f) => `${dir}/${f.replaceAll('\\', '/')}`);

  it('knows a write from a read', () => {
    expect(WRITES.test('app.preferences.rulerUnits = Units.PIXELS;')).toBe(true);
    expect(WRITES.test('app.preferences.typeUnits=__t;')).toBe(true);
    expect(WRITES.test('var u=app.preferences.rulerUnits;')).toBe(false);
    expect(WRITES.test('if (app.preferences.rulerUnits === u) x();')).toBe(false);
  });

  it('in src or in the Go templates', () => {
    const all = [...files('src', '.ts'), ...files('go-core/cmd/buildtemplates', '.go')];
    expect(all.length).toBeGreaterThan(100);
    const found = all.filter((f) => WRITES.test(readFileSync(join(root, f), 'utf8')));
    expect(found).toEqual(['src/api/photoshop-api.ts']);
  });
});

function toUnits(given: Given): Record<string, string> {
  return {
    ...(given.ruler ? { rulerUnits: given.ruler } : {}),
    ...(given.type ? { typeUnits: given.type } : {}),
  };
}

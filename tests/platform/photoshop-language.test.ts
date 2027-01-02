/**
 * Photoshop words its own errors in its own language and keeps the number. These run what the
 * engine reads from such an error against a Portuguese message: the error class, the retry on a
 * hidden layer, and the advice the AI selections give.
 */
import { describe, expect, it } from 'vitest';
import { decodeScriptResult } from '@editmamei/platform/script-result.ts';
import { classifyError } from '@editmamei/utils/session-log.ts';
import { toolErrorResult } from '@editmamei/utils/tool-helpers.ts';
import { retryOnHiddenLayer } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';
import { catchBlocks, dropsNumber, scriptSources } from '../fixtures/extendscript-sources.ts';
import { goBuild, goCoreBinaryAvailable } from '../spec/_helpers.ts';

const GENERIC_EN =
  'General Photoshop error occurred. This functionality may not be available in this version of Photoshop.\n';
const GENERIC_PT =
  'Ocorreu um erro geral no Photoshop. Esta funcionalidade pode não estar disponível nesta versão.\n';

/** What the engine throws for an error Photoshop reported inside a script. */
function thrown(message: string, number: number | null): Error {
  try {
    decodeScriptResult(JSON.stringify({ __em: 1, ok: false, error: { message, number, line: 1 } }));
  } catch (err) {
    return err as Error;
  }
  throw new Error('nothing was thrown');
}

const CASES = [
  {
    number: -25920,
    en: `${GENERIC_EN}- The command "Set" is not currently available.`,
    pt: `${GENERIC_PT}- O comando "Definir" não está disponível no momento.`,
    errorClass: 'ps_command_unavailable',
  },
  {
    number: -25923,
    en: `${GENERIC_EN}- The parameters for command "Fill" are not currently valid.`,
    pt: `${GENERIC_PT}- Os parâmetros do comando "Preencher" não são válidos no momento.`,
    errorClass: 'ps_general_error',
  },
  { number: 8800, en: GENERIC_EN, pt: GENERIC_PT, errorClass: 'ps_general_error' },
  {
    number: 1302,
    en: 'No such element',
    pt: 'Elemento inexistente',
    errorClass: 'ps_no_such_element',
  },
];

describe('an error from a Photoshop that is not in English', () => {
  it.each(CASES)('$number gets the class it has in English', ({ number, en, pt, errorClass }) => {
    const classOf = (message: string) => {
      const block = toolErrorResult('Error setting layer', thrown(message, number)).content![0];
      return classifyError((block as { text: string }).text);
    };
    expect(classOf(en)).toBe(errorClass);
    expect(classOf(pt)).toBe(errorClass);
  });

  it.each(CASES)('$number keeps what Photoshop said, and English stays as it was', (c) => {
    expect(thrown(c.pt, c.number).message.startsWith(c.pt)).toBe(true);
    expect(thrown(c.en, c.number).message).toBe(c.en);
  });

  it('leaves an unknown number, a missing number and an empty message alone', () => {
    expect(thrown('Algo deu errado', 1233).message).toBe('Algo deu errado');
    expect(thrown('Algo deu errado', null).message).toBe('Algo deu errado');
    expect(thrown('', -25920).message).toBe('');
  });

  it('shows a hidden layer and runs the edit once more', async () => {
    let edits = 0;
    const result = await retryOnHiddenLayer(
      {} as BindContext,
      async () => {
        edits += 1;
        if (edits === 1) throw thrown(CASES[0].pt, -25920);
        return 'done';
      },
      async () => true
    );
    expect(result).toBe('done');
    expect(edits).toBe(2);
  });
});

/** Run a built snippet against a stand-in Photoshop that refuses one event. */
function runRefusing(jsx: string, event: string, error: Error): unknown {
  // Anything the script reads or calls answers with itself; only the refused event matters here.
  const anything: unknown = new Proxy(function () {}, {
    get: (_t, key) => {
      if (key === Symbol.toPrimitive) return () => 1;
      if (key === 'length') return 1;
      return anything;
    },
    set: () => true,
    apply: () => anything,
    construct: () => anything as object,
  });
  const names: Record<string, unknown> = {
    app: anything,
    stringIDToTypeID: (id: string) => id,
    charIDToTypeID: (id: string) => id,
    executeAction: (id: unknown) => {
      if (id === event) throw error;
      return anything;
    },
    executeActionGet: () => anything,
  };
  for (const name of [
    'ActionDescriptor',
    'ActionReference',
    'ActionList',
    'DialogModes',
    'File',
    'SelectionType',
    'ChannelType',
    'LayerKind',
    'ColorBlendMode',
  ]) {
    names[name] = anything;
  }
  return new Function(...Object.keys(names), jsx)(...Object.values(names));
}

describe.skipIf(!goCoreBinaryAvailable)('a refused AI selection says what to do next', () => {
  const SNIPPETS = [
    {
      build: 'selectSubject',
      args: { sampleAllLayers: false, selectionType: 'replace' },
      event: 'autoCutout',
      advice: 'Select Subject returned no result',
    },
    {
      build: 'selectSky',
      args: { sampleAllLayers: false, selectionType: 'replace' },
      event: 'selectSky',
      advice: 'Select Sky returned no result',
    },
    {
      build: 'selectFocusArea',
      args: { sampleAllLayers: false, selectionType: 'replace' },
      event: 'focusMask',
      advice: 'Focus Area returned no result',
    },
    {
      build: 'replaceSky',
      args: { skyPath: 'C:/skies/evening.jpg' },
      event: 'skyReplacement',
      advice: 'Sky Replacement returned no result',
    },
  ];
  const run = async (s: (typeof SNIPPETS)[number], message: string, number: number) => {
    const jsx = await goBuild(s.build, s.args);
    try {
      runRefusing(jsx, s.event, Object.assign(new Error(message), { number }));
    } catch (err) {
      return (err as Error).message;
    }
    return 'the script did not fail';
  };

  it.each(SNIPPETS)('$build', async (s) => {
    for (const c of CASES.slice(0, 3)) {
      expect(await run(s, c.pt, c.number)).toContain(s.advice);
      expect(await run(s, c.en, c.number)).toContain(s.advice);
    }
    // Any other failure keeps its own words.
    expect(await run(s, 'Cancelado', 8007)).not.toContain('returned no result');
  });
});

/** The English of Photoshop's errors a script may look for, and the numbers that go with each. */
const ENGLISH: [RegExp, number[]][] = [
  [/not currently available/i, [-25920]],
  [/not currently valid/i, [-25923]],
  [/may not be available|general photoshop error/i, [-25920, -25923, 8800]],
  [/no such element/i, [1302]],
];

/** The checks of an error's text, by indexOf or a regex, that read no number for it. */
function textAlone(script: string): string[] {
  const alone: string[] = [];
  for (const m of script.matchAll(/(?:indexOf\((['"])|\/)([^'"/\n]+)(?:\1\)|\/i?\.test\()/g)) {
    const numbers = ENGLISH.find(([said]) => said.test(m[2]))?.[1];
    if (!numbers) continue;
    // The number has to be read in the same catch block or function.
    const from = Math.max(...['catch', 'function'].map((w) => script.lastIndexOf(w, m.index)));
    const before = script.slice(Math.max(from, 0), m.index);
    if (!numbers.some((n) => new RegExp(`\\.number ?[!=]== ?${n}\\b`).test(before)))
      alone.push(m[2]);
  }
  return alone;
}

describe('the scripts themselves', () => {
  const sources = scriptSources();

  it('are all found', () => {
    expect(sources.filter((s) => s.at.startsWith('fragments')).length).toBeGreaterThan(200);
    expect(sources.filter((s) => s.at.startsWith('src/verbs')).length).toBeGreaterThan(20);
    expect(sources.some((s) => s.at.startsWith('src/tools/preview-tools.ts'))).toBe(true);
  });

  it('tell Photoshop errors apart by number, not by English text alone', () => {
    const alone = sources.flatMap((s) => textAlone(s.text).map((said) => `${s.at}: ${said}`));
    expect(alone).toEqual([]);
    // What the check sees.
    const byText = "catch(e){if(e.message.indexOf('not currently available')<0)throw e;}";
    expect(textAlone(byText)).toHaveLength(1);
    expect(textAlone('catch(e){if(!/no such element/i.test(e.message))throw e;}')).toHaveLength(1);
    expect(
      textAlone('catch(e){if(e.number!==1302&&!/no such element/i.test(e.message))throw e;}')
    ).toEqual([]);
  });

  it('keep the number of an error whose words they pass on in their own', () => {
    /** Each says what to do about it instead, so the number would put a wrong name to it. */
    const ADVICE = new Set([
      'fragments_sensei.go SelSubject',
      'fragments_sensei.go SelSky',
      'fragments_sensei.go SelFocus',
      'fragments_sensei.go SkyRepl',
      'fragments_relight.go Relight',
      'fragments_documents.go OpenDoc',
      // __orPutBack: the document may be partly changed, which is what matters then.
      'fragments_context.go MoveInto',
    ]);
    const dropped = sources.filter((s) => catchBlocks(s.text).some(dropsNumber)).map((s) => s.at);
    expect(dropped.filter((at) => !ADVICE.has(at))).toEqual([]);
    expect([...ADVICE].filter((at) => !dropped.includes(at))).toEqual([]);
    // What the check sees.
    const drops = (script: string) => catchBlocks(script).some(dropsNumber);
    expect(drops("try{x();}catch(e){throw new Error('Grow failed: '+e.message);}")).toBe(true);
    expect(drops("catch (e) { var m = String(e.message); throw new Error('No: ' + m); }")).toBe(
      true
    );
    expect(drops("catch(e){var n=new Error('No: '+e.message);n.number=e.number;throw n;}")).toBe(
      false
    );
    expect(drops("catch (e) { ch.remove(); throw new Error('Nothing is selected.'); }")).toBe(
      false
    );
  });
});

describe.skipIf(!goCoreBinaryAvailable)('a snippet that words an error itself', () => {
  it('passes its number on, so a refused command has one class in every language', async () => {
    const jsx = await goBuild('magicWand', { x: 5, y: 5, tolerance: 32 });
    const refused = (message: string) => {
      try {
        runRefusing(jsx, 'setd', Object.assign(new Error(message), { number: -25920 }));
      } catch (err) {
        return err as Error & { number?: number };
      }
      throw new Error('the script did not fail');
    };
    for (const message of [CASES[0].en, CASES[0].pt]) {
      const e = refused(message);
      expect(e.message).toBe(`Magic Wand failed: ${message}`);
      expect(e.number).toBe(-25920);
      const block = toolErrorResult('Error selecting', thrown(e.message, e.number!)).content![0];
      expect(classifyError((block as { text: string }).text)).toBe('ps_command_unavailable');
    }
  });
});

/**
 * Photoshop words its own errors in its own language and keeps the number. These run what the
 * engine reads from such an error against a Portuguese message: the error class, the retry on a
 * hidden layer, and the advice the AI selections give.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodeScriptResult } from '@editmamei/platform/script-result.ts';
import { classifyError } from '@editmamei/utils/session-log.ts';
import { toolErrorResult } from '@editmamei/utils/tool-helpers.ts';
import { retryOnHiddenLayer } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';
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

it('no snippet tells Photoshop errors apart by English text alone', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../../go-core/cmd/buildtemplates');
  const alone: string[] = [];
  let checks = 0;
  for (const file of readdirSync(dir).filter((f) => /^fragments.*\.go$/.test(f))) {
    const text = readFileSync(join(dir, file), 'utf8');
    for (const m of text.matchAll(/indexOf\('(?:not currently|may not be available)/g)) {
      checks += 1;
      // The number has to be read in the same catch block.
      const block = text.slice(text.lastIndexOf('catch (', m.index), m.index);
      if (![-25920, -25923, 8800].every((n) => block.includes(`.number === ${n}`))) {
        alone.push(`${file}:${text.slice(0, m.index).split('\n').length}`);
      }
    }
  }
  expect(checks).toBeGreaterThan(0);
  expect(alone).toEqual([]);
});

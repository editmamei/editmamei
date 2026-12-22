/**
 * Photoshop's scripts in every language, from the verb to the file the editor reads: the real tool
 * handlers, the real Go core and the real macOS runner, with that file read back the way macOS
 * Photoshop reads it (MacRoman, whatever the bytes are). Each script must match the one for plain
 * ASCII, apart from the value. Windows Photoshop is sent the same escapes behind a byte order
 * mark, which one case checks. tests/verbs/languages.test.ts sweeps the bindings alone, one language at a time.
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@editmamei/core/tool-registry.ts';
import type { PhotoshopConnection } from '@editmamei/platform/connection.ts';
import { GoSnippetClient } from '@editmamei/api/snippet-client.ts';
import { ceFactories } from '@editmamei/modules/ce/index.ts';
import { encodeScriptFile } from '@editmamei/platform/windows-runner.ts';
import { runScript } from '@editmamei/utils/run-script.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { isDirect, type BindContext } from '@editmamei/verbs/types.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import {
  ALL_LANGUAGES,
  PLAIN,
  callWith,
  carriesValue,
  lacksField,
  outcomeOf,
  sweptFields,
  unescaped,
  type Outcome,
} from '../fixtures/languages.ts';
import { NOT_YET_IN_NEW_FORM } from '../verbs/pending.ts';
import { goCoreBinaryAvailable, hostBinaryPath } from './_helpers.ts';

/** Each script file the macOS runner wrote. */
const files: Buffer[] = [];

vi.mock('@editmamei/platform/run-child.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('@editmamei/platform/run-child.ts')>();
  const runChildWithTimeout: typeof real.runChildWithTimeout = async (command, args, options) => {
    if (command !== 'osascript') return real.runChildWithTimeout(command, args, options);
    files.push(await readFile(join(dirname(args[0]!), 'script.jsx')));
    const stdout =
      '{"__em":1,"ok":true,"value":{"name":"New layer","found":true,"new_channel_name":"Alpha 1"}}';
    return { stdout, stderr: '', exitCode: 0, signal: null };
  };
  return { ...real, runChildWithTimeout };
});

const { MacOSScriptRunner } = await import('@editmamei/platform/macos-runner.ts');

const asMacReads = (file: Buffer): string => new TextDecoder('macintosh').decode(file);
const asWindowsReads = (file: Buffer): string =>
  new TextDecoder(
    file.subarray(0, 3).toString('hex') === 'efbbbf' ? 'utf-8' : 'windows-1252'
  ).decode(file);

/** Values that never reach a script, by `verb op field`, and why. */
const NOT_SENT: [RegExp, string][] = [
  [/^add_effect (?!grain )\w+ edit$/, "edit is a Smart Filter's number there"],
  [/^replace_sky replace sky$/, 'looked up among the skies installed with Photoshop'],
  [/^develop open_raw file_path$/, "Camera Raw's tool is not registered here"],
];

/** Tools the server registers outside `ceFactories`: they work on files, not in Photoshop. */
const NO_SCRIPT = new Set(['ps_develop_raw']);

/** Ops whose tool refuses to run on the computer the tests run on. */
const NOT_HERE = new Set(process.platform === 'darwin' ? ['relight preview'] : []);

const cases: [string, (typeof CORE_VERBS)[number], string, string][] = [];
for (const verb of CORE_VERBS) {
  if (NOT_YET_IN_NEW_FORM.has(verb.name)) continue;
  for (const { name: op, example } of verb.ops) {
    if (NOT_HERE.has(`${verb.name} ${op}`)) continue;
    const binding = photoshopAdapter.bindings[verb.name]?.[op];
    if (!example || !binding || isDirect(binding) || NO_SCRIPT.has(binding.tool ?? '')) continue;
    for (const field of sweptFields(verb, op)) {
      cases.push([`${verb.name} ${op} ${field}`, verb, op, field]);
    }
  }
}

describe.skipIf(!goCoreBinaryAvailable)('Photoshop scripts, in every language', () => {
  const connection = makeConnection();
  let tools: Map<string, ToolDefinition>;

  beforeAll(() => {
    // The examples' paths are Windows paths.
    setPathPlatformForTests('win32');
    // This machine's raw developers must not matter.
    setRawMachine(() => ({
      discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
      libraw: undefined,
    }));
    const mac = new MacOSScriptRunner();
    mac.useInstall({
      version: '27.2.0',
      path: '/Applications/Adobe Photoshop 2026/Adobe Photoshop 2026.app',
      appName: 'Adobe Photoshop 2026',
    });
    connection.executeScript = (script: string) => mac.run(script);
    const go = new GoSnippetClient({ binaryPath: hostBinaryPath });
    const conn = connection as unknown as PhotoshopConnection;
    tools = new Map(ceFactories.flatMap((f) => f(conn, go)).map((t) => [t.tool.name, t]));
  });
  afterAll(() => {
    setPathPlatformForTests(undefined);
    setRawMachine(undefined);
  });

  function run(verb: (typeof CORE_VERBS)[number], op: string, field: string, value: string) {
    files.length = 0;
    const ctx: BindContext = {
      doc: { editor: 'photoshop', id: '1' },
      has: (name) => tools.has(name),
      invoke: async (name, args) => {
        const tool = tools.get(name);
        if (!tool) throw new Error(`no tool ${name}`);
        return tool.handler(args);
      },
      executeScript: (body, ms) =>
        runScript(connection as unknown as PhotoshopConnection, body, ms),
    };
    return outcomeOf(
      [value],
      () => files.map((f) => unescaped(asMacReads(f))),
      () => photoshopAdapter.bindings[verb.name]![op]!.run(callWith(verb, op, field, value), ctx)
    );
  }

  it.each(cases)('%s', async (key, verb, op, field) => {
    const plain: Outcome = await run(verb, op, field, PLAIN);
    expect(await run(verb, op, field, ALL_LANGUAGES), key).toEqual(plain);
    const noted = NOT_SENT.some(([re]) => re.test(key));
    const reached = carriesValue(plain);
    expect(
      reached || lacksField(plain, field) || noted,
      `${key}: ${JSON.stringify(plain.refusal ?? plain.result)}`
    ).toBe(true);
    if (noted) expect(reached, `${key} is sent: take it off NOT_SENT`).toBe(false);
  });

  it('has no entry in NOT_SENT that matches nothing', () => {
    expect(NOT_SENT.filter(([re]) => !cases.some(([key]) => re.test(key)))).toEqual([]);
  });

  it('reads back on Windows as written', () => {
    const script = `var s = ${JSON.stringify(ALL_LANGUAGES)};`;
    expect(unescaped(asWindowsReads(encodeScriptFile(script)))).toBe(script);
  });
});

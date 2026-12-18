/**
 * The seam fixtures in fixtures/seam/: what other programs read from this engine at a pinned
 * version (the verb surface, the error envelope and its telemetry classes, the module ABI). Each
 * file is generated here from the source and compared with the checked-in copy, so a hand edit or
 * a source change without a regenerate fails. Regenerate with `npm run fixtures:seam`.
 *
 * The surface is the community edition's tools/list, built offline. A dedicated file because
 * `vi.mock('@editmamei/edition.ts', ...)` applies to every test in the file.
 */
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@editmamei/edition.ts', () => ({ EDITION: 'community' }));

import { EditmameiServer } from '@editmamei/core/server.ts';
import { TOOL_TIERS } from '@editmamei/core/tool-tiers.ts';
import { resolveEditorRegistration } from '@editmamei/backends/detect-editors.ts';
import type { GimpInstall } from '@editmamei/backends/gimp/detect.ts';
import { HOST_MIN_ABI, KERNEL_ABI } from '@editmamei/kernel/host-api.ts';
import { ALL_ERROR_CLASSES } from '@editmamei/utils/session-log.ts';
import { ALL_VERB_NAMES, CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { errorResult } from '@editmamei/verbs/engine.ts';
import { VERB_ERROR_CODES, VerbError } from '@editmamei/verbs/types.ts';
import { verbCallFacts } from '@editmamei/telemetry/activity.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

useSessionLogSandbox();

const DIR = '../../fixtures/seam';
const path = (file: string) => fileURLToPath(new URL(`${DIR}/${file}`, import.meta.url));
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
/** Code-unit order: the same on every platform, whatever its locale data. */
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort(byCode);

/**
 * Settings that change what a build lists. Each test file runs in its own empty home, so the
 * settings file is the defaults; these clear the environment's say too.
 */
const SURFACE_ENV = [
  'EDITMAMEI_ADOBE_GENERATIVE_CREDITS',
  'EDITMAMEI_DEFAULT_EDITOR',
  'EDITMAMEI_EDITOR',
  'EDITMAMEI_GIMP_PATH',
  'EDITMAMEI_OFFLINE',
  'EDITMAMEI_SURFACE',
];

const GIMP: GimpInstall = {
  source: 'conventional',
  path: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe',
  launch: { command: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe', args: [] },
};

interface ListedTool {
  name: string;
  inputSchema: { properties?: Record<string, { enum?: unknown[] }>; required?: string[] };
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
  _meta?: Record<string, unknown>;
}

/** A hand-written verb's op field from its spec; a generated verb's is `op` when it has one. */
const OP_FIELD_OF = new Map(CORE_VERBS.map((v) => [v.name, v.opField]));

function listedTools(): ListedTool[] {
  const names = [
    ...SURFACE_ENV,
    ...Object.keys(process.env).filter((k) => k.startsWith('EDITMAMEI_PHOTOCRAFT')),
  ];
  // Cleared and put back by hand: vi.unstubAllEnvs would also undo the session-log sandbox's stubs.
  const saved = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  // Unset would look for an installed PhotoCraft, and the surface must not depend on the machine.
  process.env.EDITMAMEI_PHOTOCRAFT = 'off';
  try {
    const editors = resolveEditorRegistration({ gimp: GIMP, timedOut: false }, 'auto');
    const server = new EditmameiServer({ editors }) as unknown as {
      advertisedTools(): ListedTool[];
    };
    return server.advertisedTools();
  } finally {
    delete process.env.EDITMAMEI_PHOTOCRAFT;
    for (const [name, value] of saved) if (value !== undefined) process.env[name] = value;
  }
}

function verbSurface() {
  const verbs = new Set(ALL_VERB_NAMES);
  const tools = listedTools()
    .slice()
    .sort((a, b) => byCode(a.name, b.name))
    .map((t) => {
      const props = t.inputSchema.properties ?? {};
      const field = OP_FIELD_OF.has(t.name) ? OP_FIELD_OF.get(t.name) : 'op';
      const opField = field && Array.isArray(props[field]?.enum) ? field : undefined;
      return {
        name: t.name,
        kind: verbs.has(t.name) ? 'verb' : 'tool',
        ...(typeof t._meta?.['editmamei/family'] === 'string'
          ? { family: t._meta['editmamei/family'] }
          : {}),
        ...(opField ? { op_field: opField, ops: sorted(props[opField]!.enum as string[]) } : {}),
        fields: sorted(Object.keys(props)),
        required: sorted(t.inputSchema.required ?? []),
        read_only: t.annotations?.readOnlyHint === true,
        destructive: t.annotations?.destructiveHint === true,
        open_world: t.annotations?.openWorldHint === true,
      };
    });
  return {
    edition: 'community',
    about:
      "The tools a community build lists, with each verb's ops and field names. A Pro op is listed " +
      'with the rest; without the Pro module a call to it is refused with needs_pro.',
    tools,
  };
}

/** The keys a verb refusal's structuredContent always has, read from a real one. */
function refusalKeys(): string[] {
  const r = errorResult(new VerbError('example', 'bad_input'));
  return sorted(Object.keys(r.structuredContent as Record<string, unknown>));
}

function errors() {
  return {
    about:
      'Every failed tool call has isError true and its message as the first text block. A verb ' +
      'refusal also has structuredContent with code and message; other keys there vary by ' +
      'refusal. Other failures (a missing argument caught before the verb runs, a tool that is ' +
      'not a verb, an unexpected error) may have the text block only. Telemetry counts a verb ' +
      'refusal under its code, and other failures under a class read from the message.',
    envelope: {
      isError: true,
      content_first_text: 'message',
      verb_refusal_structured: refusalKeys(),
    },
    verb_codes: sorted(VERB_ERROR_CODES),
    message_classes: sorted(ALL_ERROR_CLASSES),
    fallback_class: 'other',
  };
}

function moduleAbi() {
  return {
    about:
      'A module declares the ABI it needs. This engine runs modules from host_min_abi up to ' +
      'kernel_abi.',
    kernel_abi: KERNEL_ABI,
    host_min_abi: HOST_MIN_ABI,
  };
}

const FIXTURES: Record<string, () => unknown> = {
  'verbs.json': verbSurface,
  'errors.json': errors,
  'module-abi.json': moduleAbi,
};

describe('seam fixtures', () => {
  it.each(Object.keys(FIXTURES))('%s matches the source', async (file) => {
    await expect(json(FIXTURES[file]())).toMatchFileSnapshot(path(file));
  });

  // Ops come from tools/list, which leaves out an op no editor may run in this edition
  // (tests/verbs/surface-editions.test.ts). This checks the tool names.
  it('list only tools a shipped build may list', () => {
    const shipped = (tier: string | undefined) => tier === 'community' || tier === 'pro';
    const names = verbSurface().tools.map((t) => t.name);
    expect(names.filter((n) => !shipped(TOOL_TIERS[n]))).toEqual([]);
  });

  it('list every code telemetry counts', () => {
    for (const code of VERB_ERROR_CODES) {
      expect(verbCallFacts('select', { structuredContent: { code } }).error_class).toBe(code);
    }
  });
});

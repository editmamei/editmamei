/**
 * What a shipped build's tools/list serves: the verbs only. A per-editor tool a verb covers is
 * never listed under its old name, whatever EDITMAMEI_SURFACE says. A dedicated file because
 * `vi.mock('@editmamei/edition.ts', ...)` applies to every test in the file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@editmamei/edition.ts', () => ({ EDITION: 'community' }));

import { EditmameiServer } from '@editmamei/core/server.ts';
import { resolveEditorRegistration } from '@editmamei/backends/detect-editors.ts';
import type { GimpInstall } from '@editmamei/backends/gimp/detect.ts';
import { coveringVerb } from '@editmamei/verbs/legacy.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

useSessionLogSandbox();

afterEach(() => {
  vi.unstubAllEnvs();
});

const GIMP: GimpInstall = {
  source: 'conventional',
  path: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe',
  launch: { command: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe', args: [] },
};

function listed(): string[] {
  const editors = resolveEditorRegistration({ gimp: GIMP, timedOut: false }, 'auto');
  const s = new EditmameiServer({ editors }) as unknown as {
    advertisedTools(): { name: string }[];
  };
  return s.advertisedTools().map((t) => t.name);
}

describe('tools/list in the community edition', () => {
  it('lists no old name a verb covers', () => {
    const names = listed();
    expect(names).toContain('select');
    expect(names).toContain('inspect');
    const old = names.filter((n) => coveringVerb(n) !== undefined);
    expect(old).toEqual([]);
    expect(names.filter((n) => /^(ps|gimp)_/.test(n))).toEqual([]);
  });

  it('lists the same tools whatever EDITMAMEI_SURFACE says', () => {
    const verbs = listed();
    for (const v of ['tools', 'both']) {
      vi.stubEnv('EDITMAMEI_SURFACE', v);
      expect(listed(), v).toEqual(verbs);
    }
  });
});

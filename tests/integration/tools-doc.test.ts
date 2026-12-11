/**
 * docs/tools.md lists exactly what ships: every tool a community build's tools/list shows, at the
 * edition it ships in, plus the tools the Pro module adds. editmamei.com's tool directory is
 * generated from this table, so a tool missing here is missing there too. A dedicated file because
 * `vi.mock('@editmamei/edition.ts', ...)` applies to every test in the file.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@editmamei/edition.ts', () => ({ EDITION: 'community' }));

import { EditmameiServer } from '@editmamei/core/server.ts';
import { resolveEditorRegistration } from '@editmamei/backends/detect-editors.ts';
import type { GimpInstall } from '@editmamei/backends/gimp/detect.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

useSessionLogSandbox();

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Tools only the Pro module registers: a community build never lists them. */
const PRO_MODULE_TOOLS = [
  'batch',
  'execute_script',
  'make_graphic',
  'make_video',
  'make_sound',
  'mark_up',
];
/** Verbs a community build lists so a call can say it needs Pro; every op is Pro. */
const PRO_VERBS = ['plan_edit', 'my_mindset', 'edit_set', 'warp_layer'];

const GIMP: GimpInstall = {
  source: 'conventional',
  path: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe',
  launch: { command: 'C:/Program Files/GIMP 3/bin/gimp-console-3.2.exe', args: [] },
};

function communityList(): string[] {
  const editors = resolveEditorRegistration({ gimp: GIMP, timedOut: false }, 'auto');
  const s = new EditmameiServer({ editors }) as unknown as {
    advertisedTools(): { name: string }[];
  };
  return s.advertisedTools().map((t) => t.name);
}

/** Rows of the doc's tables: | `name` | what it does | Edition | Editors |, under each ## family. */
function docRows(): { name: string; edition: string; family: string }[] {
  const rows: { name: string; edition: string; family: string }[] = [];
  let family = '';
  for (const line of readFileSync(join(ROOT, 'docs', 'tools.md'), 'utf8').split(/\r?\n/)) {
    const h = /^## (.+)$/.exec(line);
    if (h) family = h[1].trim();
    const m = /^\| `([a-z_]+)` \|.*\| (Community|Pro) \|[^|]*\|\s*$/.exec(line);
    if (m) rows.push({ name: m[1], edition: m[2], family });
  }
  return rows;
}

describe('docs/tools.md', () => {
  const rows = docRows();
  const byName = new Map(rows.map((r) => [r.name, r]));

  it('lists each tool once, under a family', () => {
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.length).toBe(byName.size);
    for (const r of rows) expect(r.family, r.name).not.toBe('');
  });

  it("lists every tool a community build serves, and Pro's, at the right edition", () => {
    const listed = communityList();
    const community = listed.filter((n) => !PRO_VERBS.includes(n)).sort();
    const pro = [...PRO_VERBS, ...PRO_MODULE_TOOLS].sort();
    expect(
      rows
        .filter((r) => r.edition === 'Community')
        .map((r) => r.name)
        .sort()
    ).toEqual(community);
    expect(
      rows
        .filter((r) => r.edition === 'Pro')
        .map((r) => r.name)
        .sort()
    ).toEqual(pro);
    for (const v of PRO_VERBS) expect(listed, v).toContain(v);
  });
});

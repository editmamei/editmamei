import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coveringVerb, legacyNames } from '@editmamei/verbs/legacy.ts';
import { HYDRATED_OVERLAY } from '../helpers/overlay-tree.ts';
import { trackedFiles } from '../helpers/tracked-files.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Text people and AI read must use the 2.0 tool names: a retired name there sends a reader to a
 * tool the server refuses. A name is retired when a verb covers it (the same rule the server
 * refuses by). The engine's own code still uses the old names internally, so only the markdown at
 * the root, in docs/, in .github/ and in the bundled plugin is scanned.
 *
 * Kept out of the scan:
 * - CHANGELOG.md records the names each release had.
 * - docs/old-tool-names.md lists every old name on purpose.
 * - docs/privacy.md quotes the telemetry records, which carry the internal tool name.
 * - docs/engineering/ describes the per-editor handlers, which keep their old names.
 *
 * The scan for hits is skipped in the hydrated overlay (tests/helpers/overlay-tree.ts). There the
 * root README and docs/ are the overlay's own internal files rather than the published text, and
 * the published files the overlay copies in are the same ones this repo already checks.
 */
const EXEMPT = [
  /^CHANGELOG\.md$/,
  /^docs\/old-tool-names\.md$/,
  /^docs\/privacy\.md$/,
  /^docs\/engineering\//,
];

const RETIRED = new Set(legacyNames().filter((n) => coveringVerb(n)));

/** Every retired name in `text`, with its line number. */
function retiredNamesIn(text: string): string[] {
  const hits: string[] = [];
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/\b(?:ps|gimp|pc)_[a-z0-9_]+\b/g)) {
      if (RETIRED.has(m[0])) hits.push(`${i + 1}: ${m[0]}`);
    }
  });
  return hits;
}

function scannedFiles(): string[] {
  const rel = (f: string) => relative(REPO_ROOT, f).replace(/\\/g, '/');
  const md = (f: string) => f.endsWith('.md');
  const root = trackedFiles(REPO_ROOT)
    .map(rel)
    .filter((f) => md(f) && !f.includes('/'));
  return [
    ...root,
    ...['docs', '.github', 'plugin'].flatMap((d) => trackedFiles(REPO_ROOT, d).map(rel).filter(md)),
  ].filter((f) => !EXEMPT.some((re) => re.test(f)));
}

describe('retired tool names in user-facing text', () => {
  it('knows the retired names', () => {
    expect(RETIRED.size).toBeGreaterThan(100);
    expect(RETIRED.has('ps_get_preview')).toBe(true);
    // The scan matches only this shape: a retired name of another shape would slip past it.
    for (const n of RETIRED) expect(n).toMatch(/^(?:ps|gimp|pc)_[a-z0-9_]+$/);
  });

  it('finds one added on purpose, and passes a verb name and a non-tool identifier', () => {
    expect(retiredNamesIn('Call `status`, then\n`ps_get_preview`.')).toEqual(['2: ps_get_preview']);
    expect(retiredNamesIn('Call `preview`. Set `gimp_path` in the config.')).toEqual([]);
  });

  it('scans the root docs, docs/, .github/ and the bundled skill', () => {
    const files = scannedFiles();
    expect(files).toContain('README.md');
    expect(files).toContain('SECURITY.md');
    expect(files).toContain('.github/ISSUE_TEMPLATE/feature_request.md');
    expect(files).not.toContain('CHANGELOG.md');
    expect(files).toContain('plugin/skills/editmamei/SKILL.md');
    expect(files.some((f) => f.startsWith('docs/'))).toBe(true);
  });

  it.skipIf(HYDRATED_OVERLAY)(
    'none appears outside the old-name list. docs/old-tool-names.md gives the 2.0 call',
    () => {
      const found: Record<string, string[]> = {};
      for (const f of scannedFiles()) {
        const hits = retiredNamesIn(readFileSync(join(REPO_ROOT, f), 'utf8'));
        if (hits.length) found[f] = hits;
      }
      expect(found).toEqual({});
    }
  );
});

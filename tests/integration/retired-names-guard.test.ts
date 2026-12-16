import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coveringVerb, legacyNames } from '@editmamei/verbs/legacy.ts';
import { trackedFiles } from '../helpers/tracked-files.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Text people and AI read must use the 2.0 tool names: a retired name there sends a reader to a
 * tool the server refuses. A name is retired when a verb covers it (the same rule the server
 * refuses by). The engine's own code still uses the old names internally, so only the docs, the
 * README and the bundled skills are scanned.
 *
 * Kept out of the scan:
 * - docs/old-tool-names.md lists every old name on purpose.
 * - docs/privacy.md quotes the telemetry records, which carry the internal tool name.
 * - docs/engineering/ describes the per-editor handlers, which keep their old names.
 */
const EXEMPT = [/^docs\/old-tool-names\.md$/, /^docs\/privacy\.md$/, /^docs\/engineering\//];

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
  const md = (f: string) => f.endsWith('.md');
  return [
    'README.md',
    ...trackedFiles(REPO_ROOT, 'docs').filter(md),
    ...trackedFiles(REPO_ROOT, 'plugin').filter(md),
  ]
    .map((f) => relative(REPO_ROOT, resolve(REPO_ROOT, f)).replace(/\\/g, '/'))
    .filter((f) => !EXEMPT.some((re) => re.test(f)));
}

describe('retired tool names in user-facing text', () => {
  it('knows the retired names', () => {
    expect(RETIRED.size).toBeGreaterThan(100);
    expect(RETIRED.has('ps_get_preview')).toBe(true);
  });

  it('finds one added on purpose, and passes a verb name and a non-tool identifier', () => {
    expect(retiredNamesIn('Call `status`, then\n`ps_get_preview`.')).toEqual(['2: ps_get_preview']);
    expect(retiredNamesIn('Call `preview`. Set `gimp_path` in the config.')).toEqual([]);
  });

  it('scans the README, the docs and the bundled skill', () => {
    const files = scannedFiles();
    expect(files).toContain('README.md');
    expect(files).toContain('plugin/skills/editmamei/SKILL.md');
    expect(files.some((f) => f.startsWith('docs/'))).toBe(true);
  });

  it('none appears outside the old-name list. docs/old-tool-names.md gives the 2.0 call', () => {
    const found: Record<string, string[]> = {};
    for (const f of scannedFiles()) {
      const hits = retiredNamesIn(readFileSync(join(REPO_ROOT, f), 'utf8'));
      if (hits.length) found[f] = hits;
    }
    expect(found).toEqual({});
  });
});

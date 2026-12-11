import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { SHIPPED_BEFORE_RETIRING, TOOL_TIERS } from '@editmamei/core/tool-tiers.js';
import {
  ALL_VERB_NAMES,
  ESCAPE_HATCHES,
  OWN_NAME_TOOLS,
  RENAMED_TOOLS,
} from '@editmamei/verbs/catalog.js';
import { HYDRATED_OVERLAY } from '../helpers/overlay-tree.ts';
import { trackedFiles } from '../helpers/tracked-files.ts';

// docs/ is user-facing and edition-labeled, so it gets the same drift guard the
// wiki used to have. This used to be wiki-tier-drift-guard.test.ts, checked
// against a sibling editmamei-ce wiki checkout, and skipped in CI whenever that
// checkout was missing. The 2026-08-07 split archived the wiki and migrated its
// docs in-repo, so the docs this guard checks now live right here — it runs
// unconditionally in this repo. (The docs/-wide sweep alone is gated off in the
// hydrated commercial overlay, whose docs/ tree is unpublished planning
// material that legitimately names dev-tier tools.) Rules, preserved from the
// wiki-era guard:
//   1. Every ps_* identifier in ANY doc must be a real, shipped community/pro
//      tool (dev/none-tier and unknown names must not appear) — the original
//      incident this guard exists for was in getting-started.md, not the
//      pro-features table.
//   2. In pro-features.md, a tool listed under a tier-labeled section must
//      match its tier table entry — "## Community: ..." and "## What Pro
//      adds ..." are the canonical split.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOCS_DIR = join(ROOT, 'docs');
const PRO_FEATURES = join(DOCS_DIR, 'pro-features.md');

const PS_NAME = /\bps_[a-z0-9_]+\b/g;

// ps_*-shaped identifiers that are legitimately not tools: settings keys and
// telemetry-event field names the privacy doc documents. Anything added here
// needs the same justification.
const NON_TOOL_PS_NAMES = new Set(['ps_version', 'ps_path', 'ps_locale', 'ps_verb_script']);

// 2.0 tools carry no ps_ prefix, so the section check reads backticked tool names. Pro is exactly
// this list: the Pro module's tools (which this repo declares no schema for) plus the verbs whose
// every op is Pro. Everything else shipped is Community.
const PRO_TOOLS = new Set([
  'plan_edit',
  'my_mindset',
  'edit_set',
  'batch',
  'make_graphic',
  'make_video',
  'make_sound',
  'mark_up',
  'warp_layer',
  'execute_script',
]);
const SHIPPED_TOOLS = new Set([...ALL_VERB_NAMES, ...OWN_NAME_TOOLS, ...ESCAPE_HATCHES]);
const BACKTICKED_NAME = /`([a-z][a-z0-9_]*)`/g;

function docFiles(dir: string): string[] {
  return trackedFiles(ROOT, relative(ROOT, dir)).filter((f) => f.endsWith('.md'));
}

describe('docs tier drift guard', () => {
  it.skipIf(HYDRATED_OVERLAY)(
    'every ps_* identifier across docs/ is a shipped community/pro tool',
    () => {
      const files = docFiles(DOCS_DIR);
      // Anti-vacuous-pass guard: the docs tree exists and mentions tools. A
      // restructure that empties either must fail here, not disarm the check.
      expect(files.length).toBeGreaterThan(0);
      const offenders: string[] = [];
      let totalNames = 0;
      for (const file of files) {
        const source = readFileSync(file, 'utf8');
        for (const name of source.match(PS_NAME) ?? []) {
          if (NON_TOOL_PS_NAMES.has(name)) continue;
          totalNames += 1;
          // A renamed tool's 1.x name (the old-name map lists it) shipped with its new name's tier;
          // a retired one with the tier it had.
          const tier = SHIPPED_BEFORE_RETIRING[name] ?? TOOL_TIERS[RENAMED_TOOLS[name] ?? name];
          if (tier !== 'community' && tier !== 'pro') {
            offenders.push(`${file}: ${name} (tier: ${tier ?? 'UNKNOWN'})`);
          }
        }
      }
      expect(totalNames).toBeGreaterThanOrEqual(25);
      expect(offenders).toEqual([]);
    }
  );

  // Tree-agnostic by design — pro-features.md is published from here and
  // travels into the overlay intact, so the section/tier split is checked in
  // both. The one case that would throw rather than fail is the file not being
  // there at all, and only the overlay can legitimately be missing it; here its
  // absence is itself the regression, so the read stays unguarded.
  it.skipIf(HYDRATED_OVERLAY && !existsSync(PRO_FEATURES))(
    'pro-features.md lists each tool under the section matching its edition',
    () => {
      const source = readFileSync(PRO_FEATURES, 'utf8');
      const offenders: string[] = [];
      const seen = { community: 0, pro: 0 };
      let expected: 'community' | 'pro' | null = null;
      for (const line of source.split('\n')) {
        if (/^## Community\b/.test(line)) expected = 'community';
        else if (/^## What Pro adds\b/.test(line)) expected = 'pro';
        else if (/^## /.test(line)) expected = null;
        if (!expected) continue;
        for (const [, name] of line.matchAll(BACKTICKED_NAME)) {
          if (!SHIPPED_TOOLS.has(name)) continue;
          seen[expected] += 1;
          const actual = PRO_TOOLS.has(name) ? 'pro' : 'community';
          if (actual !== expected) {
            offenders.push(`${name} listed under the ${expected} section but is ${actual}`);
          }
        }
      }
      expect(offenders).toEqual([]);
      // Anti-vacuous-pass guard: renaming either canonical heading would leave
      // `expected` forever null and this test checking nothing. Each section
      // must have been entered and contributed at least one tool.
      expect(seen.community).toBeGreaterThan(0);
      // Every Pro tool is described under the Pro section.
      const described = new Set<string>();
      let inPro = false;
      for (const line of source.split('\n')) {
        if (/^## /.test(line)) inPro = /^## What Pro adds\b/.test(line);
        if (inPro) for (const [, name] of line.matchAll(BACKTICKED_NAME)) described.add(name);
      }
      expect([...PRO_TOOLS].filter((t) => !described.has(t))).toEqual([]);
    }
  );
});

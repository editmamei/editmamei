import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  OLD_TOOL_NAMES_DOC,
  renderOldToolNamesDoc,
} from '../../scripts/generate-old-tool-names.ts';
import { SHIPPED_BEFORE_RETIRING, TOOL_TIERS } from '../../src/core/tool-tiers.ts';
import { RENAMED_TOOLS } from '../../src/verbs/catalog.ts';
import { coveringVerb, legacyNames } from '../../src/verbs/legacy.ts';

const normalize = (s: string) => s.replace(/\r\n/g, '\n');

describe('docs/old-tool-names.md', () => {
  it('matches the verb tables. Regenerate with npm run docs:old-tool-names', () => {
    expect(normalize(readFileSync(OLD_TOOL_NAMES_DOC, 'utf8'))).toBe(renderOldToolNamesDoc());
  });

  it('lists every shipped old name a verb covers, and none that never shipped', () => {
    const doc = renderOldToolNamesDoc();
    for (const n of legacyNames()) {
      const tier = SHIPPED_BEFORE_RETIRING[n] ?? TOOL_TIERS[RENAMED_TOOLS[n] ?? n];
      const row = new RegExp(String.raw`^\| \`${n}\` \|`, 'm');
      if ((tier === 'community' || tier === 'pro') && coveringVerb(n)) {
        expect(doc, n).toMatch(row);
      } else {
        expect(doc, n).not.toMatch(new RegExp(String.raw`\b${n}\b`));
      }
    }
  });

  it('gives the fixed option for a one-job tool', () => {
    expect(renderOldToolNamesDoc()).toContain('| `ps_select_sky` | `select mode=sky` |');
  });
});

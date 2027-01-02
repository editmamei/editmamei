import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Every config and the install command run Editmamei through npx, so a person who copies
// `editmamei activate ...` from the docs gets "command not found". Only `npm install -g` makes
// the bare name work.

const DOCS = join(import.meta.dirname, '../../docs');

/** Pages that tell nobody to run anything: the privacy policy says what happens when they do. */
const NOT_STEPS = new Set(['privacy.md']);

const BARE = /(?<!npx (?:-y )?)\beditmamei (?:activate|license|deactivate|repair)\b/;
const SAYS_HOW = /Where a line says only `editmamei <command>`, put `npx -y` in front/;

/** The lines of a code block with a bare command in it. */
const inBlocks = (text: string) =>
  [...text.matchAll(/^```bash\n([\s\S]*?)^```/gm)].flatMap((m) => m[1]!.match(BARE) ?? []);

describe('the license commands in the docs', () => {
  const pages = readdirSync(DOCS).filter((f) => f.endsWith('.md') && !NOT_STEPS.has(f));

  it('work as they are written, or the page says how', () => {
    expect(pages).toContain('pro-features.md');
    const bare = pages.filter((f) => {
      const text = readFileSync(join(DOCS, f), 'utf8');
      return BARE.test(text) && !SAYS_HOW.test(text);
    });
    expect(bare).toEqual([]);
  });

  it('can be copied from a code block on every page', () => {
    for (const f of pages) expect(inBlocks(readFileSync(join(DOCS, f), 'utf8')), f).toEqual([]);
  });
});

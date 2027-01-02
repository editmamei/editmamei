import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DOCS = resolve(import.meta.dirname, '..', '..', 'docs');
const page = readFileSync(join(DOCS, 'installation.md'), 'utf8').replace(/\r\n/g, '\n');

describe('docs/installation.md', () => {
  it.each([
    ['GIMP', 'gimp.md'],
    ['PhotoCraft', 'photocraft.md'],
  ])('has a section on %s that leads to its own page', (editor, file) => {
    const section = page.split(/\n(?=## )/).find((s) => s.startsWith(`## ${editor}\n`));
    expect(section, `a "## ${editor}" section`).toBeDefined();
    expect(section).toContain(`](${file})`);
    expect(existsSync(join(DOCS, file))).toBe(true);
  });
});

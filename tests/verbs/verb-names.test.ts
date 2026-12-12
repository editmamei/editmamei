/**
 * `verb-names.ts` is the catalog's verb list as plain data, for the Desktop's webview bundle. It
 * must match the catalog, and every engine module the Desktop imports at runtime must import only
 * types: a value import can pull in an editor binding that runs Node's own modules as it loads,
 * which a browser bundle replaces with empty stubs.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ESCAPE_HATCHES as FROM_CATALOG, verbFamilies } from '../../src/verbs/catalog.js';
import { ESCAPE_HATCHES, VERB_FAMILIES } from '../../src/verbs/verb-names.js';

const ROOT = resolve(__dirname, '../..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|svelte)$/.test(name) ? [path] : [];
  });
}

/** Value (not type-only) imports and re-exports in a source file, as their module specifiers. */
function valueImports(source: string): string[] {
  const out: string[] = [];
  const re = /^\s*(import|export)\s+(type\s+)?[^;]*?\sfrom\s+['"]([^'"]+)['"]/gms;
  for (const m of source.matchAll(re)) if (!m[2]) out.push(m[3]);
  return out;
}

describe('verb-names', () => {
  it('lists the same verbs and families as the catalog, in the same order', () => {
    expect(VERB_FAMILIES.map(([n, f]) => [n, f])).toEqual(verbFamilies());
  });

  it('is where the catalog gets its escape hatches', () => {
    expect(FROM_CATALOG).toBe(ESCAPE_HATCHES);
  });

  it('every engine module the Desktop imports at runtime imports only types', () => {
    const desktopSrc = join(ROOT, 'desktop', 'src');
    const engineModules = new Set<string>();
    for (const file of sourceFiles(desktopSrc)) {
      for (const spec of valueImports(readFileSync(file, 'utf8'))) {
        const target = resolve(dirname(file), spec);
        if (target.startsWith(join(ROOT, 'src'))) engineModules.add(target.replace(/\.js$/, ''));
      }
    }
    expect(engineModules.size, 'the Desktop imports some engine data').toBeGreaterThan(0);
    for (const mod of engineModules) {
      const source = readFileSync(`${mod}.ts`, 'utf8');
      const imports = valueImports(source);
      // A data module may re-export from another plain-data module only.
      const allowed = imports.filter((s) => /verb-names(\.js)?$/.test(s));
      expect(imports, `${mod}.ts`).toEqual(allowed);
    }
  });

  it('the tool tiers reach no editor binding: a host that checks tiers does not bundle the verbs', () => {
    const seen = new Set<string>();
    const walk = (mod: string): void => {
      if (seen.has(mod)) return;
      seen.add(mod);
      for (const spec of valueImports(readFileSync(`${mod}.ts`, 'utf8'))) {
        if (!spec.startsWith('.')) continue;
        walk(resolve(dirname(mod), spec).replace(/\.js$/, ''));
      }
    };
    walk(join(ROOT, 'src', 'core', 'tool-tiers'));
    const rel = [...seen].map((m) => m.slice(ROOT.length + 1).replace(/\\/g, '/'));
    const reached = rel.filter((m) =>
      /^src\/(verbs\/(catalog|families|adapters)|platform)\b/.test(m)
    );
    expect(reached).toEqual([]);
  });
});

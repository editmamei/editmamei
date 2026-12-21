// The chat's shared core (src/lib/chat/core-files.json) runs outside the app too, so it must stay a closed set: every
// import of a core file is another core file, and nothing reaches Tauri or the rest of the app. Its components may use
// Svelte itself, but no app state.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { posix, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import core from '../src/lib/chat/core-files.json';

const root = resolve(__dirname, '../..');
const files: string[] = core.files;
const components: string[] = core.components;
/** The packages a component may import: Svelte itself, nothing else. */
const COMPONENT_PACKAGES = new Set(['svelte']);

/** Every module a file names in an import or export (`from '...'`, `import('...')`), type-only imports included. */
function specifiers(source: string): string[] {
  const found = new Set<string>();
  for (const m of source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) found.add(m[1]);
  for (const m of source.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) found.add(m[1]);
  for (const m of source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) found.add(m[1]);
  return [...found];
}

/** A relative specifier as a repository path, with the `.js` the engine writes or no extension both meaning `.ts`. */
function target(from: string, spec: string): string {
  const joined = posix.normalize(posix.join(posix.dirname(from), spec));
  const bare = joined.replace(/\.js$/, '');
  for (const p of [`${bare}.ts`, joined]) if (existsSync(resolve(root, p))) return p;
  return `${bare}.ts`;
}

describe('the chat core', () => {
  it('lists files that exist, once each', () => {
    expect(new Set(files).size).toBe(files.length);
    for (const f of files) expect(existsSync(resolve(root, f)), f).toBe(true);
  });

  it('imports only its own files: no packages, Tauri, Svelte or other app code', () => {
    const listed = new Set(files);
    const outside: string[] = [];
    for (const f of files) {
      for (const spec of specifiers(readFileSync(resolve(root, f), 'utf8'))) {
        if (!spec.startsWith('.')) {
          outside.push(`${f} -> ${spec}`);
          continue;
        }
        const t = target(f, spec);
        if (!listed.has(t)) outside.push(`${f} -> ${t}`);
      }
    }
    expect(outside).toEqual([]);
  });

  it('has components that import only the core, each other and Svelte', () => {
    const listed = new Set([...files, ...components]);
    const outside: string[] = [];
    for (const c of components) {
      expect(existsSync(resolve(root, c)), c).toBe(true);
      for (const spec of specifiers(readFileSync(resolve(root, c), 'utf8'))) {
        if (!spec.startsWith('.')) {
          if (!COMPONENT_PACKAGES.has(spec)) outside.push(`${c} -> ${spec}`);
          continue;
        }
        const t = target(c, spec);
        if (!listed.has(t)) outside.push(`${c} -> ${t}`);
      }
    }
    expect(outside).toEqual([]);
  });

  it('holds no Svelte state', () => {
    for (const f of files) {
      expect(f.endsWith('.svelte.ts'), f).toBe(false);
      expect(readFileSync(resolve(root, f), 'utf8'), f).not.toMatch(/\$(state|derived|effect)\b/);
    }
  });

  it('keeps the fetch transports out of the app: its provider calls run in Rust', () => {
    const importers: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = resolve(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|svelte)$/.test(e.name) && !p.endsWith('fetch-io.ts') && /fetch-io/.test(readFileSync(p, 'utf8'))) importers.push(relative(root, p));
      }
    };
    walk(resolve(root, 'desktop/src'));
    expect(importers).toEqual([]);
  });

  it('keeps its paths inside the repository', () => {
    for (const f of files) expect(relative(root, resolve(root, f)).startsWith('..'), f).toBe(false);
  });
});

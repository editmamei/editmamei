// The main window's CSP keeps script-src 'unsafe-inline' because panel pages are srcdoc frames, which inherit it, and
// a panel runs its own inline script. So the app itself must never turn text into markup: one HTML sink would be script
// execution with every app command in reach. This test fails on any such sink in the app's source.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('../src', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|svelte|js|html)$/.test(n) ? [p] : [];
  });
}

const SINKS: [string, RegExp][] = [
  ['{@html}', /\{@html\b/],
  ['innerHTML', /\binnerHTML\b/],
  ['outerHTML', /\bouterHTML\b/],
  ['insertAdjacentHTML', /\binsertAdjacentHTML\b/],
  ['document.write', /\bdocument\.write(ln)?\s*\(/],
  ['createContextualFragment', /\bcreateContextualFragment\b/],
  ['DOMParser', /\bDOMParser\b/],
  ['eval', /(^|[^.\w])eval\s*\(/],
  ['new Function', /\bnew\s+Function\s*\(/],
  ['setTimeout with a string', /\bset(Timeout|Interval)\s*\(\s*['"`]/],
  ['javascript: URL', /javascript:/i]
];

describe('HTML sinks', () => {
  it('the app source turns no text into markup or code', () => {
    const all = files(src);
    expect(all.length).toBeGreaterThan(30);
    const found: string[] = [];
    for (const f of all) {
      const text = readFileSync(f, 'utf8');
      for (const [name, re] of SINKS) {
        text.split('\n').forEach((line, i) => {
          if (re.test(line)) found.push(`${relative(src, f)}:${i + 1} ${name}`);
        });
      }
    }
    expect(found, 'an HTML or code sink in desktop/src; render text through Svelte bindings instead').toEqual([]);
  });

  it('the CSP allows scripts only from the app and inline, never eval or another host', () => {
    const conf = JSON.parse(readFileSync(fileURLToPath(new URL('../src-tauri/tauri.conf.json', import.meta.url)), 'utf8'));
    for (const csp of [conf.app.security.csp, conf.app.security.devCsp] as string[]) {
      const script = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src'));
      expect(script).toBe("script-src 'self' 'unsafe-inline'");
      expect(csp).toMatch(/object-src 'none'/);
      expect(csp).toMatch(/base-uri 'none'/);
    }
  });
});

import { describe, it, expect, vi } from 'vitest';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/**
 * Design rule: the stdio server path (src/index.ts -> the server) must never statically reach the
 * Desktop installer, so a plain server start can never download or run anything. Only the
 * `install` subcommand loads it, through a dynamic import after the user chose Desktop.
 */

const { installerModuleLoaded, installDesktop } = vi.hoisted(() => ({
  installerModuleLoaded: vi.fn(),
  installDesktop: vi.fn(),
}));
vi.mock('../../src/desktop/installer.ts', () => {
  installerModuleLoaded();
  return { installDesktop };
});

useSessionLogSandbox();

const SRC = resolve(__dirname, '..', '..', 'src');
const INSTALLER = join(SRC, 'desktop', 'installer.ts');

/** Static import / export-from specifiers of a TypeScript source (dynamic import() excluded). */
function staticSpecifiers(source: string): string[] {
  const out: string[] = [];
  const re = /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\sfrom\s+)?['"]([^'"]+)['"]/g;
  for (const m of source.matchAll(re)) out.push(m[1]);
  return out;
}

function resolveSpecifier(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec).replace(/\.js$/, '');
  for (const candidate of [`${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function reachableFrom(entry: string): Set<string> {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of staticSpecifiers(readFileSync(file, 'utf8'))) {
      const next = resolveSpecifier(file, spec);
      if (next) stack.push(next);
    }
  }
  return seen;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('desktop installer is outside the server path', () => {
  it('the import-graph walker sees real edges (guards against a vacuous pass)', () => {
    const reach = reachableFrom(join(SRC, 'index.ts'));
    expect(reach.has(join(SRC, 'core', 'server.ts'))).toBe(true);
    expect(reach.has(join(SRC, 'cli', 'install.ts'))).toBe(true);
    expect(reach.has(join(SRC, 'desktop', 'offer.ts'))).toBe(true);
  });

  it('src/index.ts does not statically reach desktop/installer.ts', () => {
    const reach = reachableFrom(join(SRC, 'index.ts'));
    expect(reach.has(INSTALLER)).toBe(false);
  });

  it('only cli/install.ts references the installer, and only dynamically', () => {
    const referrers = walk(SRC).filter(
      (f) => f !== INSTALLER && /desktop\/installer(\.js)?['"]/.test(readFileSync(f, 'utf8'))
    );
    expect(referrers.map((f) => relative(SRC, f).replace(/\\/g, '/'))).toEqual(['cli/install.ts']);
    const src = readFileSync(join(SRC, 'cli', 'install.ts'), 'utf8');
    expect(staticSpecifiers(src).some((s) => /desktop\/installer/.test(s))).toBe(false);
    expect(src).toMatch(/await import\('\.\.\/desktop\/installer\.js'\)/);
  });

  it('constructing the server and rendering the update notice never loads or runs the installer', async () => {
    const { EditmameiServer } = await import('@editmamei/core/server.ts');
    const server = new EditmameiServer({ shouldCheckForUpdate: () => false }) as unknown as {
      updateInfo: unknown;
      buildUpdateNotice: () => Promise<{ note: string }>;
    };
    server.updateInfo = {
      current: '1.0.0',
      latest: '1.0.1',
      channel: 'npm_global',
      how_to_update: 'x',
      fixed_tools: [],
    };
    await server.buildUpdateNotice();
    expect(installerModuleLoaded).not.toHaveBeenCalled();
    expect(installDesktop).not.toHaveBeenCalled();
  });
});

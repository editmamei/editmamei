/**
 * Pins the Codex plugin manifest (plugin/.codex-plugin/plugin.json) and the marketplace
 * that `codex plugin marketplace add editmamei/editmamei` reads
 * (.agents/plugins/marketplace.json).
 *
 * The manifest sits in the same plugin/ folder as the Claude plugin and shares its skill
 * and icon. Codex reads `.codex-plugin/plugin.json` before `.claude-plugin/plugin.json`,
 * so this manifest is the one Codex uses. It declares the server inline, with the start
 * and tool timeouts `editmamei install` writes into config.toml: Codex's own defaults
 * (10 s to start, 60 s per tool call) are too short for a first npx download and for
 * long Photoshop jobs.
 *
 * The marketplace is read from the repository's default branch, which runs ahead of the
 * npm release, so it fetches the plugin itself from `main`, where the pinned version is
 * always one that has been published.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PLUGIN_DIR = join(REPO_ROOT, 'plugin');
const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, '.codex-plugin', 'plugin.json'), 'utf8'));
const claudeManifest = JSON.parse(
  readFileSync(join(PLUGIN_DIR, '.claude-plugin', 'plugin.json'), 'utf8')
);
const marketplace = JSON.parse(
  readFileSync(join(REPO_ROOT, '.agents', 'plugins', 'marketplace.json'), 'utf8')
);

/** Codex requires manifest paths to start with `./` and stay inside the plugin. */
function pluginPath(p: string): string {
  expect(p.startsWith('./'), `${p} must start with ./`).toBe(true);
  expect(isAbsolute(p) || p.split(/[\\/]/).includes('..'), `${p} must stay in the plugin`).toBe(
    false
  );
  return join(PLUGIN_DIR, p);
}

describe('Codex plugin manifest', () => {
  it('matches the Claude plugin on name, version, license and description', () => {
    expect(manifest.name).toBe('editmamei');
    expect(manifest.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.license).toBe(pkg.license);
    expect(manifest.description).toBe(claudeManifest.description);
    expect(manifest.author?.name).toBeTruthy();
  });

  it('points at the shared skills folder and icon', () => {
    expect(existsSync(join(pluginPath(manifest.skills), 'editmamei', 'SKILL.md'))).toBe(true);
    expect(existsSync(pluginPath(manifest.interface.composerIcon))).toBe(true);
    expect(existsSync(pluginPath(manifest.interface.logo))).toBe(true);
  });

  it('launches exactly the released package version, with the installer timeouts', () => {
    expect(Object.keys(manifest.mcpServers)).toEqual(['editmamei']);
    expect(manifest.mcpServers.editmamei).toEqual({
      command: 'npx',
      args: ['-y', `${pkg.name}@${pkg.version}`],
      env: { EDITMAMEI_INSTALL_CHANNEL: 'plugin' },
      startup_timeout_sec: 60,
      tool_timeout_sec: 600,
    });
  });

  it('keeps listing text within the limits Codex enforces', () => {
    const ui = manifest.interface;
    expect(ui.displayName.length).toBeLessThanOrEqual(30);
    expect(ui.shortDescription.length).toBeLessThanOrEqual(30);
    expect(manifest.description.length).toBeLessThanOrEqual(4000);
    expect(ui.defaultPrompt.length).toBeLessThanOrEqual(3);
    for (const prompt of ui.defaultPrompt) expect(prompt.length).toBeLessThanOrEqual(512);
  });
});

describe('Codex marketplace', () => {
  it('lists the plugin from main, the released branch, of this repository', () => {
    expect(marketplace.name).toBe('editmamei');
    expect(marketplace.plugins).toEqual([
      {
        name: manifest.name,
        source: {
          source: 'git-subdir',
          url: 'https://github.com/editmamei/editmamei.git',
          path: 'plugin',
          ref: 'main',
        },
        policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
        category: manifest.interface.category,
      },
    ]);
  });
});

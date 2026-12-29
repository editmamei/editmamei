import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInstall, buildEntry, parseClientIds } from '@editmamei/cli/install.ts';
import { routeCli } from '@editmamei/cli/router.ts';
import { runStatus } from '@editmamei/cli/status.ts';
import {
  buildStatusReport,
  classifyEntryCommand,
  readExtensionState,
  MCPB_EXTENSION_ID,
} from '@editmamei/cli/status-json.ts';
import { runLicenseStatus } from '@editmamei/cli/license.ts';
import { runConfig } from '@editmamei/cli/config.ts';
import { loadSettings, saveSettings } from '@editmamei/core/settings.ts';
import { resolveInstallChannel } from '@editmamei/install-channel.ts';
import { updateMessage } from '@editmamei/update/check.ts';
import {
  takeDesktopOffer,
  DESKTOP_OFFER_LINE,
  DESKTOP_OFFER_ENABLED,
} from '@editmamei/desktop/offer.ts';
import { desktopLauncherPath } from '@editmamei/desktop/state.ts';
import { moduleSlotDir } from '@editmamei/delivery/store.ts';
import { KERNEL_ABI } from '@editmamei/kernel/host-api.ts';

const onlyDesktopClient = { skipCursor: true, skipClaudeCode: true, skipCodex: true };

let dir: string;
let cfg: string;
let home: string;
let out: string;
const stdout = (s: string) => {
  out += s;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'editmamei-desktop-cli-'));
  cfg = join(dir, 'claude_desktop_config.json');
  home = join(dir, 'home');
  mkdirSync(home);
  out = '';
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('classifyEntryCommand', () => {
  it.each([
    ['', 'none'],
    ['npx -y editmamei', 'npx'],
    ['npx.cmd -y editmamei', 'npx'],
    ['node C:/x/dist/index.js', 'node-path'],
    ['C:\\Users\\a\\AppData\\Local\\Editmamei Desktop\\editmamei-engine.exe', 'desktop-launcher'],
    [
      '"C:\\Program Files\\Editmamei Desktop\\editmamei-engine.exe" - Connected',
      'desktop-launcher',
    ],
    ['editmamei-engine.exe', 'desktop-launcher'],
    ['/home/a/.editmamei/bin/editmamei-desktop-engine', 'desktop-launcher'],
    ['/Users/a/.editmamei/bin/editmamei-desktop-engine --client cursor', 'desktop-launcher'],
    ['uvx something', 'other'],
  ])('%s -> %s', (cmd, expected) => {
    expect(classifyEntryCommand(cmd)).toBe(expected);
  });
});

describe('install --entry-command / --clients', () => {
  it('writes { command, args: [] } and keeps hand-added env', async () => {
    writeFileSync(
      cfg,
      JSON.stringify({
        mcpServers: {
          editmamei: { command: 'npx', args: ['-y', 'editmamei'], env: { LOG_LEVEL: '0' } },
        },
      })
    );
    const launcher = join(dir, 'editmamei-engine.exe');
    await runInstall({
      claudeDesktopConfigPath: cfg,
      entryCommand: launcher,
      skipSkill: true,
      stdout,
      settingsDir: home,
      ...onlyDesktopClient,
    });
    const entry = JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei;
    expect(entry).toEqual({ command: launcher, args: [], env: { LOG_LEVEL: '0' } });
    expect(readFileSync(`${cfg}.bak`, 'utf8')).toContain('npx');
    expect(out).not.toContain('Editmamei Desktop is also available');
  });

  it('rejects a relative entry command and unknown client ids', () => {
    expect(() => buildEntry({ entryCommand: 'editmamei-engine.exe' })).toThrow(/absolute/);
    expect(() => parseClientIds(['nope'])).toThrow(/unknown client/);
    expect([...parseClientIds(['claude_desktop', 'Codex'])]).toEqual(['claude-desktop', 'codex']);
  });

  it('--clients limits the run', async () => {
    await runInstall({
      claudeDesktopConfigPath: cfg,
      clients: ['cursor'],
      skipSkill: true,
      stdout,
      settingsDir: home,
      cursorConfigPath: join(dir, 'cursor.json'),
      skipClaudeCode: true,
      skipCodex: true,
      desktopInstalled: false,
    });
    expect(out).toContain('Cursor');
    expect(out).not.toContain('Claude Desktop');
  });
});

describe('install fork', () => {
  const base = () => ({
    claudeDesktopConfigPath: cfg,
    skipSkill: true,
    stdout,
    settingsDir: home,
    desktopFeedConfigured: true,
    desktopPlatformSupported: true,
    desktopScreenAvailable: true,
    desktopInstalled: false,
    macosRelease: undefined as string | undefined,
    ...onlyDesktopClient,
  });

  it('with Desktop installed, a plain run leaves its setup alone, with or without a terminal', async () => {
    const prompt = vi.fn(async (d: 'desktop' | 'engine') => d);
    const installDesktop = vi.fn();
    for (const choice of ['desktop', undefined] as const) {
      const { settings } = loadSettings({ dir: home });
      settings.install = choice ? { choice } : {};
      saveSettings(settings, { dir: home });
      for (const interactive of [false, true]) {
        out = '';
        await runInstall({
          ...base(),
          desktopInstalled: true,
          interactive,
          prompt,
          installDesktop,
        });
        expect(out).toContain('Editmamei Desktop is installed and manages this setup');
        expect(out).not.toContain('npx -y editmamei install --desktop');
      }
    }
    expect(prompt).not.toHaveBeenCalled();
    expect(installDesktop).not.toHaveBeenCalled();
    expect(existsSync(cfg)).toBe(false);
  });

  it('with Desktop installed, --engine-only or a saved engine choice still registers the engine', async () => {
    await runInstall({ ...base(), desktopInstalled: true, interactive: false, engineOnly: true });
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
    rmSync(cfg);
    // engineOnly saved the engine choice; a plain run now follows it.
    await runInstall({ ...base(), desktopInstalled: true, interactive: false });
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
  });

  it('a Linux session with no screen (SSH) skips the question and registers the engine; --desktop still works', async () => {
    const prompt = vi.fn(async (d: 'desktop' | 'engine') => d);
    const installDesktop = vi.fn(async () => undefined);
    await runInstall({
      ...base(),
      interactive: true,
      desktopScreenAvailable: false,
      prompt,
      installDesktop,
    });
    expect(prompt).not.toHaveBeenCalled();
    expect(installDesktop).not.toHaveBeenCalled();
    expect(out).toContain('needs a screen');
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
    expect(loadSettings({ dir: home }).settings.install?.choice).toBeUndefined();

    // No terminal and no screen: no note offering an app that could not open here.
    out = '';
    await runInstall({ ...base(), interactive: false, desktopScreenAvailable: false });
    expect(out).not.toContain('--desktop');

    await runInstall({
      ...base(),
      interactive: true,
      desktopScreenAvailable: false,
      desktop: true,
      installDesktop,
    });
    expect(installDesktop).toHaveBeenCalledOnce();
  });

  it('no TTY, no flag and no real feed yet: engine only and no mention of Desktop', async () => {
    await runInstall({ ...base(), interactive: false, desktopFeedConfigured: false });
    expect(out).not.toContain('--desktop');
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
  });

  it('TTY with no real feed yet: skips the question, says so, registers the engine', async () => {
    const prompt = vi.fn(async (d: 'desktop' | 'engine') => d);
    const installDesktop = vi.fn();
    await runInstall({
      ...base(),
      interactive: true,
      desktopFeedConfigured: false,
      prompt,
      installDesktop,
    });
    expect(prompt).not.toHaveBeenCalled();
    expect(installDesktop).not.toHaveBeenCalled();
    expect(out).toContain('not available for this machine yet');
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
  });

  it('no TTY refuses --desktop unless --yes is given', async () => {
    const installDesktop = vi.fn(async () => undefined);
    await expect(
      runInstall({ ...base(), interactive: false, desktop: true, installDesktop })
    ).rejects.toThrow(/--yes/);
    expect(installDesktop).not.toHaveBeenCalled();
    await runInstall({ ...base(), interactive: false, desktop: true, yes: true, installDesktop });
    expect(installDesktop).toHaveBeenCalledOnce();
  });

  it('a failed --desktop install is a hard error and leaves no saved choice or engine entry', async () => {
    const installDesktop = vi.fn(async () => {
      throw new Error('signature does not match');
    });
    await expect(
      runInstall({ ...base(), interactive: true, desktop: true, installDesktop })
    ).rejects.toThrow(/signature/);
    await expect(
      runInstall({ ...base(), interactive: false, desktop: true, yes: true, installDesktop })
    ).rejects.toThrow(/signature/);
    expect(loadSettings({ dir: home }).settings.install?.choice).toBeUndefined();
    expect(existsSync(cfg)).toBe(false);
  });

  it('a failed install on the default route says so and registers the engine instead', async () => {
    const installDesktop = vi.fn(async () => {
      throw new Error('the installer signature does not match');
    });
    const prompt = vi.fn(async (d: 'desktop' | 'engine') => d);
    await runInstall({ ...base(), interactive: true, prompt, installDesktop });
    expect(installDesktop).toHaveBeenCalledOnce();
    expect(out).toContain('could not be installed: the installer signature does not match');
    expect(out).toContain('Registering the engine instead');
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
    // Not remembered as a choice: the next run asks again.
    expect(loadSettings({ dir: home }).settings.install?.choice).toBeUndefined();
  });

  it('an unsupported platform on the default route skips the question and registers the engine', async () => {
    const prompt = vi.fn(async (d: 'desktop' | 'engine') => d);
    const installDesktop = vi.fn();
    await runInstall({
      ...base(),
      interactive: true,
      desktopPlatformSupported: false,
      prompt,
      installDesktop,
    });
    expect(prompt).not.toHaveBeenCalled();
    expect(installDesktop).not.toHaveBeenCalled();
    expect(out).toContain('not available for this machine yet');
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
  });

  it('a Mac older than 13.5 is not offered Desktop, with or without a terminal', async () => {
    const prompt = vi.fn(async (d: 'desktop' | 'engine') => d);
    const installDesktop = vi.fn();
    // Darwin 22.5 is macOS 13.4.
    await runInstall({
      ...base(),
      interactive: true,
      macosRelease: '22.5.0',
      prompt,
      installDesktop,
    });
    expect(prompt).not.toHaveBeenCalled();
    expect(installDesktop).not.toHaveBeenCalled();
    expect(out).toContain('needs macOS 13.5 or later');
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
    out = '';
    await runInstall({ ...base(), interactive: false, macosRelease: '21.6.0', installDesktop });
    expect(out).not.toContain('--desktop');
    expect(installDesktop).not.toHaveBeenCalled();
  });

  it('no TTY and no flag: engine only plus one line naming --desktop', async () => {
    const installDesktop = vi.fn();
    await runInstall({ ...base(), interactive: false, installDesktop });
    expect(installDesktop).not.toHaveBeenCalled();
    expect(out.match(/--desktop/g)).toHaveLength(1);
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe('npx');
    // Nothing is remembered for an unanswered, non-interactive run.
    expect(loadSettings({ dir: home }).settings.install?.choice).toBeUndefined();
  });

  it('--desktop runs the Desktop route and records the choice', async () => {
    const installDesktop = vi.fn(async () => undefined);
    await runInstall({ ...base(), interactive: true, desktop: true, installDesktop });
    expect(installDesktop).toHaveBeenCalledOnce();
    expect(loadSettings({ dir: home }).settings.install?.choice).toBe('desktop');
  });

  it('--engine-only registers the engine and records the choice', async () => {
    await runInstall({ ...base(), engineOnly: true });
    expect(loadSettings({ dir: home }).settings.install?.choice).toBe('engine');
    expect(out).not.toContain('--desktop');
  });

  it('refuses --desktop with --engine-only', async () => {
    await expect(runInstall({ ...base(), desktop: true, engineOnly: true })).rejects.toThrow();
  });

  it('TTY asks once, defaults to Desktop on a clean machine, and remembers the answer', async () => {
    const prompt = vi.fn(async (d: 'desktop' | 'engine') => d);
    const installDesktop = vi.fn(async () => undefined);
    await runInstall({ ...base(), interactive: true, prompt, installDesktop });
    expect(prompt).toHaveBeenCalledWith('desktop');
    expect(installDesktop).toHaveBeenCalledOnce();
    expect(loadSettings({ dir: home }).settings.install?.choice).toBe('desktop');
  });

  it('TTY with an existing engine entry defaults to Engine only, then does not ask again', async () => {
    writeFileSync(
      cfg,
      JSON.stringify({ mcpServers: { editmamei: { command: 'npx', args: ['-y', 'editmamei'] } } })
    );
    const prompt = vi.fn(async (d: 'desktop' | 'engine') => d);
    const installDesktop = vi.fn();
    await runInstall({ ...base(), interactive: true, prompt, installDesktop });
    expect(prompt).toHaveBeenCalledWith('engine');
    expect(installDesktop).not.toHaveBeenCalled();
    expect(loadSettings({ dir: home }).settings.install?.choice).toBe('engine');

    await runInstall({ ...base(), interactive: true, prompt, installDesktop });
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});

describe('router flags', () => {
  it('parses the new install options and rejects bad ones', async () => {
    const errs: string[] = [];
    const e = (s: string) => errs.push(s);
    expect((await routeCli(['install', '--entry-command'], { stderr: e })).exitCode).toBe(1);
    expect((await routeCli(['install', '--clients'], { stderr: e })).exitCode).toBe(1);
    expect(
      (await routeCli(['install', '--desktop', '--engine-only'], { stderr: e })).exitCode
    ).toBe(1);
  });
});

describe('status --json', () => {
  it('reports entry state, extension, license (no secrets), modules and no content key', async () => {
    writeFileSync(
      cfg,
      JSON.stringify({
        mcpServers: { editmamei: { command: 'C:\\x\\editmamei-engine.exe', args: [] } },
      })
    );
    const claudeDir = join(dir, 'claude');
    mkdirSync(join(claudeDir, 'Claude Extensions Settings'), { recursive: true });
    writeFileSync(
      join(claudeDir, 'extensions-installations.json'),
      JSON.stringify({ extensions: { [MCPB_EXTENSION_ID]: { id: MCPB_EXTENSION_ID } } })
    );
    writeFileSync(
      join(claudeDir, 'Claude Extensions Settings', `${MCPB_EXTENSION_ID}.json`),
      JSON.stringify({ isEnabled: true, userConfig: { license_key: 'secret' } })
    );
    mkdirSync(moduleSlotDir('pro', { dir: home }), { recursive: true });
    writeFileSync(
      join(moduleSlotDir('pro', { dir: home }), 'installed.json'),
      JSON.stringify({ sku: 'pro', version: '0.17.0', content_key: 'TOPSECRET', installed_at: 't' })
    );
    writeFileSync(
      join(home, 'license.json'),
      JSON.stringify({
        key: 'SECRET-KEY',
        organization_id: 'o',
        status: 'granted',
        expires_at: null,
        activation_id: 'act',
        device_hash: 'h',
        display_key: '****-B221A0',
        last_validated_at: new Date().toISOString(),
      })
    );

    const report = await buildStatusReport({
      claudeDesktopConfigPath: cfg,
      claudeDataDir: claudeDir,
      dir: home,
      skipCursor: true,
      skipClaudeCode: true,
      skipCodex: true,
      skipEditors: true,
    });
    expect(['dev', 'community', 'pro']).toContain(report.edition);
    expect(report.clients).toHaveLength(1);
    expect(report.clients[0]).toMatchObject({
      id: 'claude_desktop',
      registered: true,
      entry: 'desktop-launcher',
      configPath: cfg,
    });
    expect(report.claude_desktop_extension).toMatchObject({ present: true, enabled: true });
    expect(report.license).toMatchObject({
      activated: true,
      display_key: '****-B221A0',
      entitled: true,
    });
    expect(report.modules).toEqual([{ sku: 'pro', version: '0.17.0', installed_at: 't' }]);
    const text = JSON.stringify(report);
    expect(text).not.toContain('TOPSECRET');
    expect(text).not.toContain('SECRET-KEY');
    expect(text).not.toContain('secret');
  });

  it('reports PhotoCraft with the other editors', async () => {
    const cli = join(dir, process.platform === 'win32' ? 'photocraft-cli.exe' : 'photocraft-cli');
    writeFileSync(cli, '');
    vi.stubEnv('EDITMAMEI_PHOTOCRAFT_CLI', cli);
    const report = () =>
      buildStatusReport({
        claudeDesktopConfigPath: cfg,
        claudeDataDir: join(home, 'no-claude'),
        dir: home,
        skipCursor: true,
        skipClaudeCode: true,
        skipCodex: true,
      });
    try {
      vi.stubEnv('EDITMAMEI_PHOTOCRAFT', '');
      expect((await report()).editors.photocraft).toEqual({ found: true, path: cli });
      // Switched off, the engine does not load it.
      vi.stubEnv('EDITMAMEI_PHOTOCRAFT', 'off');
      expect((await report()).editors.photocraft).toEqual({ found: false });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports the GIMP the person configured, the variable before the setting', async () => {
    const program = (name: string) => {
      const at = join(dir, name);
      writeFileSync(at, '');
      return at;
    };
    const fromSetting = program('gimp-console-setting');
    const fromEnv = program('gimp-console-env');
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ gimp_path: fromSetting }));
    const gimp = async () =>
      (
        await buildStatusReport({
          claudeDesktopConfigPath: cfg,
          claudeDataDir: join(home, 'no-claude'),
          dir: home,
          skipCursor: true,
          skipClaudeCode: true,
          skipCodex: true,
        })
      ).editors.gimp;
    try {
      vi.stubEnv('EDITMAMEI_GIMP_PATH', '');
      expect(await gimp()).toEqual({ found: true, path: fromSetting });
      vi.stubEnv('EDITMAMEI_GIMP_PATH', fromEnv);
      expect(await gimp()).toEqual({ found: true, path: fromEnv });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("lists an earlier host's module only when it is of this host's ABI", async () => {
    const legacy = join(home, 'modules', 'pro');
    mkdirSync(legacy, { recursive: true });
    const report = () =>
      buildStatusReport({
        claudeDesktopConfigPath: cfg,
        claudeDataDir: join(home, 'no-claude'),
        dir: home,
        skipCursor: true,
        skipClaudeCode: true,
        skipCodex: true,
        skipEditors: true,
      });
    const write = (path: string, body: object) => writeFileSync(path, JSON.stringify(body));
    write(join(legacy, 'installed.json'), { sku: 'pro', version: '1.9.0', abi: KERNEL_ABI - 1 });
    expect((await report()).modules).toEqual([]);
    write(join(legacy, 'installed.json'), { sku: 'pro', version: '2.0.0', abi: KERNEL_ABI });
    expect((await report()).modules).toEqual([{ sku: 'pro', version: '2.0.0' }]);
    // This host's own slot wins over the earlier install.
    mkdirSync(moduleSlotDir('pro', { dir: home }), { recursive: true });
    write(join(moduleSlotDir('pro', { dir: home }), 'installed.json'), {
      sku: 'pro',
      version: '2.0.2',
    });
    expect((await report()).modules).toEqual([{ sku: 'pro', version: '2.0.2' }]);
  });

  it('runStatus({ json }) prints parseable JSON; a missing extension reads as absent', async () => {
    const lines: string[] = [];
    await runStatus({
      json: true,
      stdout: (s) => lines.push(s),
      claudeDesktopConfigPath: cfg,
      skipCursor: true,
      skipClaudeCode: true,
      skipCodex: true,
    });
    const parsed = JSON.parse(lines.join(''));
    expect(parsed.clients[0].entry).toBe('none');
    expect(readExtensionState(join(dir, 'missing')).present).toBe(false);
  });

  it('license --json never includes the key', async () => {
    const lines: string[] = [];
    await runLicenseStatus({ json: true, dir: home, stdout: (s) => lines.push(s) });
    expect(JSON.parse(lines.join(''))).toMatchObject({ activated: false, entitled: false });
  });
});

describe('settings: install choice and desktop_offer', () => {
  it('round-trips through save/load and config', () => {
    const { settings } = loadSettings({ dir: home });
    settings.install = { choice: 'desktop', desktop_offer_shown: 1 };
    saveSettings(settings, { dir: home });
    expect(loadSettings({ dir: home }).settings.install).toEqual({
      choice: 'desktop',
      desktop_offer_shown: 1,
    });
    const o: string[] = [];
    runConfig(['get', 'desktop_offer'], { dir: home, out: (s) => o.push(s) });
    expect(o.join('')).toBe('true\n');
    runConfig(['set', 'desktop_offer', 'false'], { dir: home, out: () => undefined });
    expect(loadSettings({ dir: home }).settings.desktop_offer).toBe(false);
  });
});

describe('desktop channel and update messages', () => {
  it('resolves the desktop channel from the launcher env (non-dev edition)', () => {
    expect(resolveInstallChannel({ EDITMAMEI_INSTALL_CHANNEL: 'desktop' }, 'community')).toBe(
      'desktop'
    );
  });

  it('the desktop message says the app updates itself', () => {
    expect(updateMessage('desktop', '2.0.0')).toContain('Editmamei Desktop updates itself');
  });

  it('npm_global with Desktop installed keeps the npm command and names the Setup screen', () => {
    const withDesktop = updateMessage('npm_global', '2.0.0', true);
    expect(withDesktop).toContain('npm install -g');
    expect(withDesktop).toContain('Setup screen');
    expect(updateMessage('npm_global', '2.0.0', false)).toContain('npm install -g');
  });

  it('computes the launcher path under LOCALAPPDATA on Windows only', () => {
    expect(desktopLauncherPath({ LOCALAPPDATA: 'C:\\L' }, 'win32')).toBe(
      join('C:\\L', 'Editmamei Desktop', 'editmamei-engine.exe')
    );
    expect(desktopLauncherPath({ HOME: '/h' }, 'linux')).toBe(
      join('/h', '.editmamei', 'bin', 'editmamei-desktop-engine')
    );
    expect(desktopLauncherPath({}, 'freebsd')).toBeNull();
  });
});

describe('takeDesktopOffer', () => {
  const env = {};
  it('offers at most twice in total, then stops', () => {
    const o = {
      channel: 'npx',
      dir: home,
      env,
      desktopInstalled: false,
      feedConfigured: true,
      enabled: true,
    };
    expect(takeDesktopOffer(o)).toBe(DESKTOP_OFFER_LINE);
    expect(takeDesktopOffer(o)).toBe(DESKTOP_OFFER_LINE);
    expect(takeDesktopOffer(o)).toBe('');
    expect(loadSettings({ dir: home }).settings.install?.desktop_offer_shown).toBe(2);
  });

  it('never on the desktop channel, when Desktop is installed, or when turned off', () => {
    const f = { feedConfigured: true, enabled: true };
    expect(
      takeDesktopOffer({ channel: 'desktop', dir: home, env, desktopInstalled: false, ...f })
    ).toBe('');
    expect(takeDesktopOffer({ channel: 'npx', dir: home, env, desktopInstalled: true, ...f })).toBe(
      ''
    );
    runConfig(['set', 'desktop_offer', 'false'], { dir: home, out: () => undefined });
    expect(
      takeDesktopOffer({ channel: 'npx', dir: home, env, desktopInstalled: false, ...f })
    ).toBe('');
    expect(loadSettings({ dir: home }).settings.install?.desktop_offer_shown).toBeUndefined();
  });

  it('stays silent while there is no real installer feed', () => {
    expect(
      takeDesktopOffer({
        channel: 'npx',
        dir: home,
        env,
        desktopInstalled: false,
        feedConfigured: false,
        enabled: true,
      })
    ).toBe('');
    expect(loadSettings({ dir: home }).settings.install?.desktop_offer_shown).toBeUndefined();
  });

  it('stays off by default even with a feed configured, and counts nothing', () => {
    expect(DESKTOP_OFFER_ENABLED).toBe(false);
    expect(
      takeDesktopOffer({
        channel: 'npx',
        dir: home,
        env,
        desktopInstalled: false,
        feedConfigured: true,
      })
    ).toBe('');
    expect(loadSettings({ dir: home }).settings.install?.desktop_offer_shown).toBeUndefined();
  });

  it('is worded for the user to hear, not for the AI to run', () => {
    expect(DESKTOP_OFFER_LINE).toMatch(/^For the user:/);
    expect(DESKTOP_OFFER_LINE).toContain('themselves');
  });

  it('is inert under the test runner', () => {
    expect(takeDesktopOffer({ channel: 'npx', dir: home, desktopInstalled: false })).toBe('');
  });
});

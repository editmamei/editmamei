/**
 * `editmamei install` — register Editmamei as an MCP server with every
 * detected MCP client.
 *
 * Today that's four clients:
 *
 *   - Claude Desktop  (`~/Library/Application Support/Claude/...` or
 *                      `%APPDATA%\Claude\...`) — always written.
 *   - Cursor          (`~/.cursor/mcp.json`) — written iff Cursor is
 *                     detected.
 *   - Claude Code     (via `claude mcp add --scope user`) — written iff
 *                     the `claude` binary is on PATH.
 *   - ChatGPT and Codex (`~/.codex/config.toml`, or `$CODEX_HOME`) — written
 *                     iff that folder exists or `codex` is on PATH. One entry
 *                     serves the ChatGPT desktop app and both Codex clients.
 *
 * Each per-client adapter knows how to detect itself, write its own
 * config shape, back up the prior state, and report success/skip/failure.
 * The orchestrator here just runs them and renders a per-client result
 * line. One client's failure does not abort the others.
 */

import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve as pathResolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Logger } from '../utils/logger.js';
import { loadSettings, saveSettings, type InstallChoice } from '../core/settings.js';
import {
  DESKTOP_MIN_MACOS,
  desktopFeedConfigured,
  desktopHasScreen,
  desktopPlatformKey,
  macosRelease,
  macosTooOldForDesktop,
} from '../desktop/feed.js';
import { isDesktopInstalled } from '../desktop/state.js';
import { statusClaudeDesktop } from './clients/claude-desktop.js';
import { statusCursor } from './clients/cursor.js';
import { statusClaudeCode } from './clients/claude-code.js';
import { statusCodex } from './clients/codex.js';
import { installClaudeDesktop } from './clients/claude-desktop.js';
import { installCursor } from './clients/cursor.js';
import { installClaudeCode } from './clients/claude-code.js';
import { installCodex } from './clients/codex.js';
import { detectDownloadsDir } from './downloads-dir.js';
import {
  clientArgs,
  clientDeps,
  recordPreviousEntries,
  type RestoreClient,
} from './desktop-restore.js';
import type {
  ClientOptions,
  InstallClientOptions,
  InstallResult,
  McpServerEntry,
} from './clients/types.js';

const logger = new Logger('Install');

/** The check to try first: Linux has no Photoshop, so there it is GIMP. */
export function askConnectedLine(platform: string = process.platform): string {
  return platform === 'linux'
    ? 'Then ask the AI: "Is GIMP connected?" — it will call gimp_ping and return your GIMP version.'
    : 'Then ask the AI: "Is Photoshop connected?" — it will call ps_ping and return your Photoshop version.';
}

export interface InstallOptions {
  /** Use the absolute path to the current binary instead of `npx -y editmamei`. */
  dev?: boolean;
  /** Override the dev binary path. Test-only; defaults to `process.argv[1]`. */
  devBinaryPath?: string;
  /**
   * Register this absolute path as the engine command (`{ command, args: [] }`) instead of
   * `npx -y editmamei`. Used by Editmamei Desktop to point clients at its launcher.
   */
  entryCommand?: string;
  /**
   * With `entryCommand`: give each app's entry the args `--client <id>`, so the program it runs (Desktop's shim on macOS
   * and Linux) knows which app it runs for.
   */
  entryClientArg?: boolean;
  /** Limit the run to these clients (ids: claude-desktop, claude-code, cursor, codex). */
  clients?: string[];
  /** Install Editmamei Desktop (download, verify, install, open its setup screen). */
  desktop?: boolean;
  /** Register the engine only, without offering Editmamei Desktop. */
  engineOnly?: boolean;
  /** Confirms a non-interactive `--desktop` run (it downloads and runs an installer). */
  yes?: boolean;
  /** Whether Editmamei Desktop is installed. Test seam; defaults to the installed-app check. */
  desktopInstalled?: boolean;
  /** Whether a real Desktop installer feed exists. Test seam; defaults to the environment. */
  desktopFeedConfigured?: boolean;
  /** Whether a Desktop build exists for this machine. Test seam; defaults to the platform check. */
  desktopPlatformSupported?: boolean;
  /** This Mac's Darwin version (os.release()), or undefined off a Mac. Test seam; defaults to this machine. */
  macosRelease?: string;
  /** Whether the app could open a window here (false on Linux without a display). Test seam. */
  desktopScreenAvailable?: boolean;
  /** Whether stdin/stdout are a terminal. Test seam; defaults to the real TTY state. */
  interactive?: boolean;
  /** Asks the install question. Test seam; defaults to a readline prompt. */
  prompt?: (defaultChoice: InstallChoice) => Promise<InstallChoice>;
  /** Runs the Desktop route. Test seam; defaults to the installer module, loaded on demand. */
  installDesktop?: () => Promise<unknown>;
  /** Override `~/.editmamei` for the saved choice. Test seam. */
  settingsDir?: string;
  /**
   * Optional absolute path to the Photoshop binary. Baked into the
   * `env: { PHOTOSHOP_PATH }` of the MCP server entry across all three
   * clients. Use when Photoshop is installed somewhere the auto-detector
   * can't find (custom drive letter, side-by-side installs, etc.).
   */
  photoshopPath?: string;
  /** stdout sink. Test-only; defaults to `process.stdout.write`. */
  stdout?: (s: string) => void;
  /** Per-client config-path overrides. Test-only. */
  claudeDesktopConfigPath?: string;
  cursorConfigPath?: string;
  codexConfigPath?: string;
  /** Skip a specific client (test seam — never set by the CLI). */
  skipClaudeDesktop?: boolean;
  skipCursor?: boolean;
  skipClaudeCode?: boolean;
  skipCodex?: boolean;
  /**
   * Skip the editmamei skill bundle copy. Headless / CI installs that
   * don't need the claude.ai-side skill should pass `--skip-skill`.
   */
  skipSkill?: boolean;
  /**
   * Override the location of the bundled skill zip. Test seam.
   * Defaults to `<dist>/skills/editmamei-skill.zip` resolved from the
   * compiled location of this module.
   */
  skillBundleSourcePath?: string;
  /**
   * Override the Downloads-directory destination. Test seam.
   */
  skillBundleDestDir?: string;
}

// Re-export so existing callers / tests of these types keep working.
export type { McpServerEntry } from './clients/types.js';

export const CLIENT_IDS = ['claude-desktop', 'claude-code', 'cursor', 'codex'] as const;
type ClientId = (typeof CLIENT_IDS)[number];

/** Normalize and validate a `--clients` list. Throws on an unknown id. */
export function parseClientIds(raw: string[]): Set<ClientId> {
  const ids = new Set<ClientId>();
  for (const item of raw) {
    const id = item.trim().toLowerCase().replace(/_/g, '-');
    if (id === '') continue;
    if (!(CLIENT_IDS as readonly string[]).includes(id)) {
      throw new Error(`unknown client "${item}" (expected: ${CLIENT_IDS.join(', ')})`);
    }
    ids.add(id as ClientId);
  }
  return ids;
}

/** True when any client already has an `editmamei` entry. */
async function hasExistingEngineInstall(opts: InstallOptions): Promise<boolean> {
  const results = [];
  if (!opts.skipClaudeDesktop) {
    results.push(await statusClaudeDesktop({ configPath: opts.claudeDesktopConfigPath }));
  }
  if (!opts.skipCursor) results.push(await statusCursor({ configPath: opts.cursorConfigPath }));
  if (!opts.skipClaudeCode) results.push(await statusClaudeCode({}));
  if (!opts.skipCodex) results.push(await statusCodex({ configPath: opts.codexConfigPath }));
  return results.some((r) => r.status === 'registered');
}

async function askInstallChoice(defaultChoice: InstallChoice): Promise<InstallChoice> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const def = defaultChoice === 'desktop' ? '1' : '2';
    const answer = (
      await rl.question(
        `How do you want to use Editmamei?\n` +
          `  1) Editmamei Desktop (recommended)\n` +
          `  2) Engine only\n` +
          `Choose 1 or 2 [${def}]: `
      )
    )
      .trim()
      .toLowerCase();
    if (answer === '') return defaultChoice;
    if (answer === '1' || answer.startsWith('d')) return 'desktop';
    if (answer === '2' || answer.startsWith('e')) return 'engine';
    return defaultChoice;
  } finally {
    rl.close();
  }
}

function recordChoice(choice: InstallChoice, opts: InstallOptions): void {
  try {
    const { settings, degraded } = loadSettings({ dir: opts.settingsDir });
    if (degraded) return;
    settings.install = { ...settings.install, choice };
    saveSettings(settings, { dir: opts.settingsDir });
  } catch (err) {
    logger.warn(`could not save the install choice: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * The install fork: Editmamei Desktop or the engine alone. Returns the route to run, or
 * 'handled' when the run is already complete.
 */
async function resolveRoute(
  opts: InstallOptions,
  out: (s: string) => void
): Promise<'desktop' | 'engine' | 'handled'> {
  if (opts.desktop && opts.engineOnly) {
    throw new Error('--desktop and --engine-only cannot be combined');
  }
  const interactive = opts.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (opts.desktop) {
    // Downloading and running an installer needs a person: a terminal, or an explicit --yes.
    if (!interactive && !opts.yes) {
      throw new Error(
        'Installing Editmamei Desktop downloads and runs an installer. Run this in a terminal, or add --yes to confirm.'
      );
    }
    return 'desktop';
  }
  if (opts.engineOnly) {
    recordChoice('engine', opts);
    return 'engine';
  }
  // Explicit engine-shaped requests (the desktop app's own calls, local dev builds) skip the fork.
  if (opts.entryCommand !== undefined || opts.dev) return 'engine';

  const macTooOld = macosTooOldForDesktop(
    'macosRelease' in opts ? opts.macosRelease : macosRelease()
  );
  const feedReady =
    (opts.desktopFeedConfigured ?? desktopFeedConfigured()) &&
    (opts.desktopPlatformSupported ?? desktopPlatformKey() !== null) &&
    !macTooOld;
  const hasScreen = opts.desktopScreenAvailable ?? desktopHasScreen();
  const saved = loadSettings({ dir: opts.settingsDir }).settings.install?.choice;
  // Once installed, Desktop owns the apps' setup: a plain run, with or without a terminal, leaves it alone.
  if (saved !== 'engine' && (opts.desktopInstalled ?? isDesktopInstalled())) {
    out(
      `Editmamei Desktop is installed and manages this setup. Open it to change which apps use ` +
        `Editmamei (or run with --engine-only to register the engine directly).\n`
    );
    return 'handled';
  }
  if (!interactive) {
    if (feedReady && hasScreen) {
      out(
        `Editmamei Desktop is also available. To install it, the user can run ` +
          `\`npx -y editmamei install --desktop\` in a terminal (or --engine-only to skip this note).\n\n`
      );
    }
    return 'engine';
  }
  if (macTooOld) {
    out(`Editmamei Desktop needs macOS ${DESKTOP_MIN_MACOS} or later; registering the engine.\n\n`);
    return 'engine';
  }
  if (!feedReady) {
    out(`Editmamei Desktop is not available for this machine yet; registering the engine.\n\n`);
    return 'engine';
  }

  if (saved === 'engine') return 'engine';
  if (!hasScreen) {
    out(
      `Editmamei Desktop needs a screen, and this session has none (no DISPLAY or WAYLAND_DISPLAY); ` +
        `registering the engine. To install the app anyway, run with --desktop.\n\n`
    );
    return 'engine';
  }
  if (saved === 'desktop') return 'desktop';

  const defaultChoice: InstallChoice = (await hasExistingEngineInstall(opts))
    ? 'engine'
    : 'desktop';
  const choice = await (opts.prompt ?? askInstallChoice)(defaultChoice);
  // The Desktop choice is saved only once its install has worked (see runInstall).
  if (choice === 'engine') recordChoice(choice, opts);
  return choice;
}

async function runDesktopRoute(opts: InstallOptions): Promise<void> {
  if (opts.installDesktop) {
    await opts.installDesktop();
    return;
  }
  // Loaded on demand so the server path never imports the installer (see the design-rule test).
  const { installDesktop } = await import('../desktop/installer.js');
  await installDesktop({ out: opts.stdout, interactive: opts.interactive });
}

/** Throws on hard failure; the router translates throws into exit 1. */
export async function runInstall(opts: InstallOptions = {}): Promise<void> {
  const out = opts.stdout ?? ((s) => process.stdout.write(s));
  const only = opts.clients && opts.clients.length > 0 ? parseClientIds(opts.clients) : null;
  if (only) {
    opts = {
      ...opts,
      skipClaudeDesktop: opts.skipClaudeDesktop || !only.has('claude-desktop'),
      skipClaudeCode: opts.skipClaudeCode || !only.has('claude-code'),
      skipCursor: opts.skipCursor || !only.has('cursor'),
      skipCodex: opts.skipCodex || !only.has('codex'),
    };
  }

  const route = await resolveRoute(opts, out);
  if (route === 'handled') return;
  if (route === 'desktop') {
    try {
      await runDesktopRoute(opts);
      recordChoice('desktop', opts);
      return;
    } catch (err) {
      // --desktop is an explicit request: fail loudly. A default choice must never leave a new user with nothing.
      if (opts.desktop) throw err;
      out(
        `Editmamei Desktop could not be installed: ${err instanceof Error ? err.message : String(err)}
` +
          `Registering the engine instead. You can try Desktop again later with \`npx -y editmamei install --desktop\`.

`
      );
    }
  }

  const entry = buildEntry(opts);

  // Pointing apps at Editmamei Desktop's launcher: save what they had, so `restore` can put it back.
  if (opts.entryCommand !== undefined) {
    const chosen: RestoreClient[] = [];
    if (!opts.skipClaudeDesktop) chosen.push('claude-desktop');
    if (!opts.skipCursor) chosen.push('cursor');
    if (!opts.skipClaudeCode) chosen.push('claude-code');
    if (!opts.skipCodex) chosen.push('codex');
    try {
      await recordPreviousEntries(
        chosen,
        entry.command,
        clientDeps({
          claudeDesktopConfigPath: opts.claudeDesktopConfigPath,
          cursorConfigPath: opts.cursorConfigPath,
          codexConfigPath: opts.codexConfigPath,
        }),
        opts.settingsDir
      );
    } catch (err) {
      logger.warn(
        `could not save the earlier setup: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  out(`Installing Editmamei MCP server\n`);
  out(`  Command form: ${entry.command} ${(entry.args ?? []).join(' ')}\n`);
  if (entry.env && Object.keys(entry.env).length > 0) {
    for (const [k, v] of Object.entries(entry.env)) {
      out(`  env: ${k}=${v}\n`);
    }
  }
  out(`\n`);

  const results: InstallResult[] = [];
  // Each app's own entry: the same one for all, unless the program needs to know which app runs it.
  const entryFor = (client: RestoreClient): McpServerEntry =>
    opts.entryCommand !== undefined && opts.entryClientArg
      ? { ...entry, args: [...(entry.args ?? []), ...clientArgs(client)] }
      : entry;

  const cdOpts: InstallClientOptions = { out };
  if (opts.claudeDesktopConfigPath !== undefined) cdOpts.configPath = opts.claudeDesktopConfigPath;
  if (!opts.skipClaudeDesktop)
    results.push(await installClaudeDesktop(entryFor('claude-desktop'), cdOpts));

  const cursorOpts: InstallClientOptions = { out };
  if (opts.cursorConfigPath !== undefined) cursorOpts.configPath = opts.cursorConfigPath;
  if (!opts.skipCursor) results.push(await installCursor(entryFor('cursor'), cursorOpts));

  const ccOpts: ClientOptions = { out };
  if (!opts.skipClaudeCode) results.push(await installClaudeCode(entryFor('claude-code'), ccOpts));

  const codexOpts: InstallClientOptions = { out };
  if (opts.codexConfigPath !== undefined) codexOpts.configPath = opts.codexConfigPath;
  if (!opts.skipCodex) results.push(await installCodex(entryFor('codex'), codexOpts));

  let touched = 0;
  let failed = 0;
  for (const r of results) {
    out(renderInstallLine(r));
    if (r.status === 'created' || r.status === 'updated') touched++;
    if (r.status === 'failed') failed++;
  }

  if (failed === results.length) {
    // Everything failed — surface as a hard error so the shell pipeline sees it.
    throw new Error('all MCP clients failed to register');
  }

  let skillResult: SkillCopyResult | null = null;
  if (!opts.skipSkill) {
    skillResult = copySkillBundle({
      out,
      sourcePathOverride: opts.skillBundleSourcePath,
      destDirOverride: opts.skillBundleDestDir,
    });
  }

  out(`\nNext steps:\n`);
  if (touched === 0) {
    out(`  1. No MCP client changes were needed; existing registrations already match.\n`);
  } else {
    out(`  1. Restart your AI client(s) so they pick up the new MCP server entry.\n`);
  }
  if (skillResult?.status === 'copied') {
    out(`  2. Upload the editmamei skill to your Claude account:\n`);
    out(`       - Open https://claude.ai/settings (Settings > Skills)\n`);
    out(`       - Click Add, then "Upload skill"\n`);
    out(`       - Choose the file at ${skillResult.destPath}\n`);
    out(`     The skill auto-loads in any photo-editing conversation. It's a one-time upload.\n`);
    out(`  3. ${askConnectedLine()}\n`);
  } else {
    out(`  2. ${askConnectedLine()}\n`);
  }

  if (failed > 0) {
    out(`\n  ${failed} client(s) failed — see lines above. Other clients were registered.\n`);
  }

  logger.info(
    `Install pass complete: ${touched} touched, ${failed} failed, skill=${skillResult?.status ?? 'skipped'}`
  );
}

interface SkillCopyResult {
  status: 'copied' | 'missing-source' | 'failed' | 'skipped';
  destPath?: string;
  reason?: string;
}

interface SkillCopyOptions {
  out: (s: string) => void;
  sourcePathOverride?: string;
  destDirOverride?: string;
}

/**
 * Copies the bundled editmamei-skill.zip from <package>/dist/skills/
 * into the user's Downloads folder so they can hand-upload it to
 * claude.ai > Settings > Skills.
 *
 * Soft-fails by design — a missing zip or unwritable Downloads folder
 * should NOT block MCP server registration (which succeeded by the
 * time we get here). The status is printed inline and reflected in
 * the Next steps block; the install as a whole still completes.
 */
function copySkillBundle(opts: SkillCopyOptions): SkillCopyResult {
  // Resolve the bundled zip path. In a production install via npm, this
  // module compiles to <pkg>/dist/cli/install.js and the zip ships at
  // <pkg>/dist/skills/editmamei-skill.zip — i.e. one level up from
  // __dirname.
  const sourcePath =
    opts.sourcePathOverride ??
    join(dirname(fileURLToPath(import.meta.url)), '..', 'skills', 'editmamei-skill.zip');

  if (!existsSync(sourcePath)) {
    opts.out(`\nSetting up Claude skill\n`);
    opts.out(`  - skill bundle missing at ${sourcePath}; skipping upload step\n`);
    opts.out(`    (Rebuild with \`npm run build\` to regenerate it.)\n`);
    return { status: 'missing-source', reason: 'bundle not found at expected path' };
  }

  const destDir = opts.destDirOverride ?? detectDownloadsDir().path;
  const destPath = join(destDir, 'editmamei-skill.zip');

  try {
    if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true });
    copyFileSync(sourcePath, destPath);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    opts.out(`\nSetting up Claude skill\n`);
    opts.out(`  - failed to copy skill bundle to ${destPath}: ${msg}\n`);
    opts.out(
      `    (The MCP server install succeeded; you can copy the bundle manually from ${sourcePath}.)\n`
    );
    return { status: 'failed', reason: msg };
  }

  opts.out(`\nSetting up Claude skill\n`);
  opts.out(`  ✓ editmamei skill bundle copied to: ${destPath}\n`);
  return { status: 'copied', destPath };
}

function renderInstallLine(r: InstallResult): string {
  const head = (mark: string, body: string) => `  ${mark} ${r.client}: ${body}\n`;
  let line = '';
  switch (r.status) {
    case 'created':
      line = head('✓', `registered  (${r.configPath ?? 'via CLI'})`);
      break;
    case 'updated':
      line = head('✓', `updated     (${r.configPath ?? 'via CLI'})`);
      break;
    case 'unchanged':
      line = head('=', `already registered with the same configuration`);
      break;
    case 'skipped':
      line = head('-', `skipped — ${r.detail ?? 'client not detected'}`);
      break;
    case 'failed': {
      const err = r.error ? ` (${r.error})` : '';
      line = `  ✗ ${r.client}: ${r.detail ?? 'failed'}${err}\n`;
      break;
    }
  }
  if (r.backup) {
    line += r.backup.preserved
      ? `      Pre-existing backup preserved at ${r.backup.path}\n`
      : `      Backed up prior config → ${r.backup.path}\n`;
  }
  return line;
}

export function buildEntry(opts: {
  dev?: boolean;
  devBinaryPath?: string;
  photoshopPath?: string;
  entryCommand?: string;
}): McpServerEntry {
  let entry: McpServerEntry;
  if (opts.entryCommand !== undefined) {
    if (!isAbsolute(opts.entryCommand)) {
      throw new Error('--entry-command requires an absolute path.');
    }
    entry = { command: opts.entryCommand, args: [] };
  } else if (opts.dev) {
    const raw = opts.devBinaryPath ?? process.argv[1];
    if (!raw) {
      throw new Error('--dev requires a binary path. Could not derive one from process.argv[1].');
    }
    entry = { command: 'node', args: [pathResolve(raw)] };
  } else {
    entry = { command: 'npx', args: ['-y', 'editmamei'] };
  }

  if (opts.photoshopPath) {
    // Resolve any relative segments so the env var is a stable absolute
    // path. The MCP client reads this at server-spawn time; it should not
    // depend on the cwd the user happened to be in when running install.
    entry.env = { PHOTOSHOP_PATH: pathResolve(opts.photoshopPath) };
  }

  return entry;
}

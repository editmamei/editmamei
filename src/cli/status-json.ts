/**
 * `editmamei status --json` — the machine-readable install report the desktop app reads.
 *
 * Read-only and offline: client configs, the Claude Desktop extension state, the cached
 * license verdict (never the key), installed module metadata (never the content key), and
 * editor detection. Every field is best-effort; one failing probe never fails the report.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VERSION } from '../version.js';
import { EDITION } from '../edition.js';
import { resolveInstallChannel } from '../install-channel.js';
import { loadSettings, settingsDir, type Settings } from '../core/settings.js';
import { readLicense } from '../license/store.js';
import { installedPath, legacyModuleDir } from '../delivery/store.js';
import { KERNEL_ABI } from '../kernel/host-api.js';
import { evaluateEntitlement } from '../license/entitlement.js';
import { configuredGimpPath } from '../backends/detect-editors.js';
import { detectGimp } from '../backends/gimp/detect.js';
import { photoCraftConfigFromEnv } from '../backends/photocraft/backend.js';
import { findPhotoCraftCli } from '../backends/photocraft/detect.js';
import { WindowsDetector } from '../platform/windows-detector.js';
import { MacOSDetector } from '../platform/macos-detector.js';
import { desktopLauncherPath, isDesktopInstalled } from '../desktop/state.js';
import { getClaudeDesktopConfigPath } from './paths.js';
import { statusClaudeDesktop } from './clients/claude-desktop.js';
import { statusCursor } from './clients/cursor.js';
import { statusClaudeCode } from './clients/claude-code.js';
import { statusCodex } from './clients/codex.js';
import type { ClientOptions, InstallClientOptions, StatusResult } from './clients/types.js';

/** How a client's `editmamei` entry launches the engine. */
export type EntryState = 'none' | 'npx' | 'node-path' | 'desktop-launcher' | 'other';

/** The Claude Desktop `.mcpb` extension id Editmamei ships as. */
export const MCPB_EXTENSION_ID = 'local.mcpb.editmamei.editmamei';

/** Classify the command line a client registered for Editmamei. */
export function classifyEntryCommand(command: string | undefined | null): EntryState {
  const c = (command ?? '').trim();
  if (c === '') return 'none';
  // Desktop's launcher, or the shim that runs it on macOS and Linux.
  if (/(^|[\\/"'\s])editmamei-(desktop-)?engine(\.exe)?(["'\s]|$)/i.test(c)) {
    return 'desktop-launcher';
  }
  const first = c
    .replace(/^["']/, '')
    .split(/["'\s]/)[0]
    .toLowerCase();
  const base = first.split(/[\\/]/).pop() ?? first;
  if (/^npx(\.cmd)?$/.test(base)) return 'npx';
  if (/^node(\.exe)?$/.test(base)) return 'node-path';
  return 'other';
}

export interface ClientReport {
  id: 'claude_desktop' | 'claude_code' | 'cursor' | 'codex';
  name: string;
  /** Whether the client itself looks installed. */
  detected: boolean;
  registered: boolean;
  entry: EntryState;
  command?: string;
  configPath?: string;
  detail?: string;
  /** The client's state could not be read (its CLI failed or timed out). */
  error?: boolean;
}

export interface ExtensionReport {
  id: string;
  present: boolean;
  enabled: boolean;
  settingsPath: string | null;
}

export interface StatusReport {
  version: string;
  /** The build's edition. Only a development build reads 'dev' (it shows tools still being built). */
  edition: 'dev' | 'community' | 'pro';
  channel: string;
  settings: { install_choice: string | null; desktop_offer: boolean };
  desktop: { installed: boolean; launcher_path: string | null };
  clients: ClientReport[];
  claude_desktop_extension: ExtensionReport;
  license: {
    activated: boolean;
    display_key?: string;
    status?: string;
    expires_at?: string | null;
    last_validated_at?: string;
    entitled: boolean;
    reason: string;
  };
  modules: Array<{ sku: string; version: string; installed_at?: string }>;
  editors: {
    photoshop: { found: boolean; version?: string; path?: string };
    gimp: { found: boolean; path?: string };
    photocraft: { found: boolean; path?: string };
  };
}

export interface StatusReportOptions {
  claudeDesktopConfigPath?: string;
  cursorConfigPath?: string;
  codexConfigPath?: string;
  skipClaudeDesktop?: boolean;
  skipCursor?: boolean;
  skipClaudeCode?: boolean;
  skipCodex?: boolean;
  /** Override `~/.editmamei` (tests). */
  dir?: string;
  /** Override the Claude Desktop data folder (`%APPDATA%\Claude`), for the extension state. */
  claudeDataDir?: string;
  skipEditors?: boolean;
}

function toClientReport(id: ClientReport['id'], r: StatusResult): ClientReport {
  const registered = r.status === 'registered';
  const entry = registered ? classifyEntryCommand(r.command ?? 'unknown') : 'none';
  return {
    id,
    name: r.client,
    detected: r.status !== 'not-detected',
    registered,
    entry: registered && entry === 'none' ? 'other' : entry,
    ...(r.command ? { command: r.command } : {}),
    ...(r.configPath ? { configPath: r.configPath } : {}),
    ...(r.detail || r.error ? { detail: r.detail ?? r.error } : {}),
    ...(r.status === 'error' ? { error: true } : {}),
  };
}

function claudeDataDir(override?: string): string {
  if (override) return override;
  return join(getClaudeDesktopConfigPath(), '..');
}

/** Read the Claude Desktop `.mcpb` extension state for Editmamei. Never throws. */
export function readExtensionState(dataDir: string): ExtensionReport {
  const settingsPath = join(dataDir, 'Claude Extensions Settings', `${MCPB_EXTENSION_ID}.json`);
  let present: boolean;
  try {
    const raw = JSON.parse(
      readFileSync(join(dataDir, 'extensions-installations.json'), 'utf8')
    ) as {
      extensions?: Record<string, unknown>;
    };
    present = Boolean(raw.extensions && MCPB_EXTENSION_ID in raw.extensions);
  } catch {
    present = false;
  }
  let enabled = false;
  if (present) {
    try {
      const s = JSON.parse(readFileSync(settingsPath, 'utf8')) as { isEnabled?: unknown };
      enabled = s.isEnabled === true;
    } catch {
      enabled = false;
    }
  }
  return { id: MCPB_EXTENSION_ID, present, enabled, settingsPath: present ? settingsPath : null };
}

/**
 * The modules this host runs: its own ABI slot, else an earlier host's install of the same ABI
 * (which the next boot adopts). An install of another ABI belongs to another host and is not listed.
 */
function readModules(dir: string): StatusReport['modules'] {
  const out: StatusReport['modules'] = [];
  for (const sku of ['pro']) {
    const slot = installedPath(sku, { dir });
    const legacy = join(legacyModuleDir(sku, { dir }), 'installed.json');
    const file = existsSync(slot) ? slot : legacy;
    if (!existsSync(file)) continue;
    try {
      const m = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      if (typeof m.version !== 'string') continue;
      if (file === legacy && m.abi !== KERNEL_ABI) continue;
      out.push({
        sku: typeof m.sku === 'string' ? m.sku : sku,
        version: m.version,
        ...(typeof m.installed_at === 'string' ? { installed_at: m.installed_at } : {}),
      });
    } catch {
      /* unreadable metadata reads as not installed */
    }
  }
  return out;
}

async function detectEditorsReport(settings: Settings): Promise<StatusReport['editors']> {
  const photoshop: StatusReport['editors']['photoshop'] = { found: false };
  try {
    const detector = process.platform === 'darwin' ? new MacOSDetector() : new WindowsDetector();
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const info = await detector.detect();
      photoshop.found = true;
      photoshop.version = info.version;
      photoshop.path = info.path;
    }
  } catch {
    /* not found */
  }
  const gimp: StatusReport['editors']['gimp'] = { found: false };
  try {
    // The one the engine would run, so a GIMP the person pointed Editmamei to is found here too.
    const install = await detectGimp({
      env: { ...process.env, EDITMAMEI_GIMP_PATH: configuredGimpPath(settings) },
    });
    if (install) {
      gimp.found = true;
      gimp.path = install.path;
    }
  } catch {
    /* not found */
  }
  const photocraft: StatusReport['editors']['photocraft'] = { found: false };
  try {
    // Switched off, the engine leaves it out, so it counts as not there.
    const cli = photoCraftConfigFromEnv() && findPhotoCraftCli();
    if (cli) {
      photocraft.found = true;
      photocraft.path = cli.command;
    }
  } catch {
    /* not found */
  }
  return { photoshop, gimp, photocraft };
}

export async function buildStatusReport(opts: StatusReportOptions = {}): Promise<StatusReport> {
  const clients: ClientReport[] = [];

  const cdOpts: InstallClientOptions = {};
  if (opts.claudeDesktopConfigPath !== undefined) cdOpts.configPath = opts.claudeDesktopConfigPath;
  if (!opts.skipClaudeDesktop) {
    clients.push(toClientReport('claude_desktop', await statusClaudeDesktop(cdOpts)));
  }

  const ccOpts: ClientOptions = {};
  if (!opts.skipClaudeCode) {
    clients.push(toClientReport('claude_code', await statusClaudeCode(ccOpts)));
  }

  const cursorOpts: InstallClientOptions = {};
  if (opts.cursorConfigPath !== undefined) cursorOpts.configPath = opts.cursorConfigPath;
  if (!opts.skipCursor) clients.push(toClientReport('cursor', await statusCursor(cursorOpts)));

  const codexOpts: InstallClientOptions = {};
  if (opts.codexConfigPath !== undefined) codexOpts.configPath = opts.codexConfigPath;
  if (!opts.skipCodex) clients.push(toClientReport('codex', await statusCodex(codexOpts)));

  const { settings } = loadSettings({ dir: opts.dir });
  const rec = readLicense({ dir: opts.dir });
  const ent = evaluateEntitlement(rec, Date.now());

  return {
    version: VERSION,
    edition: EDITION,
    channel: resolveInstallChannel(),
    settings: {
      install_choice: settings.install?.choice ?? null,
      desktop_offer: settings.desktop_offer !== false,
    },
    desktop: { installed: isDesktopInstalled(), launcher_path: desktopLauncherPath() },
    clients,
    claude_desktop_extension: readExtensionState(claudeDataDir(opts.claudeDataDir)),
    license: rec
      ? {
          activated: true,
          display_key: rec.display_key,
          status: rec.status,
          expires_at: rec.expires_at,
          last_validated_at: rec.last_validated_at,
          entitled: ent.entitled,
          reason: ent.reason,
        }
      : { activated: false, entitled: false, reason: ent.reason },
    modules: readModules(settingsDir({ dir: opts.dir })),
    editors: opts.skipEditors
      ? { photoshop: { found: false }, gimp: { found: false }, photocraft: { found: false } }
      : await detectEditorsReport(settings),
  };
}

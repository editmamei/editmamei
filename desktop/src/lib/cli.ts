// Typed wrappers over the app's Rust commands, each of which runs one fixed engine CLI operation.
import { errorCode } from './errors';
import { invoke } from '@tauri-apps/api/core';

export interface CliOutput {
  code: number;
  stdout: string;
  stderr: string;
}

// The report shapes are the engine's own, so a change there is a type error here.
import type { ClientReport, EntryState, StatusReport } from '../../../src/cli/status-json';
import type { TeamSettings } from '../../../src/core/team-settings';
export type { ClientReport, EntryState, StatusReport };

export interface LicenseReport {
  activated: boolean;
  display_key?: string;
  status?: string;
  expires_at?: string | null;
  last_validated_at?: string;
  entitled: boolean;
  reason: string;
  offline?: boolean;
  /** The license server answered that it does not accept this key any more, so being online will not help. */
  refused?: boolean;
}

export interface SettingsFile {
  telemetry: { usage: boolean; diagnostics: boolean; features?: boolean };
  privacy: { send_previews_to_llm: boolean };
  update_check: boolean;
  /** Offline mode: the engine keeps usage statistics, diagnostics and the update check off while it is on. */
  offline?: boolean;
  desktop_offer?: boolean;
  editor: 'auto' | 'photoshop' | 'gimp' | 'photocraft';
  /** Which loaded editor a verb call goes to (Engine 2). Absent reads as 'auto'. */
  default_editor?: 'photoshop' | 'gimp' | 'photocraft';
  /** What the person set for their team. Absent on an engine that has no such settings. */
  team?: TeamSettings;
}

/** The default editor as the app sets it: 'auto' removes the setting. */
export type DefaultEditorSetting = 'auto' | 'photoshop' | 'gimp' | 'photocraft';

export const launcherPath = () => invoke<string>('launcher_path');

/**
 * Already pointing at this app's launcher (a launcher entry at another path is stale). On Mac and Linux the
 * status `command` carries the client args (`<launcher> --client cursor`), so that form counts too.
 * Windows paths compare case-insensitively; elsewhere the match is exact.
 */
export const isCurrentClient = (c: ClientReport, launcher: string): boolean => {
  if (c.entry !== 'desktop-launcher') return false;
  const win = /^([A-Za-z]:[\\/]|\\\\)/.test(launcher.trim());
  const norm = (v: string) => (win ? v.trim().toLowerCase() : v.trim());
  const command = norm(c.command ?? '');
  const base = norm(launcher);
  return command === base || command.startsWith(base + ' --client ');
};

/** Parse the JSON a CLI command printed, or throw with what it said on stderr. */
export function parseJsonOutput<T>(out: CliOutput): T {
  if (out.code !== 0) {
    throw new Error(out.stderr.trim() || `engine exited with code ${out.code}`);
  }
  try {
    return JSON.parse(out.stdout) as T;
  } catch {
    throw new Error('the engine did not return JSON: ' + out.stdout.slice(0, 200));
  }
}

export async function getStatus(): Promise<StatusReport> {
  return parseJsonOutput<StatusReport>(await invoke<CliOutput>('status_json'));
}

/** Opens a photo of this computer in the editor's own window. Throws a sentence when it did not. */
export const openInWindow = (path: string, editor: 'gimp' | 'photocraft') => invoke<void>('open_in_window', { path, editor });

export async function getLicense(): Promise<LicenseReport> {
  return parseJsonOutput<LicenseReport>(await invoke<CliOutput>('license_json'));
}

export async function getSettings(): Promise<SettingsFile> {
  return parseJsonOutput<SettingsFile>(await invoke<CliOutput>('config_list'));
}

/** Whether `~/.editmamei/settings.json` exists but cannot be read (the engine then runs with every optional setting off). */
export const settingsUnreadable = () => invoke<boolean>('settings_unreadable');
/** Sets the unreadable settings file aside and has the engine write fresh defaults. */
export const resetSettings = () => invoke<void>('reset_settings');

let lastSave: Promise<unknown> = Promise.resolve();

/**
 * Toggles are booleans, the editors and most of the team's settings one of a few words; Rust refuses any other key or value.
 * One save at a time: each is a process that reads and rewrites the whole settings file, and two at once would lose one.
 */
export function setConfig(key: string, value: boolean | string): Promise<void> {
  const save = lastSave.then(async () => {
    const out = await invoke<CliOutput>('config_set', { key, value });
    if (out.code !== 0) throw new Error(out.stderr.trim() || `config set ${key} failed`);
  });
  lastSave = save.catch(() => undefined);
  return save;
}

/** Points the given AI apps at this app's launcher (Rust computes the launcher path). */
export const useDesktop = (clientIds: ClientReport['id'][]) =>
  invoke<CliOutput>('use_desktop', { clientIds });
/** Gives every AI app that uses this app back its earlier setup (the engine's `restore`); Rust names the launcher. */
export const stopUsingDesktop = () => invoke<CliOutput>('stop_using_desktop');
/**
 * How an `install` run went. The CLI exits 0 when at least one client was registered, and prints one
 * failure line (starting with a cross) per client it could not change, so a partial run is told apart here.
 */
export function installOutcome(out: CliOutput): 'ok' | 'partial' | 'failed' {
  if (out.code !== 0) return 'failed';
  return /^\s*\u2717/m.test(out.stdout + '\n' + out.stderr) ? 'partial' : 'ok';
}
export const repair = () => invoke<CliOutput>('repair');
/** The longest a license key can be (Rust refuses more). */
export const LICENSE_KEY_MAX = 200;
/** Whether text has the shape of a license key, as Rust checks it: letters, digits, dashes and underscores, never starting with a dash. */
export const isLicenseKeyShape = (key: string): boolean =>
  key.length > 0 && key.length <= LICENSE_KEY_MAX && /^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(key);
export const activateLicense = (key: string) => invoke<CliOutput>('activate', { key });
export const deactivateLicense = () => invoke<CliOutput>('deactivate');

export const entryLabels: Record<EntryState, string> = {
  none: 'Not set up',
  npx: 'Set up on its own; this app does not update it',
  'node-path': 'Set up on its own; this app does not update it',
  'desktop-launcher': 'Using Editmamei Desktop',
  other: 'Set up by hand'
};

/** Rust refuses with the code `claude_running` while Claude Desktop is open. */
export function isClaudeRunningError(e: unknown): boolean {
  return errorCode(e) === 'claude_running';
}

export const setExtensionEnabled = (enabled: boolean) =>
  invoke<void>('set_extension_enabled', { enabled });
export const claudeDesktopRunning = () => invoke<boolean>('claude_desktop_running');
/** Opens the pricing page in the browser. Rust holds the address; the window sends none. */
export const openUpgradePage = () => invoke<void>('open_upgrade_page');
/** Opens editmamei.com in the browser. Rust holds the address; the window sends none. */
export const openWebsite = () => invoke<void>('open_website');
/** Opens GIMP's download page (Flathub on Linux); the address is fixed in Rust. */
export const openGimpDownload = () => invoke<void>('open_gimp_download');
/** Opens the web chat in the browser; the address is fixed in Rust. */
export const openWebChat = () => invoke<void>('open_web_chat');
export const startupArgs = () => invoke<string[]>('startup_args');

export interface UpdateInfo {
  current: string;
  version: string;
  notes: string | null;
  date: string | null;
}
/** Whether the app looks for a new version when it opens, and what it does about it now. */
export interface UpdateSettings {
  on: boolean;
  /** 'ask': an install from before the check existed has not answered yet. */
  launch: 'check' | 'ask' | 'quiet';
  /** Why there is no check whatever `on` says. */
  blocked: 'offline' | 'unreadable' | 'nix' | null;
}
export const updateSettings = () => invoke<UpdateSettings>('update_settings');
export const updateSettingsSet = (on: boolean) => invoke<UpdateSettings>('update_settings_set', { on });
export const updateCheck = () => invoke<UpdateInfo | null>('update_check');
/** The check when the app opens: null when there is no update, the setting is off, or the check failed. */
export const updateCheckAtLaunch = () => invoke<UpdateInfo | null>('update_check_at_launch');
export const updateInstall = () => invoke<void>('update_install');

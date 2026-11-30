// Typed wrappers over the app's Rust commands, each of which runs one fixed engine CLI operation.
import { invoke } from '@tauri-apps/api/core';

export interface CliOutput {
  code: number;
  stdout: string;
  stderr: string;
}

export type EntryState = 'none' | 'npx' | 'node-path' | 'desktop-launcher' | 'other';

export interface ClientReport {
  id: 'claude_desktop' | 'claude_code' | 'cursor' | 'codex';
  name: string;
  detected: boolean;
  registered: boolean;
  entry: EntryState;
  command?: string;
  configPath?: string;
  detail?: string;
  error?: boolean;
}

export interface LicenseReport {
  activated: boolean;
  display_key?: string;
  status?: string;
  expires_at?: string | null;
  last_validated_at?: string;
  entitled: boolean;
  reason: string;
  offline?: boolean;
}

export interface StatusReport {
  version: string;
  channel: string;
  settings: { install_choice: string | null; desktop_offer: boolean };
  desktop: { installed: boolean; launcher_path: string | null };
  clients: ClientReport[];
  claude_desktop_extension: {
    id: string;
    present: boolean;
    enabled: boolean;
    settingsPath: string | null;
  };
  license: LicenseReport;
  modules: { sku: string; version: string; installed_at?: string }[];
  editors: {
    photoshop: { found: boolean; version?: string; path?: string };
    gimp: { found: boolean; path?: string };
  };
}

export interface SettingsFile {
  telemetry: { usage: boolean; diagnostics: boolean };
  privacy: { send_previews_to_llm: boolean };
  update_check: boolean;
  desktop_offer?: boolean;
  editor: 'auto' | 'photoshop' | 'gimp';
}

export const launcherPath = () => invoke<string>('launcher_path');

/** Already pointing at this app's launcher (a launcher entry at another path is stale). */
export const isCurrentClient = (c: ClientReport, launcher: string): boolean =>
  c.entry === 'desktop-launcher' && (c.command ?? '').trim().toLowerCase() === launcher.trim().toLowerCase();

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

export async function getLicense(): Promise<LicenseReport> {
  return parseJsonOutput<LicenseReport>(await invoke<CliOutput>('license_json'));
}

export async function getSettings(): Promise<SettingsFile> {
  return parseJsonOutput<SettingsFile>(await invoke<CliOutput>('config_list'));
}

/** Toggles are booleans and `editor` is one of three words; Rust refuses any other key or value. */
export async function setConfig(key: string, value: boolean | SettingsFile['editor']): Promise<void> {
  const out = await invoke<CliOutput>('config_set', { key, value });
  if (out.code !== 0) throw new Error(out.stderr.trim() || `config set ${key} failed`);
}

/** Points the given AI apps at this app's launcher (Rust computes the launcher path). */
export const useDesktop = (clientIds: ClientReport['id'][]) =>
  invoke<CliOutput>('use_desktop', { clientIds });
/**
 * How an `install` run went. The CLI exits 0 when at least one client was registered, and prints one
 * failure line (starting with a cross) per client it could not change, so a partial run is told apart here.
 */
export function installOutcome(out: CliOutput): 'ok' | 'partial' | 'failed' {
  if (out.code !== 0) return 'failed';
  return /^\s*\u2717/m.test(out.stdout + '\n' + out.stderr) ? 'partial' : 'ok';
}
export const repair = () => invoke<CliOutput>('repair');
export const activateLicense = (key: string) => invoke<CliOutput>('activate', { key });
export const deactivateLicense = () => invoke<CliOutput>('deactivate');

export const entryLabels: Record<EntryState, string> = {
  none: 'Not set up',
  npx: 'Set up directly, updates separately',
  'node-path': 'Set up directly, updates separately',
  'desktop-launcher': 'Using Editmamei Desktop',
  other: 'Set up by hand'
};

export const EXTENSION_RUNNING = 'claude_running';

/** Rust refuses with this exact message while Claude Desktop is open. */
export function isClaudeRunningError(e: unknown): boolean {
  return String(e instanceof Error ? e.message : e) === EXTENSION_RUNNING;
}

export const setExtensionEnabled = (enabled: boolean) =>
  invoke<void>('set_extension_enabled', { enabled });
export const claudeDesktopRunning = () => invoke<boolean>('claude_desktop_running');
export const startupArgs = () => invoke<string[]>('startup_args');

export interface UpdateInfo {
  current: string;
  version: string;
  notes: string | null;
  date: string | null;
}
export const updateCheck = () => invoke<UpdateInfo | null>('update_check');
export const updateInstall = () => invoke<void>('update_install');

// Typed wrappers over the engine CLI (`editmamei-engine.exe <args>`), run once per call by Rust.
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

export const engineCli = (args: string[]) => invoke<CliOutput>('engine_cli', { args });
export const launcherPath = () => invoke<string>('launcher_path');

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
  return parseJsonOutput<StatusReport>(await engineCli(['status', '--json']));
}

export async function getLicense(): Promise<LicenseReport> {
  return parseJsonOutput<LicenseReport>(await engineCli(['license', '--json']));
}

export async function getSettings(): Promise<SettingsFile> {
  return parseJsonOutput<SettingsFile>(await engineCli(['config', 'list']));
}

export async function setConfig(key: string, value: string): Promise<void> {
  const out = await engineCli(['config', 'set', key, value]);
  if (out.code !== 0) throw new Error(out.stderr.trim() || `config set ${key} failed`);
}

/** The id the `install --clients` flag uses for a status client id. */
export const cliClientId = (id: ClientReport['id']) => id.replace('_', '-');

/** `install` arguments that point the given clients at the launcher. */
export function useDesktopArgs(launcher: string, ids: ClientReport['id'][]): string[] {
  return ['install', '--entry-command', launcher, '--clients', ids.map(cliClientId).join(','), '--skip-skill'];
}

export const entryLabels: Record<EntryState, string> = {
  none: 'Not set up',
  npx: 'Engine via npx',
  'node-path': 'Engine via node',
  'desktop-launcher': 'Using Editmamei Desktop',
  other: 'Custom setup'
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

/**
 * Editmamei Desktop's record of the AI-app entries it moved from its launcher onto its shim (macOS and Linux), newest
 * last. `repoint` adds to it and the diagnostic bundle lists it. It holds no paths: only when, and which app.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const REPOINT_LOG_FILE = 'desktop-repoints.json';
const MAX_REPOINT_LOG = 20;
const CLIENTS = ['claude-desktop', 'cursor', 'claude-code', 'codex'];

export interface RepointRecord {
  at: string;
  client: string;
}

function logFile(dir?: string): string {
  return join(dir ?? join(homedir(), '.editmamei'), REPOINT_LOG_FILE);
}

/** The log, at most its last 20 records; empty when missing or unreadable. */
export function loadRepointLog(dir?: string): RepointRecord[] {
  try {
    const raw = JSON.parse(readFileSync(logFile(dir), 'utf8')) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (r): r is RepointRecord =>
          !!r &&
          typeof r === 'object' &&
          typeof (r as RepointRecord).at === 'string' &&
          CLIENTS.includes((r as RepointRecord).client)
      )
      .map((r) => ({ at: r.at.slice(0, 40), client: r.client }))
      .slice(-MAX_REPOINT_LOG);
  } catch {
    return [];
  }
}

/** Adds `records` to the log, keeping the last 20, through a temporary file readable only by this user. */
export function appendRepointLog(records: RepointRecord[], dir?: string): void {
  if (records.length === 0) return;
  const file = logFile(dir);
  mkdirSync(join(file, '..'), { recursive: true });
  const all = [...loadRepointLog(dir), ...records].slice(-MAX_REPOINT_LOG);
  const tmp = `${file}.editmamei.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(all, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
}

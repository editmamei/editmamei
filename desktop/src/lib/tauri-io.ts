import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { LineIO } from './transport';

/** LineIO over the Rust pipe: commands engine_start/send/stop, events engine://line|exit|log. */
export const tauriIO: LineIO = {
  async start() {
    await invoke('engine_start');
  },
  async send(line) {
    await invoke('engine_send', { line });
  },
  async stop() {
    await invoke('engine_stop');
  },
  onLine(cb) {
    return listen<string>('engine://line', (e) => cb(e.payload));
  },
  onExit(cb) {
    return listen('engine://exit', () => cb());
  }
};

export function onEngineLog(cb: (line: string) => void): Promise<() => void> {
  return listen<string>('engine://log', (e) => cb(e.payload));
}

export function recordTiming(label: string): Promise<number> {
  return invoke<number>('record_timing', { label });
}

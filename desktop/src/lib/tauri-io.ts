import { invoke } from '@tauri-apps/api/core';
import { listenHere } from './window-events';
import type { LineIO } from './transport';
import { enginePreview } from './engine-preview.svelte';

/** LineIO over the Rust pipe: commands engine_start/send/stop, events engine://line|exit|log. */
export const tauriIO: LineIO = {
  async start() {
    // `preview` starts this app's own engine on the verb surface; Rust sets the one fixed variable.
    await invoke('engine_start', { preview: enginePreview.on });
  },
  async send(line) {
    await invoke('engine_send', { line });
  },
  async stop() {
    await invoke('engine_stop');
  },
  onLine(cb) {
    return listenHere<string>('engine://line', (e) => cb(e.payload));
  },
  onExit(cb) {
    return listenHere('engine://exit', () => cb());
  }
};

export function onEngineLog(cb: (line: string) => void): Promise<() => void> {
  return listenHere<string>('engine://log', (e) => cb(e.payload));
}

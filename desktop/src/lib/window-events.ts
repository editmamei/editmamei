// Events from Rust to this window only. A plain `listen()` has the target "any", and Tauri delivers every event to an
// any-target handler, including events Rust sent to another window with `emit_to(label, ...)`. The engine sends its lines to the
// window's own label, so a window listens for its own label only.
import { listen, type EventCallback, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';

export function listenHere<T>(event: string, handler: EventCallback<T>): Promise<UnlistenFn> {
  return listen<T>(event, handler, { target: { kind: 'WebviewWindow', label: getCurrentWebviewWindow().label } });
}

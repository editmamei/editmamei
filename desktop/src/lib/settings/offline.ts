// Offline mode turns off usage statistics, feature names, diagnostic detail and the update check, and the engine leaves
// them off when it ends. The app remembers which were on when the user turned offline mode on here, and turns those
// back on when it goes off again.

/** The settings offline mode turns off, as `editmamei config` keys. */
export const OFFLINE_KEYS = ['telemetry.usage', 'telemetry.features', 'telemetry.diagnostics', 'update_check'] as const;
export type OfflineKey = (typeof OFFLINE_KEYS)[number];

export interface OfflineSettings {
  telemetry: { usage: boolean; diagnostics: boolean; features?: boolean };
  update_check: boolean;
}

const STORE = 'editmamei.beforeOffline';

const value = (s: OfflineSettings, k: OfflineKey): boolean =>
  k === 'telemetry.usage'
    ? s.telemetry.usage
    : k === 'telemetry.features'
      ? s.telemetry.features === true
      : k === 'telemetry.diagnostics'
        ? s.telemetry.diagnostics
        : s.update_check;

/** The keys that are on now, which offline mode is about to turn off. */
export function onBeforeOffline(s: OfflineSettings): OfflineKey[] {
  return OFFLINE_KEYS.filter((k) => value(s, k));
}

export function rememberBeforeOffline(s: OfflineSettings, store: Pick<Storage, 'setItem'> = localStorage): void {
  store.setItem(STORE, JSON.stringify(onBeforeOffline(s)));
}

/** The remembered keys (only known ones), or null when offline mode was turned on somewhere else. Forgets them. */
export function takeBeforeOffline(store: Pick<Storage, 'getItem' | 'removeItem'> = localStorage): OfflineKey[] | null {
  const raw = store.getItem(STORE);
  store.removeItem(STORE);
  if (raw === null) return null;
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list)) return null;
    return OFFLINE_KEYS.filter((k) => list.includes(k));
  } catch {
    return null;
  }
}

/** What to say once offline mode is off: what came back on, or that the user turns things back on below. */
export function afterOfflineNote(restored: OfflineKey[] | null, label: (k: OfflineKey) => string): string {
  if (restored === null) {
    return 'Offline mode is off. It turned off the settings below; turn back on the ones you want.';
  }
  if (restored.length === 0) return 'Offline mode is off. Nothing else was on before, so nothing else changed.';
  const names = restored.map(label);
  const list = names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  return `Offline mode is off. Back on, as you had ${names.length === 1 ? 'it' : 'them'}: ${list}.`;
}

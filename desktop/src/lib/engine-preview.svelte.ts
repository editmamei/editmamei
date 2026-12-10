// The "Engine 2 preview" switch: whether this app starts its own engine on the verb surface (EDITMAMEI_SURFACE=verbs).
// Kept in this app's own storage, never in the engine's settings file, so it affects nothing but the engine this app
// starts: not the entries Setup writes for other AI apps, and not any other session.
const KEY = 'editmamei.engine-preview.v1';

/** Reads the stored switch: on only for an explicit `true`; anything else (nothing, junk) is off. */
export function parsePreview(raw: string | null): boolean {
  if (!raw) return false;
  try {
    return (JSON.parse(raw) as { on?: unknown }).on === true;
  } catch {
    return false;
  }
}

function load(): boolean {
  try {
    return parsePreview(globalThis.localStorage?.getItem(KEY) ?? null);
  } catch {
    return false;
  }
}

class EnginePreview {
  on = $state(load());

  set(value: boolean): void {
    this.on = value;
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify({ on: value }));
    } catch {
      // storage unavailable: the switch holds for this run only
    }
  }
}

export const enginePreview = new EnginePreview();

// F01: turning Offline mode off brings back what it turned off, and no setting is left where the app cannot reach it.
import { describe, expect, it } from 'vitest';
import { afterOfflineNote, onBeforeOffline, rememberBeforeOffline, takeBeforeOffline } from '../src/lib/settings/offline';

function memory() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k)
  };
}

describe('offline mode round trip', () => {
  it('remembers what was on, and gives it back once', () => {
    const store = memory();
    rememberBeforeOffline({ telemetry: { usage: true, diagnostics: false, features: true }, update_check: true }, store);
    expect(takeBeforeOffline(store)).toEqual(['telemetry.usage', 'telemetry.features', 'update_check']);
    expect(takeBeforeOffline(store)).toBeNull();
  });

  it('counts unanswered feature names as off', () => {
    expect(onBeforeOffline({ telemetry: { usage: true, diagnostics: true }, update_check: false })).toEqual([
      'telemetry.usage',
      'telemetry.diagnostics'
    ]);
  });

  it('ignores a damaged or foreign record', () => {
    const store = memory();
    store.setItem('editmamei.beforeOffline', '{nope');
    expect(takeBeforeOffline(store)).toBeNull();
    store.setItem('editmamei.beforeOffline', JSON.stringify(['telemetry.usage', 'privacy.send_previews_to_llm']));
    expect(takeBeforeOffline(store)).toEqual(['telemetry.usage']);
  });

  it('says what came back, or what to do', () => {
    const label = (k: string) => ({ 'telemetry.usage': 'Usage statistics', update_check: 'Update check' })[k] ?? k;
    expect(afterOfflineNote(['telemetry.usage', 'update_check'], label)).toBe(
      'Offline mode is off. Back on, as you had them: Usage statistics and Update check.'
    );
    expect(afterOfflineNote(['telemetry.usage'], label)).toContain('as you had it: Usage statistics.');
    expect(afterOfflineNote(null, label)).toContain('turn back on the ones you want');
    expect(afterOfflineNote([], label)).toContain('nothing else changed');
  });
});

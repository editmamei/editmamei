import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));

import { appLocation } from '../src/lib/app-location.svelte';

describe('the move-to-Applications note', () => {
  it('shows what the app says, asks once, and stays dismissed for the run', async () => {
    const note = 'Move Editmamei Desktop to Applications so your AI apps can use it.';
    const ask = vi.fn(async () => note);
    await appLocation.load(ask);
    await appLocation.load(ask);
    expect(ask).toHaveBeenCalledOnce();
    expect(appLocation.visible).toBe(note);
    appLocation.dismiss();
    expect(appLocation.visible).toBeNull();
  });
});

// The chat on the other screens: it stays, out of sight, because a panel keeps what the person marked in its own page.
import { describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

vi.mock('@tauri-apps/api/core', () => ({ invoke: async () => null }));

const { default: App } = await import('../src/App.svelte');
const { nav, openScreen, openSettings } = await import('../src/lib/nav.svelte');

/** The opening tag of the chat's screen; null when the page has none. */
const chatTag = () => /<div[^>]*data-testid="chat"[^>]*>/.exec(render(App).body)?.[0] ?? null;
const outOfSight = (tag: string | null) => !!tag && /\binert\b/.test(tag) && /\binvisible\b/.test(tag);

describe('the chat on the other screens', () => {
  it('is not there before it was opened', () => {
    expect(nav.current).toBe('home');
    expect(chatTag()).toBeNull();
  });

  it('stays once it was open, out of sight and out of reach until the person is back', () => {
    openScreen('chat');
    expect(chatTag()).not.toBeNull();
    expect(outOfSight(chatTag())).toBe(false);
    const away = [() => openScreen('home'), () => openScreen('connect'), () => openSettings('general'), () => (nav.current = 'account')];
    for (const go of away) {
      go();
      expect(outOfSight(chatTag()), nav.current).toBe(true);
      // The other screen is there too, and the chat comes after it, so the page starts as it would without.
      const { body } = render(App);
      if (nav.current !== 'connect') expect(body.indexOf('data-testid="page"')).toBeGreaterThan(0);
      expect(body.indexOf('data-testid="page"')).toBeLessThan(body.indexOf('data-testid="chat"'));
    }
    openScreen('chat');
    expect(outOfSight(chatTag())).toBe(false);
    expect(render(App).body).not.toContain('data-testid="page"');
  });
});

import { describe, expect, it } from 'vitest';
import { asksToBuy, creditsBar, creditsLeftText, dayText, PAY_TEXT, readCredits, shownCredits } from '../src/lib/chat/credits';

const used = { since: Date.UTC(2030, 0, 5), edits: 12.4, ai: 30.1 };

describe('readCredits', () => {
  it('takes the figures and leaves out what it does not know', () => {
    const topUp = { to: 100, at: Date.UTC(2030, 1, 5) };
    expect(readCredits({ of: 250, topUp, used, extra: 'x' })).toEqual({ of: 250, topUp, used });
    expect(readCredits({ of: 0, used })).toEqual({ of: 0, used });
  });

  it('drops a top-up it cannot show, and refuses anything else that is not credits', () => {
    expect(readCredits({ of: 250, topUp: { to: 100, at: 'soon' }, used })).toEqual({ of: 250, used });
    // A date past what a calendar can name would throw when it is shown.
    expect(readCredits({ of: 250, topUp: { to: 100, at: 9e15 }, used })).toEqual({ of: 250, used });
    for (const bad of [null, undefined, 'x', [], {}, { of: -1, used }, { of: NaN, used }, { of: 1 }, { of: 1, used: { ...used, ai: '3' } }]) {
      expect(readCredits(bad)).toBeNull();
    }
  });
});

describe('how credits are shown', () => {
  it('rounds down, never below zero, and says one credit', () => {
    expect(shownCredits(1234.9)).toBe('1,234');
    expect(shownCredits(-3)).toBe('0');
    expect(creditsLeftText(1.9)).toBe('1 credit left');
    expect(creditsLeftText(0.4)).toBe('0 credits left');
  });

  it('keeps the bar between empty and full', () => {
    expect(creditsBar(50, 200)).toBe(25);
    expect(creditsBar(300, 200)).toBe(100);
    expect(creditsBar(-1, 200)).toBe(0);
    expect(creditsBar(5, 0)).toBe(0);
  });

  it('names a day the same in every time zone', () => {
    expect(dayText(Date.UTC(2030, 0, 5))).toBe('January 5');
  });

  it('offers credits only where buying helps', () => {
    expect(asksToBuy(PAY_TEXT.no_credits)).toBe(true);
    expect(asksToBuy(PAY_TEXT.free_paused)).toBe(true);
    expect(asksToBuy(PAY_TEXT.credits_busy)).toBe(false);
    expect(asksToBuy(PAY_TEXT.not_allowed)).toBe(false);
  });
});

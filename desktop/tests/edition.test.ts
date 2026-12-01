import { describe, expect, it } from 'vitest';
import { deriveEdition, proToolsPresent } from '../src/lib/edition';
import { chatSuggestions, planBadge, suggestionAction } from '../src/lib/gating';

const FREE_TOOLS = ['ps_ping', 'ps_open_document', 'ps_export'];
const PRO_TOOLS = [...FREE_TOOLS, 'ps_my_mindset', 'ps_plan_edit', 'ps_mark_up'];

describe('edition', () => {
  it('is Free when the engine has no Pro tools, licensed or not', () => {
    expect(deriveEdition(FREE_TOOLS, null)).toBe('free');
    expect(deriveEdition(FREE_TOOLS, { activated: true, entitled: true })).toBe('free');
    expect(deriveEdition([], null)).toBe('free');
  });

  it('is Pro when the Pro tools are there and the license is active', () => {
    expect(deriveEdition(PRO_TOOLS, { activated: true, entitled: true })).toBe('pro');
  });

  it('is Free when a license exists but is not entitled, even with the module loaded', () => {
    expect(deriveEdition(PRO_TOOLS, { activated: true, entitled: false })).toBe('free');
  });

  it('keeps Pro for an engine with the tools and no license (Pro compiled in) or an unreadable license', () => {
    expect(deriveEdition(PRO_TOOLS, { activated: false, entitled: false })).toBe('pro');
    expect(deriveEdition(PRO_TOOLS, null)).toBe('pro');
  });

  it('knows each marker tool, for both editors', () => {
    for (const t of ['ps_my_mindset', 'gimp_my_mindset', 'ps_plan_edit', 'gimp_plan_edit']) expect(proToolsPresent([t])).toBe(true);
    expect(proToolsPresent(['ps_mark_up'])).toBe(false);
  });
});

describe('gating helpers', () => {
  it('marks the mindset and mark-up suggestions Pro and the others free', () => {
    const s = chatSuggestions('Photoshop');
    expect(s.filter((x) => x.pro).map((x) => x.text)).toEqual(['Plan an edit with a mindset', 'Let me mark up a part of my photo']);
    expect(s[0].text).toBe('Is Photoshop connected?');
    expect(chatSuggestions('GIMP')[0].text).toBe('Is GIMP connected?');
  });

  it('sends a Free user to the upgrade card for a Pro suggestion, and fills the box otherwise', () => {
    const [free, , pro] = chatSuggestions('Photoshop');
    expect(suggestionAction(pro, 'free')).toBe('upgrade');
    expect(suggestionAction(pro, 'pro')).toBe('fill');
    expect(suggestionAction(free, 'free')).toBe('fill');
  });

  it('words the plan badge', () => {
    expect(planBadge('free', false)).toEqual({ text: 'Free', upgrade: true });
    expect(planBadge('pro', false)).toEqual({ text: 'Pro', upgrade: false });
    expect(planBadge('free', true)).toEqual({ text: 'Checking plan', upgrade: false });
  });
});

import { describe, expect, it } from 'vitest';
import { deriveEdition, proToolsPresent } from '../src/lib/edition';
import { chatSuggestions, planBadge, PRO_ADDS, suggestionAction, toolsOnPlan } from '../src/lib/gating';
import { PRO_MARKERS } from '../src/lib/tool-names';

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

  it('is Free on the verb surface when only the verbs are listed, or the license has run out', () => {
    const verbs = ['status', 'open_photo', 'my_mindset', 'plan_edit', 'edit_set', 'batch', 'warp_layer'];
    for (const license of [null, { activated: false, entitled: false }, { activated: true, entitled: true }]) {
      expect(deriveEdition(verbs, license)).toBe('free');
      expect(deriveEdition([...verbs, 'make_sound'], license)).toBe('pro');
    }
    // The engine still lists the Pro tools then, to say why they are locked.
    expect(deriveEdition([...verbs, 'make_graphic', 'make_video', 'make_sound'], { activated: true, entitled: false })).toBe('free');
  });

  it('knows each marker tool, for both editors', () => {
    for (const t of PRO_MARKERS) expect(proToolsPresent([t])).toBe(true);
    expect([...PRO_MARKERS].sort()).toEqual(
      ['make_graphic', 'make_video', 'make_sound', 'make_font', 'mark_up', 'ps_my_mindset', 'gimp_my_mindset', 'ps_plan_edit', 'gimp_plan_edit'].sort()
    );
    expect(proToolsPresent(['ps_mark_up'])).toBe(false);
  });
});

describe('gating helpers', () => {
  it('offers the chat the Pro verbs on Pro only', () => {
    const tools = ['open_photo', 'plan_edit', 'my_mindset', 'edit_set', 'warp_layer', 'make_graphic', 'layer'].map((name) => ({ name }));
    expect(toolsOnPlan(tools, 'free').map((t) => t.name)).toEqual(['open_photo', 'layer']);
    expect(toolsOnPlan(tools, 'pro')).toEqual(tools);
  });

  // Its page is not in the sidebar until someone whose account has it is signed in.
  it('says where Remote control is and what it needs', () => {
    const { text } = PRO_ADDS.find((f) => f.id === 'remote')!;
    for (const said of ['Windows and Mac', 'Photoshop or PhotoCraft', 'Sign in under Account', 'the email you bought Pro with']) expect(text).toContain(said);
  });

  it('marks the mindset and layout suggestions Pro and the others free', () => {
    const s = chatSuggestions('Photoshop');
    expect(s.filter((x) => x.pro).map((x) => x.text)).toEqual(['Plan an edit with a mindset', 'Make a poster with a quote']);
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
    expect(planBadge('free', false, null)).toEqual({ text: 'Free', upgrade: true });
    expect(planBadge('pro', false, null)).toEqual({ text: 'Pro', upgrade: false });
    expect(planBadge('pro', false, 'Sample Plan')).toEqual({ text: 'Sample Plan', upgrade: false });
    expect(planBadge('free', true, 'Sample Plan')).toEqual({ text: 'Checking plan', upgrade: false });
    // Its Pro is not on here yet.
    expect(planBadge('free', false, 'Sample Plan')).toEqual({ text: 'Free', upgrade: true });
    // It is on, and the engine does not have its tools.
    expect(planBadge('free', false, null, true)).toEqual({ text: 'Pro did not load', upgrade: false });
    expect(planBadge('free', true, null, true)).toEqual({ text: 'Checking plan', upgrade: false });
  });
});

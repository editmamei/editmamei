import { describe, expect, it } from 'vitest';
import {
  GENERAL_PLAN_SPEC,
  GENERAL_PLAN_TOOL,
  HIDDEN_FOR_APP_PLANNING,
  LastPlan,
  MINDSET_PROMPT,
  MINDSET_TOOL,
  MINDSET_TOOL_SPEC,
  MINDSET_TOOL_SPEC_VERBS,
  firstSuggestion,
  generalPlan,
  planWithMindset,
  plannerOf,
  plansDesign
} from '../src/lib/chat/preplan';
import { orGeneralPlan } from '../../src/verbs/general-plan';
import { DESIGN_MINDSETS, plansDesign as enginePlansDesign } from '../../src/verbs/pro-schemas';
import { isChatDenied } from '../src/lib/chat/tools';

type Raw = { content?: unknown; structuredContent?: unknown; isError?: boolean };

function engine(replies: Record<string, Raw>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const call = async (name: string, args: Record<string, unknown>): Promise<Raw> => {
    calls.push({ name, args });
    return replies[String(args.op)] ?? { content: [{ type: 'text', text: 'no reply scripted' }], isError: true };
  };
  return { calls, call };
}

const text = (t: string) => [{ type: 'text', text: t }];
const FOUND: Raw = {
  content: text('Mindsets for this request: ...'),
  structuredContent: {
    suggestions: [
      { mindset: 'landscape_purist', name: 'The Landscape Purist', style: 'quiet', job: 'travel' },
      { mindset: 'family_photographer', name: 'The Family Photographer', style: 'warm' }
    ],
    basis: 'words'
  }
};

describe('the mindset the person set to be tried first', () => {
  const OPEN: Raw = { ...FOUND, structuredContent: { ...(FOUND.structuredContent as object), basis: 'default' } };
  const PLAN: Raw = { content: text('PLAN') };
  const planned = (e: ReturnType<typeof engine>) => e.calls.filter((c) => c.args.op === 'plan').map((c) => c.args);
  const ask = (e: ReturnType<typeof engine>, first: string, args = {}) =>
    planWithMindset({ request: 'make it better', ...args }, 'plan_edit', e.call, new LastPlan(), false, first);

  it('plans when the words ask for none, a built-in one or their own', async () => {
    const e = engine({ find: OPEN, plan: PLAN });
    await ask(e, 'romantic');
    await ask(e, 'mine-golden-hour');
    expect(planned(e)).toEqual([
      { op: 'plan', mindset: 'romantic' },
      { op: 'plan', my_mindset: 'golden-hour' }
    ]);
  });

  it('gives way to the words, and stays out of a design', async () => {
    const words = engine({ find: FOUND, plan: PLAN });
    await ask(words, 'romantic');
    expect(planned(words)[0]!.mindset).toBe('landscape_purist');
    const design = engine({ find: OPEN, plan: PLAN });
    await ask(design, 'romantic', { design: true });
    expect(planned(design)[0]!.mindset).toBe('art_director');
  });

  it('is replaced by the one the engine found when it is gone', async () => {
    const calls: Record<string, unknown>[] = [];
    const call = async (_: string, args: Record<string, unknown>): Promise<Raw> => {
      calls.push(args);
      if (args.op === 'find') return OPEN;
      return args.my_mindset ? { content: text('no such mindset'), isError: true } : PLAN;
    };
    const out = await planWithMindset({ request: 'make it better' }, 'plan_edit', call, new LastPlan(), false, 'mine-gone');
    expect(out.isError).toBe(false);
    expect(calls.at(-1)!.mindset).toBe('landscape_purist');
  });
});

describe('app-side mindset planning', () => {
  it('finds the mindset from the words, then plans the open photo with its style and job', async () => {
    const e = engine({ find: FOUND, plan: { content: text('PLAN: lift the shadows, then ...') } });
    const out = await planWithMindset(
      { request: '  make this waterfall look better  ', sees: ['waterfall', 'x'.repeat(80), 7, 'hills'] },
      'ps_plan_edit',
      e.call, new LastPlan()
    );
    expect(e.calls).toEqual([
      {
        name: 'ps_plan_edit',
        args: { op: 'find', request: 'make this waterfall look better', count: 2, sees: ['waterfall', 'x'.repeat(40), 'hills'] }
      },
      { name: 'ps_plan_edit', args: { op: 'plan', mindset: 'landscape_purist', style: 'quiet', job: 'travel' } }
    ]);
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(/^Mindset: The Landscape Purist \(landscape_purist\)\. Follow this plan/);
    expect(out.text).toContain('PLAN: lift the shadows');
  });

  it('says the edit is already asked for only when told so', async () => {
    const asked = engine({ find: FOUND, plan: { content: text('P') } });
    await planWithMindset({ request: 'make it better' }, 'plan_edit', asked.call, new LastPlan(), true);
    expect(asked.calls[0]!.args).not.toHaveProperty('go_ahead');
    expect(asked.calls[1]!.args).toMatchObject({ op: 'plan', go_ahead: true });
    const planning = engine({ find: FOUND, plan: { content: text('P') } });
    await planWithMindset({ request: 'make it better' }, 'plan_edit', planning.call, new LastPlan());
    expect(planning.calls[1]!.args).not.toHaveProperty('go_ahead');
  });

  it('plans without go_ahead when the planner does not know it, and only then', async () => {
    const calls: Record<string, unknown>[] = [];
    const older = async (_name: string, args: Record<string, unknown>): Promise<Raw> => {
      calls.push(args);
      if (args.op === 'find') return FOUND;
      return 'go_ahead' in args
        ? { content: text('`go_ahead` is not a parameter of this tool, not op=plan.'), isError: true }
        : { content: text('PLAN') };
    };
    const out = await planWithMindset({ request: 'make it better' }, 'plan_edit', older, new LastPlan(), true);
    expect(out.isError).toBe(false);
    expect(out.text).toContain('PLAN');
    expect(calls).toHaveLength(3);
    expect(calls[2]).toEqual({ op: 'plan', mindset: 'landscape_purist', style: 'quiet', job: 'travel' });

    const closed = engine({ find: FOUND, plan: { content: text('no document is open'), isError: true } });
    expect((await planWithMindset({ request: 'x' }, 'plan_edit', closed.call, new LastPlan(), true)).isError).toBe(true);
    expect(closed.calls).toHaveLength(2);
  });

  it('passes the whole plan on, past the usual 8000-character cut', async () => {
    const long = 'step '.repeat(3000); // 15000 characters
    const e = engine({ find: FOUND, plan: { content: text(long) } });
    const out = await planWithMindset({ request: 'make it better' }, 'ps_plan_edit', e.call, new LastPlan());
    expect(out.text).toContain(long);
    expect(out.text).not.toContain('[truncated]');
  });

  it('falls back to the Family Photographer when find names nobody', async () => {
    const e = engine({ find: { content: text('none'), structuredContent: { suggestions: [] } }, plan: { content: text('P') } });
    const out = await planWithMindset({ request: 'edit it', image: 7 }, 'gimp_plan_edit', e.call, new LastPlan());
    expect(e.calls[1]).toEqual({ name: 'gimp_plan_edit', args: { op: 'plan', mindset: 'family_photographer', image: 7 } });
    expect(out.text).toContain('The Family Photographer');
  });

  it('in GIMP, asks for the image before running anything; Photoshop never sends one', async () => {
    const e1 = engine({ find: FOUND, plan: { content: text('P') } });
    const out1 = await planWithMindset({ request: 'edit it' }, 'gimp_plan_edit', e1.call, new LastPlan());
    expect(out1).toMatchObject({ isError: true });
    expect(out1.text).toContain('"image" is needed in GIMP');
    expect(e1.calls).toHaveLength(0);
    for (const bad of [0, -1, 1.5, '3']) {
      expect((await planWithMindset({ request: 'x', image: bad }, 'gimp_plan_edit', engine({}).call, new LastPlan())).isError).toBe(true);
    }
    const e2 = engine({ find: FOUND, plan: { content: text('P') } });
    await planWithMindset({ request: 'edit it', image: 7 }, 'ps_plan_edit', e2.call, new LastPlan());
    expect(e2.calls[1]!.args).not.toHaveProperty('image');
  });

  it('passes errors through and asks for the words when they are missing', async () => {
    const noDoc: Raw = { content: text('no document is open in Photoshop'), isError: true };
    const e1 = engine({ find: FOUND, plan: noDoc });
    const out1 = await planWithMindset({ request: 'fix it' }, 'ps_plan_edit', e1.call, new LastPlan());
    expect(out1).toMatchObject({ isError: true, text: 'no document is open in Photoshop' });

    const e2 = engine({ find: noDoc });
    expect((await planWithMindset({ request: 'fix it' }, 'ps_plan_edit', e2.call, new LastPlan())).isError).toBe(true);
    expect(e2.calls).toHaveLength(1);

    const e3 = engine({});
    const out3 = await planWithMindset({ request: '   ' }, 'ps_plan_edit', e3.call, new LastPlan());
    expect(out3.isError).toBe(true);
    expect(e3.calls).toHaveLength(0);
  });

  it('reads the first suggestion, with the job from the answer when the suggestion has none', () => {
    expect(firstSuggestion({ suggestions: [{ mindset: 'm', style: 's' }], job: 'j' })).toEqual({
      mindset: 'm',
      name: 'm',
      style: 's',
      job: 'j'
    });
    expect(firstSuggestion({ suggestions: [{ name: 'no id' }] })).toBeUndefined();
    expect(firstSuggestion(null)).toBeUndefined();
  });

  it('finds the planner by editor, offers a plain tool the chat allows, and hides the op-based ones', () => {
    const has = (...names: string[]) => (n: string) => names.includes(n);
    expect(plannerOf(has('ps_ping', 'ps_plan_edit', 'gimp_plan_edit'))).toBe('ps_plan_edit');
    expect(plannerOf(has('gimp_ping', 'gimp_plan_edit'))).toBe('gimp_plan_edit');
    // A GIMP-only engine still registers a few ps_ tools, even a Photoshop planner: GIMP's is the one.
    expect(plannerOf(has('ps_list_capabilities', 'ps_plan_edit', 'gimp_plan_edit'))).toBe('gimp_plan_edit');
    expect(plannerOf(has('ps_ping'))).toBeNull();
    // The verb surface: one planner for every editor, ahead of the per-editor ones.
    expect(plannerOf(has('plan_edit', 'my_mindset', 'status'))).toBe('plan_edit');
    expect(plannerOf(() => false)).toBeNull();
    expect(MINDSET_TOOL_SPEC.name).toBe(MINDSET_TOOL);
    expect(isChatDenied(MINDSET_TOOL)).toBe(false);
    expect([...HIDDEN_FOR_APP_PLANNING]).toEqual(['ps_plan_edit', 'ps_my_mindset', 'gimp_plan_edit', 'gimp_my_mindset', 'plan_edit', 'my_mindset']);
  });
});

describe('planning a design', () => {
  const designs = (mindset: string, name: string): Raw => ({ structuredContent: { suggestions: [{ mindset, name, job: 'design' }], basis: 'words' } });
  const sent = async (given: Record<string, unknown>, find: Raw, planner = 'plan_edit') => {
    const e = engine({ find, plan: { content: text('PLAN: the words first') } });
    const out = await planWithMindset(given, planner, e.call, new LastPlan());
    return { out, plan: e.calls[1]?.args };
  };

  it('plans a new one with no photo, from the words alone', async () => {
    const { out, plan } = await sent({ request: 'make a poster for the fair' }, designs('art_director', 'The Art Director'));
    expect(plan).toEqual({ op: 'plan', mindset: 'art_director', job: 'design' });
    expect(out.text).toContain('PLAN: the words first');
  });

  it.each([true, 'true'])('takes the word of the model for it (%s), and then no mindset found for a photo', async (design) => {
    const { out, plan } = await sent({ request: 'something for the bake sale', design }, FOUND);
    expect(plan).toEqual({ op: 'plan', mindset: 'art_director', job: 'design' });
    expect(out.text).toMatch(/^Mindset: The Art Director/);
  });

  it('keeps the mindset the words asked for', async () => {
    const { plan } = await sent({ request: 'a flyer by the Feed Creator', design: true }, designs('feed_creator', 'The Feed Creator'));
    expect(plan).toEqual({ op: 'plan', mindset: 'feed_creator', job: 'design' });
  });

  it.each([
    ['event', 'headliner'],
    ['keepsake', 'typographer'],
    ['business', 'brand_keeper'],
    ['information', 'wayfinder']
  ])('gives a design for %s to %s, whatever a list of words found', async (design_kind, mindset) => {
    for (const find of [FOUND, designs('art_director', 'The Art Director')]) {
      const { out, plan } = await sent({ request: 'for the bake sale', design: true, design_kind }, find);
      expect(plan).toEqual({ op: 'plan', mindset, job: 'design' });
      expect(out.text).toContain(`(${mindset})`);
    }
  });

  it('keeps a mindset the person named, and the style found for the same one', async () => {
    const named = await sent({ request: 'an invitation, by the Headliner', design: true, design_kind: 'keepsake' }, designs('headliner', 'The Headliner'));
    expect(named.plan).toMatchObject({ mindset: 'headliner' });
    const brand = await sent({ request: 'a sale flyer, Brand Keeper style', design: true, design_kind: 'event' }, designs('brand_keeper', 'The Brand Keeper'));
    expect(brand.plan).toMatchObject({ mindset: 'brand_keeper' });
    // Named for a design that only the model says is one: without the style found for a photo.
    const feed: Raw = { structuredContent: { suggestions: [{ mindset: 'feed_creator', name: 'The Feed Creator', style: 'bold_color' }] } };
    expect((await sent({ request: 'something for the fair, by the Feed Creator', design: true, design_kind: 'event' }, feed)).plan).toEqual({ op: 'plan', mindset: 'feed_creator', job: 'design' });
    const type = await sent({ request: 'a price list, Typographer style', design: true, design_kind: 'information' }, designs('typographer', 'The Typographer'));
    expect(type.plan).toMatchObject({ mindset: 'typographer' });
    const styled: Raw = { structuredContent: { suggestions: [{ mindset: 'headliner', name: 'The Headliner', style: 'show_bill', job: 'design' }] } };
    expect((await sent({ request: 'a circus poster', design: true, design_kind: 'event' }, styled)).plan).toMatchObject({ mindset: 'headliner', style: 'show_bill' });
  });

  it.each([
    ['a flyer for a family photographer', 'business', 'family_photographer', 'The Family Photographer', 'brand_keeper'],
    ['a business card for an art director', 'business', 'art_director', 'The Art Director', 'brand_keeper'],
    ['a menu for the romantic dinner', 'information', 'romantic', 'The Romantic', 'wayfinder'],
    ['a poster for the explorers club', 'event', 'explorer', 'The Explorer', 'headliner']
  ])('does not take who or what it is for as the mindset: %s', async (request, design_kind, found, name, mindset) => {
    for (const job of [undefined, 'design']) {
      const find: Raw = { structuredContent: { suggestions: [{ mindset: found, name, ...(job ? { job } : {}) }] } };
      expect((await sent({ request, design: true, design_kind }, find)).plan).toEqual({ op: 'plan', mindset, job: 'design' });
    }
  });

  it('knows the same design mindsets as the engine', () => {
    expect(MINDSET_TOOL_SPEC.inputSchema.properties).toHaveProperty('design_kind');
    for (const args of [...DESIGN_MINDSETS.map((mindset) => ({ mindset })), { mindset: 'art_director' }, { mindset: 'headliner', job: 'event' }, { job: 'design' }, {}])
      expect(plansDesign(args), JSON.stringify(args)).toBe(enginePlansDesign(args));
    expect(DESIGN_MINDSETS.every((mindset) => plansDesign({ mindset }))).toBe(true);
    for (const args of [{ mindset: ' Headliner ' }, { mindset: 'Brand Keeper' }, { mindset: 'brand-keeper' }, { job: 'Design' }, { mindset: 'Art Director' }, { mindset: 7 }]) {
      expect(plansDesign(args), JSON.stringify(args)).toBe(enginePlansDesign(args));
    }
    expect(plansDesign({ mindset: ' Headliner ' })).toBe(true);
    expect(plansDesign({ mindset: 'Brand Keeper' })).toBe(true);
  });

  it('takes no kind for a photo edit, or one it does not know', async () => {
    expect((await sent({ request: 'make it better', design_kind: 'event' }, FOUND)).plan).toMatchObject({ mindset: 'landscape_purist' });
    expect((await sent({ request: 'for the bake sale', design: true, design_kind: 'toString' }, FOUND)).plan).toMatchObject({ mindset: 'art_director' });
  });

  it('plans with the one found when Editmamei Pro is from before the design mindsets', async () => {
    const calls: Record<string, unknown>[] = [];
    const last = new LastPlan();
    const old = async (_name: string, args: Record<string, unknown>): Promise<Raw> => {
      calls.push(args);
      if (args.op === 'find') return FOUND;
      return args.mindset === 'art_director' ? { content: text('PLAN') } : { content: text('Error planning an edit: "mindset" must be one of family_photographer, art_director.'), isError: true };
    };
    const out = await planWithMindset({ request: 'for the bake sale', design: true, design_kind: 'event' }, 'plan_edit', old, last, true);
    expect(out.text).toMatch(/^Mindset: The Art Director/);
    expect(calls.map((c) => c.mindset)).toEqual([undefined, 'headliner', 'art_director']);
    expect(last.matching('for the bake sale', undefined, undefined)?.pick.mindset).toBe('art_director');
  });

  it('names the document only for a design that is open', async () => {
    const { plan } = await sent({ request: 'tidy up this flyer', design: true, document: 'ps:5' }, FOUND);
    expect(plan).toEqual({ op: 'plan', mindset: 'art_director', job: 'design', document: 'ps:5' });
  });

  it('needs no image in GIMP, and leaves a photo edit as it was when design is false', async () => {
    expect((await sent({ request: 'a poster', design: true }, FOUND, 'gimp_plan_edit')).plan).toEqual({
      op: 'plan',
      mindset: 'art_director',
      job: 'design'
    });
    const refused = await planWithMindset({ request: 'a poster' }, 'gimp_plan_edit', engine({}).call, new LastPlan());
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining('set "design" to true') });
    expect((await sent({ request: 'make it better', design: false }, FOUND)).plan).toMatchObject({ mindset: 'landscape_purist', job: 'travel' });
  });

  it('marks nothing on an earlier photo plan of the same request once it is said to be a design', async () => {
    const last = new LastPlan();
    const e = engine({ find: FOUND, plan: { content: text('PLAN'), structuredContent: { document: 'ps:5' } } });
    await planWithMindset({ request: 'for the bake sale' }, 'plan_edit', e.call, last);
    await planWithMindset({ request: 'for the bake sale', design: true, document: 'ps:5', subject: [1, 2, 3, 4] }, 'plan_edit', e.call, last);
    expect(e.calls.at(-1)!.args).toEqual({ op: 'plan', mindset: 'art_director', job: 'design', document: 'ps:5', subject: [1, 2, 3, 4] });
  });

  it('is offered: no text sends a poster elsewhere', () => {
    for (const said of [MINDSET_TOOL_SPEC.description, MINDSET_TOOL_SPEC_VERBS.description, MINDSET_PROMPT]) {
      expect(said).toContain('poster');
      expect(said).not.toMatch(/not for posters|isn't a photo edit/);
      expect(said).toContain('book cover');
      expect(said).toMatch(/spell(s it|ed) out or wants? (it )?around a photo/);
    }
    // Only a change to what is there goes without a plan when it is spelled out.
    expect(MINDSET_TOOL_SPEC.description).toContain('Not for a change the user spelled out to a photo, or to a design that is there already.');
    expect(MINDSET_PROMPT).toContain('For a specific change to a photo or a design');
  });
});

describe('marking the subject and reviewing', () => {
  const request = 'make it great for a print';
  const subject = [900, 470, 1880, 1180];
  const story = [{ label: 'the reflection', box: [960, 1010, 1780, 1420] }];
  const planned = (image: number): Raw => ({ content: text('THE WHOLE PLAN'), structuredContent: { document: `ps:${image}`, mindset: 'landscape_purist' } });

  it('passes subject and story to the plan, so a crop has something to check', async () => {
    const e = engine({ find: FOUND, plan: planned(5) });
    const out = await planWithMindset({ request, document: 'ps:5', subject, story }, 'plan_edit', e.call, new LastPlan());
    expect(e.calls[1]!.args).toEqual({
      op: 'plan',
      mindset: 'landscape_purist',
      style: 'quiet',
      job: 'travel',
      document: 'ps:5',
      subject,
      story
    });
    expect(out.text).toContain('THE WHOLE PLAN');
  });

  it('marking after a plan keeps the mindset and does not repeat the plan', async () => {
    const last = new LastPlan();
    const e = engine({ find: FOUND, plan: planned(5) });
    await planWithMindset({ request }, 'plan_edit', e.call, last);
    const out = await planWithMindset({ request, document: 'ps:5', subject }, 'plan_edit', e.call, last);
    expect(e.calls.map((c) => c.args.op)).toEqual(['find', 'plan', 'plan']);
    expect(e.calls[2]!.args).toMatchObject({ mindset: 'landscape_purist', style: 'quiet', job: 'travel', subject });
    expect(out.isError).toBe(false);
    expect(out.text).toContain('Marked the subject.');
    expect(out.text).not.toContain('THE WHOLE PLAN');
  });

  it('plans afresh for a mindset in the words, another photo, after clear, and when asked again without marks', async () => {
    const run = async (second: Record<string, unknown>, photo = 5, clear = false) => {
      const last = new LastPlan();
      const e = engine({ find: FOUND, plan: planned(5) });
      await planWithMindset({ request, document: 'ps:5' }, 'plan_edit', e.call, last);
      if (clear) last.clear();
      const e2 = engine({ find: FOUND, plan: planned(photo) });
      const out = await planWithMindset(second, 'plan_edit', e2.call, last);
      expect(out.text).toContain('THE WHOLE PLAN');
      return e2.calls.map((c) => c.args.op);
    };
    for (const words of ['the same by the Headliner', 'in the style of the Romantic', 'with the darkroom printer mindset'])
      expect(await run({ request: words, document: 'ps:5', subject }), words).toEqual(['find', 'plan']);
    expect(await run({ request: 'great for a print', document: 'ps:6', subject }, 6)).toEqual(['find', 'plan']);
    expect(await run({ request, document: 'ps:6', subject }, 6)).toEqual(['find', 'plan']);
    expect(await run({ request, document: 'ps:5', subject }, 5, true)).toEqual(['find', 'plan']);
    expect(await run({ request, document: 'ps:5' })).toEqual(['find', 'plan']);
    // No photo named and the active one changed: the engine's answer is for another photo, so the model gets its plan.
    expect(await run({ request, subject }, 6)).toEqual(['plan']);
    // With other words as well, nothing says that the mindset was meant for it.
    expect(await run({ request: 'great for a print', subject }, 6)).toEqual(['plan', 'find', 'plan']);
  });

  it('plans afresh for other words after the next message, and still marks for the same words', async () => {
    const last = new LastPlan();
    await planWithMindset({ request, document: 'ps:5' }, 'plan_edit', engine({ find: FOUND, plan: planned(5) }).call, last);
    last.newMessage();
    const same = engine({ plan: planned(5) });
    expect((await planWithMindset({ request, document: 'ps:5', subject }, 'plan_edit', same.call, last)).text).toContain('still holds');
    expect(same.calls.map((c) => c.args.op)).toEqual(['plan']);
    last.newMessage();
    const other = engine({ find: FOUND, plan: planned(5) });
    const out = await planWithMindset({ request: 'now in black and white', document: 'ps:5', subject }, 'plan_edit', other.call, last);
    expect(other.calls.map((c) => c.args.op)).toEqual(['find', 'plan']);
    expect(out.text).toContain('THE WHOLE PLAN');
    // That plan is of this message, so a mark in other words is about it.
    const again = engine({ plan: planned(5) });
    expect((await planWithMindset({ request: 'black and white', subject }, 'plan_edit', again.call, last)).text).toContain('still holds');
  });

  it.each([{ document: 'ps:5' }, {}])('keeps the mindset when the same photo is marked in other words (%o)', async (photo) => {
    const last = new LastPlan();
    const e = engine({ find: FOUND, plan: planned(5) });
    await planWithMindset({ request, ...photo }, 'plan_edit', e.call, last);
    for (const words of ['Make this great so I can print it', 'crop it for a print']) {
      const again = engine({ find: { ...FOUND, structuredContent: { suggestions: [{ mindset: 'romantic', name: 'The Romantic' }] } }, plan: planned(5) });
      const out = await planWithMindset({ request: words, document: 'ps:5', subject, story }, 'plan_edit', again.call, last);
      expect(again.calls.map((c) => [c.args.op, c.args.mindset])).toEqual([['plan', 'landscape_purist']]);
      expect(out.text).toContain('Marked the subject and story elements. The plan you already have (The Landscape Purist) still holds');
    }
  });

  it('a mark the engine refuses is an error, not "marked"', async () => {
    const last = new LastPlan();
    await planWithMindset({ request }, 'plan_edit', engine({ find: FOUND, plan: planned(5) }).call, last);
    const bad = engine({ plan: { content: text('"subject" must be [x1, y1, x2, y2] in pixels.'), isError: true } });
    const out = await planWithMindset({ request, subject: [1, 2] }, 'plan_edit', bad.call, last);
    expect(out).toMatchObject({ isError: true });
    expect(out.text).toContain('must be [x1, y1, x2, y2]');
  });

  it('op=review runs the review of the named photo, never a plan', async () => {
    const e = engine({ review: { content: text('2 warnings') } });
    const out = await planWithMindset({ request, document: 'ps:5', op: 'review' }, 'plan_edit', e.call, new LastPlan());
    expect(e.calls).toEqual([{ name: 'plan_edit', args: { op: 'review', document: 'ps:5' } }]);
    expect(out.text).toBe('2 warnings');

    const g = engine({ review: { content: text('ok') } });
    await planWithMindset({ op: 'review', image: 7 }, 'gimp_plan_edit', g.call, new LastPlan());
    expect(g.calls).toEqual([{ name: 'gimp_plan_edit', args: { op: 'review', image: 7 } }]);

    const marks = engine({});
    expect((await planWithMindset({ op: 'review', subject }, 'plan_edit', marks.call, new LastPlan())).isError).toBe(true);
    expect(marks.calls).toHaveLength(0);
  });

  it('refuses what it does not take, and says so before anything runs', async () => {
    const e = engine({ find: FOUND, plan: planned(5) });
    const out = await planWithMindset({ request, mindset: 'darkroom_printer', style: 'rich_bw' }, 'plan_edit', e.call, new LastPlan());
    expect(out.isError).toBe(true);
    expect(out.text).toContain('has no "mindset", "style", so nothing was planned');
    expect((await planWithMindset({ request, op: 'find' }, 'plan_edit', e.call, new LastPlan())).isError).toBe(true);
    expect(e.calls).toHaveLength(0);
    // Fields a model leaves empty are the same as not given.
    const empty = { request, style: '', editor_options: {}, story: [], subject: null };
    expect((await planWithMindset(empty, 'plan_edit', e.call, new LastPlan())).isError).toBe(false);
    expect(e.calls[1]!.args).not.toHaveProperty('story');
  });

  it('takes a switch it does not know that is off as not given', async () => {
    const e = engine({ find: FOUND, plan: planned(5) });
    expect((await planWithMindset({ request, go_ahead: false, design: false }, 'plan_edit', e.call, new LastPlan())).isError).toBe(false);
    expect(e.calls.map((c) => c.args.op)).toEqual(['find', 'plan']);
    expect(JSON.stringify(e.calls)).not.toContain('go_ahead');
    expect((await planWithMindset({ request, go_ahead: true }, 'plan_edit', e.call, new LastPlan())).text).toContain('has no "go_ahead"');
  });

  it('says what "sees" has to be, and plans nothing without it', async () => {
    const e = engine({ find: FOUND, plan: planned(5) });
    for (const sees of ['a waterfall', { a: 'waterfall' }, 3, true]) {
      const out = await planWithMindset({ request, sees }, 'plan_edit', e.call, new LastPlan());
      expect(out).toMatchObject({ isError: true, text: expect.stringMatching(/^"sees" must be a list .* so nothing was planned\.$/) });
    }
    expect(e.calls).toHaveLength(0);
  });

  it('a document id given as a number still names that photo; any other kind is refused, never dropped', async () => {
    const e = engine({ find: FOUND, plan: planned(5), review: { content: text('ok') } });
    await planWithMindset({ request, document: 1234, subject }, 'plan_edit', e.call, new LastPlan());
    await planWithMindset({ op: 'review', document: 1234 }, 'plan_edit', e.call, new LastPlan());
    expect(e.calls.slice(1).map((c) => [c.args.op, c.args.document])).toEqual([
      ['plan', '1234'],
      ['review', '1234']
    ]);
    const bad = engine({ find: FOUND, plan: planned(5) });
    for (const document of [['ps:5'], { id: 5 }, true, '   ']) {
      const out = await planWithMindset({ request, document, op: 'review' }, 'plan_edit', bad.call, new LastPlan());
      expect(out.text).toContain('so nothing was reviewed');
    }
    expect(bad.calls).toHaveLength(0);
  });

  it('both surfaces offer the marks and the review, and the prompt says plan_edit means this tool', () => {
    for (const spec of [MINDSET_TOOL_SPEC, MINDSET_TOOL_SPEC_VERBS]) {
      expect(Object.keys(spec.inputSchema.properties as object)).toEqual(expect.arrayContaining(['subject', 'story', 'op']));
    }
    expect(MINDSET_PROMPT).toContain(`says plan_edit, call ${MINDSET_TOOL}`);
  });
});

describe('the general plan, without Pro', () => {
  // The engine's own answer to a call that needs Pro.
  const free = (calls: unknown[]) => async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    const refused = { content: text('needs Pro'), structuredContent: { code: 'needs_pro' }, isError: true };
    return orGeneralPlan(refused as never, args.op, args.job) as Raw;
  };

  it('asks for no setting, and gives the plan the engine has', async () => {
    expect(GENERAL_PLAN_SPEC.name).toBe(GENERAL_PLAN_TOOL);
    expect(isChatDenied(GENERAL_PLAN_TOOL)).toBe(false);
    expect((GENERAL_PLAN_SPEC.inputSchema as { required: string[] }).required).toEqual([]);
    const calls: unknown[] = [];
    const out = await generalPlan({}, free(calls));
    expect(calls).toEqual([{ name: 'plan_edit', args: { op: 'plan' } }]);
    expect(out.isError).toBe(false);
    expect(out.text).toContain('Look first: preview the photo.');
    expect(out.text).toContain('Before calling it done');
  });

  it('plans a design as one, and passes the photo that is meant', async () => {
    const calls: unknown[] = [];
    const out = await generalPlan({ design: 'true' }, free(calls));
    expect(out.text).toContain('List every word it must carry');
    await generalPlan({ document: ' ps:5 ', design: false }, free(calls));
    expect(calls).toEqual([
      { name: 'plan_edit', args: { op: 'plan', job: 'design' } },
      { name: 'plan_edit', args: { op: 'plan', document: 'ps:5' } }
    ]);
  });

  it('passes on what the engine refuses', async () => {
    const out = await generalPlan({ document: 'ps:9' }, async () => ({ content: text('No such document.'), isError: true }));
    expect(out).toMatchObject({ isError: true, text: 'No such document.' });
  });
});

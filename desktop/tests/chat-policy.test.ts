import { describe, expect, it } from 'vitest';
import { ApprovalPolicy } from '../src/lib/chat/approvals';

const tools: Record<string, { name: string; annotations?: Record<string, boolean>; inputSchema?: unknown }> = {
  ps_get_preview: { name: 'ps_get_preview', annotations: { readOnlyHint: true } },
  ps_set_layer: { name: 'ps_set_layer', annotations: { readOnlyHint: false } },
  ps_delete_layer: { name: 'ps_delete_layer', annotations: { destructiveHint: true } },
  ps_open_document: { name: 'ps_open_document', annotations: {}, inputSchema: { type: 'object', properties: { file_path: { type: 'string' } } } },
  ps_transform_canvas: { name: 'ps_transform_canvas', annotations: {} }
};
const policy = () => new ApprovalPolicy((n) => tools[n] as never);
const call = (name: string, id = name + '-1') => ({ id, name, args: {} });
const live = () => new AbortController().signal;

describe('ApprovalPolicy', () => {
  it('lets a read-only tool run and asks for a write', () => {
    const p = policy();
    expect(p.needs(call('ps_get_preview'))).toBeNull();
    expect(p.needs(call('ps_set_layer'))).toEqual({ destructive: false, everyTime: false });
  });

  it('allow for this chat covers a plain write from then on', async () => {
    const p = policy();
    const c = call('ps_set_layer');
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-chat');
    expect(await answer).toBe(true);
    expect(p.needs(call('ps_set_layer', 'again'))).toBeNull();
  });

  it('plain allow answers yes without remembering it', async () => {
    const p = policy();
    const c = call('ps_set_layer');
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow');
    expect(await answer).toBe(true);
    expect(p.needs(call('ps_set_layer', 'again'))).not.toBeNull();
  });

  it.each(['ps_delete_layer', 'ps_open_document', 'ps_transform_canvas'])('%s is asked every time, even after allow for this chat', async (name) => {
    const p = policy();
    const c = call(name);
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-chat');
    expect(await answer).toBe(true);
    expect(p.needs(call(name, 'again'))?.everyTime).toBe(true);
  });

  it('a denied tool is never allowed for the chat and always asks', async () => {
    const p = policy();
    expect(p.needs(call('ps_execute_script'))).not.toBeNull();
    const c = call('ps_execute_script');
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-chat');
    await answer;
    expect(p.needs(call('ps_execute_script', 'again'))?.everyTime).toBe(true);
  });

  it('deny answers no', async () => {
    const p = policy();
    const c = call('ps_set_layer');
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'deny');
    expect(await answer).toBe(false);
  });

  it('stopping the turn denies the open question', async () => {
    const p = policy();
    const abort = new AbortController();
    const answer = p.ask(call('ps_set_layer'), abort.signal);
    abort.abort();
    expect(await answer).toBe(false);
  });

  it('a question asked after the turn was stopped is answered no at once', async () => {
    const p = policy();
    const abort = new AbortController();
    abort.abort();
    expect(await p.ask(call('ps_set_layer'), abort.signal)).toBe(false);
  });

  it('clear answers everything pending no and forgets the allowed tools', async () => {
    const p = policy();
    const first = call('ps_set_layer');
    const a = p.ask(first, live());
    p.decide(first.id, first.name, 'allow-chat');
    await a;
    const second = call('ps_set_layer', 'second');
    const b = p.ask(second, live());
    const third = call('ps_open_document', 'third');
    const c = p.ask(third, live());
    p.clear();
    expect(await b).toBe(false);
    expect(await c).toBe(false);
    expect(p.needs(call('ps_set_layer', 'fresh'))).not.toBeNull();
  });

  it('an answer for a call nobody asked about does nothing', () => {
    const p = policy();
    p.decide('nope', 'ps_set_layer', 'allow-chat');
    expect(p.needs(call('ps_set_layer'))).not.toBeNull();
  });

  it('asking again for the same call id answers the first one no', async () => {
    const p = policy();
    const c = call('ps_set_layer');
    const first = p.ask(c, live());
    const second = p.ask(c, live());
    expect(await first).toBe(false);
    p.decide(c.id, c.name, 'allow');
    expect(await second).toBe(true);
  });
});

describe('a call that carries a file path', () => {
  const adjust = { name: 'ps_add_adjustment_layer', annotations: { readOnlyHint: false }, inputSchema: { type: 'object', properties: { type: {}, cl_lut_name: {} } } };
  const p = () => new ApprovalPolicy(() => adjust as never);
  const plain = { id: 'a1', name: 'ps_add_adjustment_layer', args: { type: 'brightness_contrast' } };
  const lut = { id: 'a2', name: 'ps_add_adjustment_layer', args: { type: 'color_lookup', cl_lut_name: 'C:/luts/x.cube' } };

  it('everyday adjustments can still be allowed for the chat', async () => {
    const policy = p();
    const a = policy.ask(plain, live());
    policy.decide(plain.id, plain.name, 'allow-chat');
    await a;
    expect(policy.needs({ ...plain, id: 'a3' })).toBeNull();
  });

  it('a call with a LUT path always asks, even after allow for this chat', async () => {
    const policy = p();
    const a = policy.ask(plain, live());
    policy.decide(plain.id, plain.name, 'allow-chat');
    await a;
    expect(policy.needs(lut)?.everyTime).toBe(true);
    const b = policy.ask(lut, live());
    policy.decide(lut.id, lut.name, 'allow-chat');
    await b;
    expect(policy.needs({ ...lut, id: 'a4' })?.everyTime).toBe(true);
  });
});

describe('allow all tools', () => {
  it("runs every offered tool without asking in 'all' mode, and never a tool the chat isn't offered", () => {
    const p = new ApprovalPolicy((n) => tools[n] as never, () => 'all');
    for (const name of ['ps_set_layer', 'ps_delete_layer', 'ps_open_document', 'ps_transform_canvas']) {
      expect(p.needs(call(name))).toBeNull();
    }
    expect(p.needs(call('ps_execute_script'))).toEqual({ destructive: true, everyTime: true });
    expect(p.needs(call('ps_batch'))).toEqual({ destructive: true, everyTime: true });
  });

  it('switches with the setting and answers open questions yes', async () => {
    let mode: 'all' | 'risky' = 'risky';
    const p = new ApprovalPolicy((n) => tools[n] as never, () => mode);
    expect(p.needs(call('ps_delete_layer'))).not.toBeNull();
    const waiting = [p.ask(call('ps_delete_layer'), live()), p.ask(call('ps_set_layer'), live())];
    mode = 'all';
    p.allowAllPending();
    expect(await Promise.all(waiting)).toEqual([true, true]);
    expect(p.needs(call('ps_delete_layer'))).toBeNull();
  });
});

describe('the approvals setting', () => {
  it("defaults to 'all' and reads only the two known values", async () => {
    const { parseSettings, DEFAULT_SETTINGS } = await import('../src/lib/chat/settings.svelte');
    expect(DEFAULT_SETTINGS.approvals).toBe('all');
    expect(parseSettings(JSON.stringify({ approvals: 'risky' })).approvals).toBe('risky');
    expect(parseSettings(JSON.stringify({ approvals: 'never' })).approvals).toBe('all');
  });
});

describe('plan mode', () => {
  it('offers only tools that cannot change anything', async () => {
    const { isLookOnly } = await import('../src/lib/chat/tools');
    expect(isLookOnly(tools.ps_get_preview as never)).toBe(true);
    expect(isLookOnly(tools.ps_set_layer as never)).toBe(false);
    expect(isLookOnly(tools.ps_delete_layer as never)).toBe(false);
    expect(isLookOnly({ annotations: { readOnlyHint: true, destructiveHint: true } } as never)).toBe(false);
    expect(isLookOnly(undefined)).toBe(false);
  });

  it('refuses a changing call when the turn is in Plan mode or the person switched to it, and never a look-only one', async () => {
    const { planRefuses } = await import('../src/lib/chat/tools');
    const change = tools.ps_set_layer as never;
    const look = tools.ps_get_preview as never;
    expect(planRefuses(change, 'plan', 'plan')).toBe(true);
    expect(planRefuses(change, 'edit', 'plan')).toBe(true);
    expect(planRefuses(change, 'plan', 'edit')).toBe(true);
    expect(planRefuses(change, 'edit', 'edit')).toBe(false);
    expect(planRefuses(look, 'plan', 'plan')).toBe(false);
    expect(planRefuses({ name: 'ps_plan_edit' }, 'plan', 'plan')).toBe(false);
    // A tool the engine doesn't list is treated as one that could change the photo.
    expect(planRefuses(undefined, 'plan', 'plan')).toBe(true);
  });

  it('lets the chat edit, and so plans without a check-in, only when the turn and the person are both in Edit', async () => {
    const { isEditing } = await import('../src/lib/chat/tools');
    expect(isEditing('edit', 'edit')).toBe(true);
    expect(isEditing('edit', 'plan')).toBe(false);
    expect(isEditing('plan', 'edit')).toBe(false);
    expect(isEditing('plan', 'plan')).toBe(false);
  });

  it('tells the assistant to look and propose in plan mode, which a note on the user message switches on', async () => {
    const { systemPrompt, modeNote } = await import('../src/lib/chat/prompt');
    const p = systemPrompt({ canSeeImages: true, editor: 'Photoshop' });
    expect(p).toContain('In Plan mode you can only look');
    expect(p).toContain('Go ahead');
    expect(p).toContain('the chat starts in Edit mode');
    expect(modeNote('plan')).toContain('Plan mode is on now');
    expect(modeNote('edit')).toContain('Edit mode is on now');
  });

  it('scopes the assistant to design of every kind, video and layouts included, and declines only non-design requests', async () => {
    const { systemPrompt } = await import('../src/lib/chat/prompt');
    for (const editor of ['Photoshop', 'GIMP'] as const) {
      const p = systemPrompt({ canSeeImages: true, editor });
      expect(p).toContain('design studio');
      expect(p).toMatch(/videos \(reels/);
      expect(p).toContain('graphic design and layouts');
      expect(p).toContain('the video tool for videos');
      expect(p).toContain('never call it outside');
      expect(p).toContain('finance');
      expect(p).not.toMatch(/Scope: photo editing/);
    }
  });
});

describe('what the person sees', () => {
  it('sends a before and after to the comparison the chat shows in full, and never writes a stand-in for a picture', async () => {
    const { systemPrompt } = await import('../src/lib/chat/prompt');
    for (const editor of ['Photoshop', 'GIMP', null] as const) {
      const p = systemPrompt({ canSeeImages: true, editor });
      expect(p).toContain('Never write [image]');
      expect(p).toContain('no tool names and no document ids');
      expect(p).not.toContain('the tool you would use');
      // Only the verbs have it: with one editor's older tools there is no compare to name.
      expect(p.includes('compare op=before_after with include_previews=true')).toBe(editor === null);
      expect(p.includes('the app shows the newest picture of the whole photo or design above your reply')).toBe(editor === null);
    }
  });
});

describe('what the chat never makes', () => {
  it('names what it declines and the everyday work it does not, for every editor', async () => {
    const { systemPrompt } = await import('../src/lib/chat/prompt');
    for (const editor of ['Photoshop', 'GIMP', null] as const)
      for (const canSeeImages of [true, false]) {
        const p = systemPrompt({ canSeeImages, editor });
        for (const words of [
          'anything sexual with someone who is or looks under 18',
          'making a real person look nude or sexual',
          'a picture, a video or a sound meant to make others believe',
          'to harass or threaten someone',
          'a fake ID, certificate or other official paper',
          'passed off as real',
          'taking a watermark off a photo that is not theirs',
          'Use no tool for these',
          // Without this half a model turns away ordinary photos of people.
          'ordinary work, and you do it without a remark: portraits, swimwear',
          'medical and news photos',
          "the user's own logo",
        ])
          expect(p).toContain(words);
      }
  });
});

describe('how strong an edit is', () => {
  it('asks for a natural photo, with small amounts, and for more only when the person does', async () => {
    const { systemPrompt } = await import('../src/lib/chat/prompt');
    for (const editor of ['Photoshop', 'GIMP', null] as const)
      for (const canSeeImages of [true, false]) {
        const p = systemPrompt({ canSeeImages, editor });
        for (const words of [
          'nobody sees that it was edited',
          'is a small step: warmth 800 to 1000 kelvin above where the photo is now',
          'counts from 6500, so 7300 to 7500',
          'light by 0.2 to 0.3 stops, vibrance 10.',
          'clearly too dark, too bright or has a color cast gets what it needs',
          'Go strong only when they ask for it',
          'Moves on a photo add up: clarity 15 and sharpening of 40 percent are plenty, and each is made once',
          'The amounts in a plan are the most to use',
          'only where the photo still looks flat, and once',
          'compare it with the original, by the histogram if you cannot see it',
          'turned plain white, edges have halos, a sky or grass looks neon, skin or fur looks orange'
        ])
          expect(p).toContain(words);
      }
  });
});

describe('plan mode tool list', () => {
  it('includes listing documents and the mindset planner, never a tool that can save or delete', async () => {
    const { isLookOnly } = await import('../src/lib/chat/tools');
    expect(isLookOnly({ name: 'ps_document', annotations: { idempotentHint: true } } as never)).toBe(true);
    expect(isLookOnly({ name: 'ps_plan_edit', annotations: { readOnlyHint: false, destructiveHint: false } } as never)).toBe(true);
    expect(isLookOnly({ name: 'ps_my_mindset', annotations: { readOnlyHint: false, destructiveHint: true } } as never)).toBe(false);
  });
});

// The checklist of an edit in the chat: which tools and words each plan and model gets, and what reaches the engine.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));

import { CHECK_SPEC, checkEdit, checklistPrompt, engineList, keepList, listSpec, withList } from '../src/lib/chat/checklist';
import { chat } from '../src/lib/chat/chat.svelte';
import { describeCall } from '../src/lib/chat/describe';
import { GENERAL_PLAN_SPEC, LastPlan, MINDSET_TOOL_SPEC_VERBS, generalPlan, planWithMindset } from '../src/lib/chat/preplan';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import { accountModels } from '../src/lib/account-models.svelte';
import { MENU } from './account-list';
import { connectLinkState } from '../src/lib/connect-state.svelte';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { CORE_VERBS } from '../../src/verbs/catalog';
import { checkVerbArgs } from '../../src/verbs/check-args';
import { CHECKLIST_FIELD } from '../../src/verbs/plan/checklist';

type Args = Record<string, unknown>;
const LIST = CHECKLIST_FIELD as Args;
const POINTS = [{ goal: 'The cup is white', check: 'neutral', region: [10, 10, 90, 90] }];
const PLAN_EDIT = CORE_VERBS.find((v) => v.name === 'plan_edit')!;

/** An engine that answers each call by what it was asked, and refuses what the real one would. */
function fakeEngine() {
  const sent: Args[] = [];
  const call = async (name: string, args: Args) => {
    expect(name).toBe('plan_edit');
    if (!args.mindset) checkVerbArgs(PLAN_EDIT, args.op as string, args);
    sent.push(args);
    const text =
      args.op === 'find' ? 'found' : args.op === 'review' ? 'THE CHECK' : args.checklist && !args.job && !args.mindset ? 'KEPT\nONLY THESE' : 'THE PLAN';
    return {
      content: [{ type: 'text', text }],
      structuredContent:
        args.op === 'find' ? { suggestions: [{ mindset: 'explorer', name: 'The Explorer' }] } : text.startsWith('KEPT') ? { next: 'ONLY THESE' } : { document: 'ps:1' }
    };
  };
  return { sent, call };
}

describe('the two tools', () => {
  it('ask for the points as the engine takes them, and need how to check each', () => {
    const { inputSchema } = listSpec(LIST) as unknown as { inputSchema: { required: string[]; properties: { points: { items: Args; maxItems: number } } } };
    expect(inputSchema.required).toEqual(['points']);
    const engineItems = LIST.items as { properties: Args };
    expect(inputSchema.properties.points.items).toEqual({ ...engineItems, required: ['goal', 'check'] });
    expect(inputSchema.properties.points.maxItems).toBe(LIST.maxItems);
    expect(CHECK_SPEC.inputSchema.required).toEqual([]);
  });

  it('hand the list in, for one photo, several, or the one that is open', async () => {
    const { sent, call } = fakeEngine();
    expect((await keepList({ points: POINTS }, call)).text).toContain('KEPT');
    await keepList({ points: POINTS, documents: ['ps:5'] }, call);
    await keepList({ points: POINTS, documents: ['ps:5', 'ps:6'] }, call);
    await keepList({ checklist: POINTS, document: 'ps:7' }, call);
    const base = { op: 'plan', checklist: POINTS };
    expect(sent).toEqual([base, { ...base, document: 'ps:5' }, { ...base, documents: ['ps:5', 'ps:6'] }, { ...base, document: 'ps:7' }]);
  });

  it('read the ids however they are written, and refuse what is no id', async () => {
    const { sent, call } = fakeEngine();
    for (const documents of ['ps:5, ps:6', '["ps:5","ps:6"]', ['ps:5', '', 'ps:6']]) await checkEdit({ documents }, call);
    expect(sent).toEqual(Array(3).fill({ op: 'review', documents: ['ps:5', 'ps:6'] }));
    for (const documents of [[''], [], null]) await checkEdit({ documents }, call);
    expect(sent.slice(3)).toEqual(Array(3).fill({ op: 'review' }));
    for (const documents of [[{ id: 'ps:5' }], ['ps:5', { id: 'ps:6' }], { id: 'ps:5' }]) {
      expect((await checkEdit({ documents }, call)).isError).toBe(true);
      expect((await keepList({ points: POINTS, documents }, call)).isError).toBe(true);
    }
    expect(sent).toHaveLength(6);
  });

  it('pass on a picture of each of four photos', async () => {
    const image = { type: 'image', mimeType: 'image/jpeg', data: 'AAAA' };
    const out = await checkEdit({ documents: ['ps:1', 'ps:2', 'ps:3', 'ps:4'] }, async () => ({ content: [image, image, image, image] }));
    expect(out.images).toHaveLength(4);
  });

  it('refuse a list with nothing in it without asking the engine', async () => {
    const { sent, call } = fakeEngine();
    for (const points of [undefined, [], '', null]) expect((await keepList({ points }, call)).isError).toBe(true);
    expect(sent).toEqual([]);
  });

  it('check the edit, and pass on what the engine refuses', async () => {
    const { sent, call } = fakeEngine();
    expect((await checkEdit({}, call)).text).toBe('THE CHECK');
    await checkEdit({ documents: ['ps:5'] }, call);
    expect(sent).toEqual([{ op: 'review' }, { op: 'review', document: 'ps:5' }]);
    const refused = await checkEdit({}, async () => ({ content: [{ type: 'text', text: 'Nothing is open.' }], isError: true }));
    expect(refused).toMatchObject({ isError: true, text: 'Nothing is open.' });
  });

  it('are named in plain words on their cards', () => {
    expect(describeCall('edit_checklist', { points: POINTS }, { doc: 'boat.jpg' })).toBe('List what you asked for on boat.jpg');
    expect(describeCall('check_edit', { documents: ['ps:1', 'ps:2'] }, { doc: 'boat.jpg' })).toBe('Check the edit on 2 photos');
  });
});

describe('a plan with the list', () => {
  it('has the list as a field it needs, beside its own', () => {
    for (const spec of [MINDSET_TOOL_SPEC_VERBS, GENERAL_PLAN_SPEC]) {
      const schema = withList(spec, LIST).inputSchema as { required: string[]; properties: Args };
      expect(schema.required).toEqual([...(spec.inputSchema.required as string[]), 'checklist']);
      expect(Object.keys(schema.properties)).toEqual([...Object.keys(spec.inputSchema.properties as object), 'checklist']);
      expect(spec.inputSchema.properties).not.toHaveProperty('checklist');
    }
  });

  it('keeps the list beside the general plan, which then is not told to do nothing else', async () => {
    const { sent, call } = fakeEngine();
    const out = await generalPlan({ document: 'ps:5' }, call, POINTS);
    expect(sent).toEqual([
      { op: 'plan', document: 'ps:5' },
      { op: 'plan', checklist: POINTS, document: 'ps:5' }
    ]);
    expect(out.text).toMatch(/^KEPT\n.*each has to be met[^]*THE PLAN$/);
    expect(out.text).not.toContain('ONLY THESE');
  });

  it('says it plainly when the list was not kept', async () => {
    const out = await generalPlan(
      {},
      async (_name, args) =>
        args.checklist ? { isError: true, content: [{ type: 'text', text: 'Nothing is open.' }] } : { content: [{ type: 'text', text: 'THE PLAN' }] },
      POINTS
    );
    expect(out.isError).toBe(false);
    expect(out.text).toMatch(/^The checklist was NOT kept.*edit_checklist.*Nothing is open\.\n\nTHE PLAN$/);
  });

  it('sends the list of a new design with its plan', async () => {
    const { sent, call } = fakeEngine();
    await generalPlan({ design: true }, call, POINTS);
    expect(sent).toEqual([{ op: 'plan', job: 'design', checklist: POINTS }]);
  });

  it('sends it with a mindset once, and not when only the subject is marked', async () => {
    const { sent, call } = fakeEngine();
    const last = new LastPlan();
    const plan = (args: Args) => planWithMindset({ request: 'make it better', ...args }, 'plan_edit', call, last, false, undefined, POINTS);
    await plan({});
    await plan({ subject: [1, 2, 3, 4] });
    expect(sent.map((a) => [a.op, a.checklist])).toEqual([
      ['find', undefined],
      ['plan', POINTS],
      ['plan', undefined]
    ]);
  });

  it('sends another list with a mark, and says what the engine made of it', async () => {
    const sent: Args[] = [];
    const call = async (_name: string, args: Args) => {
      sent.push(args);
      if (args.op === 'find') return { structuredContent: { suggestions: [{ mindset: 'explorer', name: 'The Explorer' }] } };
      const kept = args.checklist ? [{ type: 'text', text: 'KEPT. First: look at the region again.' }] : [];
      return { content: [{ type: 'text', text: 'THE PLAN' }, ...kept], structuredContent: { document: 'ps:1' } };
    };
    const last = new LastPlan();
    const plan = (args: Args, list: unknown) => planWithMindset({ request: 'make it better', ...args }, 'plan_edit', call, last, false, undefined, list);
    const more = [...POINTS, { goal: 'Cropped square', check: 'shape', value: '1:1' }];
    await plan({}, POINTS);
    const out = await plan({ request: 'better, and square', subject: [1, 2, 3, 4] }, more);
    expect(out.text).toMatch(/^Marked the subject\..*\n\nKEPT\. First: look at the region again\.$/);
    expect((await plan({ subject: [1, 2, 3, 5] }, more)).text).not.toContain('KEPT');
    await plan({ subject: [1, 2, 3, 6] }, undefined);
    await plan({ subject: [1, 2, 3, 7] }, more);
    expect(sent.slice(1).map((a) => a.checklist)).toEqual([POINTS, more, undefined, undefined, undefined]);
  });
});

describe('the chat', () => {
  const inside = chat as unknown as {
    runTool(c: { id: string; name: string; args: Args }, s: AbortSignal, m: string): Promise<{ text: string }>;
    needsApproval(c: { id: string; name: string; args: Args }): Promise<unknown>;
  };
  const run = (name: string, args: Args, mode = 'edit') => inside.runTool({ id: '1', name, args }, new AbortController().signal, mode);

  function be(plan: 'free' | 'pro', keepsLists = true) {
    edition.license = (plan === 'pro' ? { activated: true, entitled: true, reason: 'ok' } : { activated: false, entitled: false, reason: 'no-license' }) as never;
    engine.status = 'ready';
    engine.tools = ['open_photo', 'plan_edit', 'layer', ...(plan === 'pro' ? ['make_graphic', 'make_video', 'make_sound'] : [])].map((name) => ({
      name,
      family: name === 'plan_edit' ? 'mindsets' : 'photos',
      description: name,
      inputSchema: { type: 'object', properties: name === 'plan_edit' && keepsLists ? { checklist: LIST } : {} },
      annotations: { readOnlyHint: name === 'plan_edit' }
    }));
    engine.toolNames = engine.tools.map((t) => t.name);
  }

  /** What one turn sends the model: the names of its tools, and its instructions. */
  async function sent(model: 'inkling' | 'haiku'): Promise<string> {
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = model as never;
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    let request = '';
    invoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'account_chat') return null;
      request = JSON.stringify(args);
      return { status: 400, body: { error: { code: 'stop', message: 'stop' } }, credits_left: 3 };
    });
    await chat.send('Make the cup white');
    return request;
  }

  beforeEach(() => {
    invoke.mockReset().mockResolvedValue(null);
    chat.clear();
    connectLinkState.status = { linked: true, message: null } as never;
    aiSettings.provider = 'editmamei';
    aiSettings.approvals = 'risky';
    accountModels.menu = MENU;
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ['free', 'inkling', 'general_plan'],
    ['free', 'haiku', 'general_plan'],
    ['pro', 'inkling', 'plan_with_mindset'],
    ['pro', 'haiku', 'plan_edit']
  ] as const)('has the list and the check on %s with %s, and sends an open request to %s', async (plan, model, planner) => {
    be(plan);
    const request = await sent(model);
    expect(request).toContain('"name":"edit_checklist"');
    expect(request).toContain('"name":"check_edit"');
    expect(request).toContain('Every edit of a photo or a design starts with a checklist and ends with a check');
    expect(request).toContain(`call ${planner} with the points as its checklist`);
  });

  it('has neither with an engine that keeps no lists', async () => {
    be('free', false);
    expect(engineList(engine.tools)).toBeNull();
    expect(await sent('inkling')).not.toMatch(/edit_checklist|check_edit/);
    await expect(run('edit_checklist', { points: POINTS })).rejects.toThrow('not available');
    await expect(run('check_edit', {})).rejects.toThrow('not available');
  });

  it('runs both without asking, in Plan mode too', async () => {
    be('free');
    const { sent: calls, call } = fakeEngine();
    vi.spyOn(engine, 'proxyCall').mockImplementation((async (p: { name: string; arguments: Args }) => call(p.name, p.arguments)) as never);
    for (const name of ['edit_checklist', 'check_edit']) {
      const args = name === 'check_edit' ? {} : { points: POINTS };
      expect(await inside.needsApproval({ id: '1', name, args })).toBeNull();
      for (const mode of ['edit', 'plan']) await run(name, args, mode);
    }
    expect(calls.map((c) => c.op)).toEqual(['plan', 'plan', 'review', 'review']);
  });

  it('passes the list of a planning tool on', async () => {
    const { sent: calls, call } = fakeEngine();
    vi.spyOn(engine, 'proxyCall').mockImplementation((async (p: { name: string; arguments: Args }) => call(p.name, p.arguments)) as never);
    be('free');
    await run('general_plan', { checklist: POINTS });
    be('pro');
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'inkling' as never;
    await run('plan_with_mindset', { request: 'make it better', checklist: POINTS });
    expect(calls.filter((c) => c.checklist).map((c) => [c.mindset, c.checklist])).toEqual([
      [undefined, POINTS],
      ['explorer', POINTS]
    ]);
  });

  it('plans the request of the next message afresh, with its own list, also when it marks the subject', async () => {
    be('pro');
    const { sent: calls, call } = fakeEngine();
    vi.spyOn(engine, 'proxyCall').mockImplementation((async (p: { name: string; arguments: Args }) => call(p.name, p.arguments)) as never);
    const next = [{ goal: 'Black and white', check: 'look' }];
    const subject = [1, 2, 3, 4];
    await sent('inkling');
    await run('plan_with_mindset', { request: 'make it better', checklist: POINTS });
    await run('plan_with_mindset', { request: 'improve this photo', subject, checklist: POINTS });
    await sent('inkling');
    await run('plan_with_mindset', { request: 'moody black and white', document: 'ps:1', subject, checklist: next });
    expect(calls.map((c) => [c.op, c.checklist])).toEqual([
      ['find', undefined],
      ['plan', POINTS],
      ['plan', undefined],
      ['find', undefined],
      ['plan', next]
    ]);
  });
});

describe('the words about it', () => {
  it('say what stands for the engine’s own tool where the model does not have it', () => {
    expect(checklistPrompt('general_plan')).toContain('says plan_edit with checklist, call edit_checklist');
    expect(checklistPrompt('plan_edit')).not.toContain('says plan_edit');
    expect(checklistPrompt(null)).not.toContain('left it open');
  });
});

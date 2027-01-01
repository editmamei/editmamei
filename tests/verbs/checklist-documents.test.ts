/** Checklists where several documents are open: each keeps its own, and an answer names whose it is. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { generalPlan } from '@editmamei/verbs/general-plan.ts';
import { planEdit } from '@editmamei/verbs/plan/plan-edit.ts';
import type { BindContext, EditorAdapter, EditorId } from '@editmamei/verbs/types.ts';
import { GRAY, jpeg, PURPLE, WHITE, YELLOW } from '../fixtures/color-fields.ts';
import { verbNamed, type Args } from './probe.ts';

const CUP = { goal: 'The cup is white', check: 'neutral', region: [1000, 250, 2000, 750] };
const TITLE = { goal: 'The title', check: 'words', value: 'Harbor Night' };
const did = (sc: Args = {}): ToolResult => ({
  content: [{ type: 'text', text: 'done' }],
  structuredContent: sc,
});
const textOf = (r: ToolResult): string =>
  (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');

interface Doc {
  photo: Buffer;
  size: { width: number; height: number };
  texts: { name: string; words: string }[];
}

describe('several open documents', () => {
  let docs: Map<string, Doc>;
  let engine: VerbEngine;
  let chat: string | undefined;
  let next: number;
  /** Whether the editor's documents belong to one conversation, so that two can use one id. */
  let ownDocuments = false;
  /** What the editor answers, for now, when it is asked about a document it has open. */
  let busy: string | undefined;
  /** The one document it answers so about. All of them when undefined. */
  let busyWith: string | undefined;
  /** What the editor answers, for now, when it is to turn to a document. */
  let stuck: string | undefined;
  /** Whether the editor can't list its documents, for now. */
  let unlisted = false;
  /** Runs while the engine reads a document's size. */
  let meanwhile: (() => Promise<unknown>) | undefined;

  const PREFIX: Partial<Record<EditorId, string>> = {
    photoshop: 'ps',
    photocraft: 'pc',
    gimp: 'gimp',
  };
  const add = (size = { width: 2000, height: 1000 }): string => {
    const id = String(next++);
    docs.set(id, { photo: jpeg(GRAY, YELLOW), size, texts: [] });
    return id;
  };

  function start(editor: 'photoshop' | 'photocraft' | 'gimp'): void {
    docs = new Map();
    chat = 'one';
    next = 1;
    ownDocuments = false;
    busy = undefined;
    busyWith = undefined;
    stuck = undefined;
    unlisted = false;
    meanwhile = undefined;
    const run = (f: (a: Args, d: Doc, ctx: BindContext) => ToolResult) => ({
      run: async (a: Args, ctx: BindContext) => {
        const d = docs.get(ctx.doc?.id ?? '');
        return d
          ? f(a, d, ctx)
          : { isError: true, content: [{ type: 'text' as const, text: 'gone' }] };
      },
    });
    const opens = { run: async () => did({ document: `${PREFIX[editor]}:${add()}` }) };
    const adapter: EditorAdapter = {
      editor,
      presenceTool: 'there',
      documentsPerConversation: () => ownDocuments,
      listDocuments: async () => {
        if (unlisted) throw new Error('no answer');
        return [...docs.keys()].map((id) => ({ id, name: id, active: false }));
      },
      focus: async () => {
        if (stuck !== undefined) throw new Error(stuck);
      },
      bindings: {
        open_photo: { default: opens },
        new_canvas: { default: opens },
        close_photo: {
          default: run((_a, _d, ctx) => {
            docs.delete(ctx.doc!.id);
            return did();
          }),
        },
        preview: {
          default: run((_a, d) => ({
            content: [{ type: 'image', data: d.photo.toString('base64'), mimeType: 'image/jpeg' }],
          })),
        },
        inspect: {
          document: {
            run: async (_a: Args, ctx: BindContext) => {
              const f = meanwhile;
              meanwhile = undefined;
              await f?.();
              if (busy !== undefined && (busyWith ?? ctx.doc!.id) === ctx.doc!.id)
                return { isError: true, content: busy ? [{ type: 'text', text: busy }] : [] };
              const d = docs.get(ctx.doc!.id);
              return d ? did(d.size) : { isError: true, content: [] };
            },
          },
          layers: run((_a, d) =>
            did({
              layers: d.texts.map((t) => ({
                name: t.name,
                is_text_layer: true,
                text: t.words,
                offsets: { x: 10, y: 10 },
                width: 50,
                height: 20,
              })),
            })
          ),
        },
        history: {
          restore: run((_a, d) => {
            const id = add(d.size);
            docs.set(id, d);
            return did({ document: `${PREFIX[editor]}:${id}` });
          }),
        },
        add_adjustment: { curves: run(() => did()) },
        text: { create: run(() => did()) },
        export_photo: { default: run(() => did()) },
      },
    };
    engine = new VerbEngine({
      adapters: [adapter],
      invoke: async () => did(),
      has: () => true,
      previewsAllowed: () => true,
      sessionKey: () => chat,
    });
  }
  beforeEach(() => start('photoshop'));

  const call = (verb: string, args: Args = {}) => engine.call(verbNamed(verb), args);
  const plan = (args: Args) => planEdit(engine, args, async (a) => generalPlan(a.op));
  const open = async (verb = 'open_photo') => {
    const r = await call(
      verb,
      verb === 'new_canvas' ? { width: 100, height: 50 } : { file_path: 'C:/a.jpg' }
    );
    expect(r.isError, textOf(r)).toBeFalsy();
    return String(r.structuredContent!.document);
  };
  const curves = (document: string) =>
    call('add_adjustment', {
      document,
      type: 'curves',
      points: [
        [0, 0],
        [255, 255],
      ],
    });
  const save = (document: string) => call('export_photo', { document, file_path: 'C:/out/a.jpg' });
  const goals = (r: ToolResult): string[] => {
    const critic = r.structuredContent?.critic as { checklist: { goal: string }[] } | undefined;
    return (critic?.checklist ?? []).map((p) => p.goal);
  };

  it('says why an open document could not be read, and only calls one that is gone not open', async () => {
    const a = await open();
    const unread = `The checklist was not kept: ${a} could not be read just now.`;
    // The editor may give no reason, or not be able to list its documents either.
    for (const [said, lists] of [
      ['The editor is printing.', true],
      ['The editor is printing.', false],
      ['', true],
    ] as const) {
      busy = said;
      unlisted = !lists;
      const r = await plan({ document: a, checklist: [CUP] });
      expect(r).toMatchObject({ isError: true, structuredContent: { code: 'edit_failed' } });
      expect(textOf(r)).toContain(`${unread} ${said}`.trim());
      expect(textOf(r)).not.toContain('No open document');
    }
    unlisted = false;
    // Of a set, the one that can't be read is named.
    const b = await open();
    busy = 'The editor is printing.';
    busyWith = '2';
    const set = await plan({ documents: [a, b], checklist: [CUP] });
    expect(textOf(set)).toContain(`The checklist was not kept: ${b} could not be read just now.`);
    busyWith = undefined;
    docs.clear();
    const gone = await plan({ document: a, checklist: [CUP] });
    expect(gone).toMatchObject({ isError: true, structuredContent: { code: 'no_document' } });
    expect(textOf(gone)).toContain(`No open document is "${a}"`);
  });

  it('says why the editor could not turn to an open document', async () => {
    const a = await open();
    stuck = 'A dialog is open.';
    const named = await plan({ document: a, checklist: [CUP] });
    expect(named).toMatchObject({ isError: true, structuredContent: { code: 'edit_failed' } });
    expect(textOf(named)).toContain(`${a} could not be read just now. A dialog is open.`);
    // The one in use, which the call does not name.
    const inUse = await plan({ checklist: [CUP] });
    expect(inUse).toMatchObject({ isError: true, structuredContent: { code: 'edit_failed' } });
    docs.clear();
    const gone = await plan({ document: a, checklist: [CUP] });
    expect(gone).toMatchObject({ isError: true, structuredContent: { code: 'no_document' } });
  });

  it('are planned with their list alone where each point can be measured, also when a job is named', async () => {
    const a = await open();
    const asked: Args[] = [];
    const plans = (args: Args) =>
      planEdit(engine, { op: 'plan', document: a, ...args }, async (rest) => {
        asked.push(rest);
        return did({ guidance: 'the cast' });
      });
    const DARKER = { goal: 'Darker', check: 'darker' };
    const LOOK = { goal: 'It looks nicer', check: 'look' };
    const alone = await plans({ job: 'portrait', checklist: [CUP, DARKER] });
    expect(asked).toEqual([]);
    expect(alone.structuredContent).not.toHaveProperty('guidance');
    expect((alone.structuredContent!.checklist as unknown[]).length).toBe(2);
    expect(textOf(alone)).toMatch(/Make these edits and nothing else.*lists the mindsets/s);
    const b = await open();
    for (const args of [
      { job: 'food', checklist: JSON.stringify([CUP]) },
      { job: 'food', checklist: [CUP], op: undefined },
      { job: 'food', checklist: [CUP], document: undefined, documents: [a, b] },
    ])
      expect((await plans(args)).structuredContent).not.toHaveProperty('guidance');
    expect(asked).toEqual([]);
    expect(textOf(await plans({ checklist: [CUP] }))).not.toContain('lists the mindsets');
    const misspelled = await plans({ job: 'portrait', checklist: [CUP], subjekt: [1, 2, 3, 4] });
    expect(misspelled).toMatchObject({
      isError: true,
      structuredContent: { code: 'unsupported_field' },
    });
    expect(textOf(misspelled)).toContain('subjekt');
    for (const args of [
      { job: 'portrait', checklist: [CUP, LOOK] },
      { job: 'portrait', checklist: [{ goal: 'It looks nicer' }] },
      { job: 'portrait' },
      { job: 'design', checklist: [TITLE] },
      { job: 'Design', checklist: [TITLE] },
      { job: 'wedings', checklist: [CUP] },
      { op: 'find', request: 'nicer', job: 'portrait', checklist: [CUP] },
      { mindset: 'documentarian', checklist: [CUP] },
      { my_mindset: 'mine', job: 'portrait', checklist: [CUP] },
    ]) {
      const before = asked.length;
      const r = await plans(args);
      expect(asked.length, JSON.stringify(args)).toBe(before + 1);
      expect(r.structuredContent).toMatchObject({ guidance: 'the cast' });
    }
  });

  it('keep a list each', async () => {
    const [a, b] = [await open(), await open()];
    await plan({ document: a, checklist: [CUP] });
    await plan({ document: b, checklist: [{ goal: 'Brighter', check: 'brighter' }] });
    expect(goals(await save(a))).toEqual(['The cup is white']);
    expect(goals(await save(b))).toEqual(['Brighter']);
  });

  it('say what each list is checked for, by the id of its document', async () => {
    const [a, b, c] = [await open(), await open(), await open()];
    await plan({ document: a, checklist: [CUP, { goal: 'Nicer' }] });
    await plan({ document: b, checklist: [{ goal: 'Brighter', check: 'brighter' }] });
    expect(engine.askedChecks(a)).toEqual(['neutral', 'look']);
    expect(engine.askedChecks(b)).toEqual(['brighter']);
    expect(engine.askedChecks(c)).toEqual([]);
    await plan({ document: a, checklist: [{ goal: 'Darker', check: 'darker' }] });
    expect(engine.askedChecks(a)).toEqual(['darker']);
    for (const none of ['ps:99', 'nowhere:1', '']) expect(engine.askedChecks(none)).toEqual([]);
  });

  it('say what must stay as it was with or without its place', async () => {
    const a = await open();
    const stays = { goal: 'The wall stays as it is', check: 'kept' };
    const r = await plan({
      document: a,
      checklist: [stays, { goal: 'Brighter', check: 'brighter' }],
    });
    expect(engine.askedChecks(a)).toEqual(['kept', 'brighter']);
    expect(textOf(r)).toContain(
      '1. The wall stays as it is (kept, by eye)\n2. Brighter (brighter)'
    );
    expect(r.structuredContent).toMatchObject({
      checklist: [{ check: 'look', wanted: 'kept' }, { check: 'brighter' }],
      next: expect.stringContaining('With a region, point 1 can be measured too.'),
    });
    expect(textOf(await plan({ document: a, op: 'review' }))).toContain(
      'Judge by eye: The wall stays as it is'
    );
    const placed = await plan({
      document: a,
      checklist: [{ ...stays, region: [1000, 250, 2000, 750] }],
    });
    expect(engine.askedChecks(a)).toEqual(['kept']);
    expect(textOf(placed)).toContain('1. The wall stays as it is (kept)');
    expect(textOf(placed)).not.toContain('With a region');
    const cup = { goal: 'The cup is white', check: 'neutral' };
    const both = await plan({ document: a, checklist: [stays, cup] });
    expect(engine.askedChecks(a)).toEqual(['kept', 'neutral']);
    expect(textOf(both)).toContain('With a region, points 1, 2 can be measured too.');
  });

  it('keep what must stay as it was on the way to a document, and ask for no place on an empty page', async () => {
    const stays = { goal: 'The logo stays as it is', check: 'kept' };
    expect(textOf(await plan({ checklist: [stays] }))).not.toContain('With a region');
    const a = await open();
    await curves(a);
    expect(engine.askedChecks(a)).toEqual(['kept']);
    const page = await open('new_canvas');
    expect(textOf(await plan({ document: page, checklist: [stays] }))).not.toContain(
      'With a region'
    );
    expect(engine.askedChecks(page)).toEqual(['kept']);
  });

  it('compare a place given to one photo of a set with that photo before its edit', async () => {
    const [a, b] = [await open(), await open()];
    const stays = { goal: 'The wall stays as it is', check: 'kept' };
    await plan({ documents: [a, b], checklist: [stays] });
    docs.get('2')!.photo = jpeg([90, 90, 90], [90, 90, 90]);
    await curves(b);
    await plan({ document: b, checklist: [{ ...stays, region: [0, 0, 800, 1000] }] });
    const said = textOf(await save(b));
    expect(said).toContain('Not met: The wall stays as it is (it has changed)');
    // It is still one of the set.
    expect(said).toContain('goes with the first photo of the set');
  });

  it('say it of the list of this conversation where two have a document with one id', async () => {
    start('photocraft');
    ownDocuments = true;
    const a = await open();
    await plan({ document: a, checklist: [CUP] });
    chat = 'two';
    expect(engine.askedChecks(a)).toEqual([]);
    await plan({ document: a, checklist: [{ goal: 'Brighter', check: 'brighter' }] });
    expect(engine.askedChecks(a)).toEqual(['brighter']);
    chat = 'one';
    expect(engine.askedChecks(a)).toEqual(['neutral']);
    chat = undefined;
    expect(engine.askedChecks(a)).toEqual([]);
  });

  it('does not take a fault for a photo that nothing was asked of', async () => {
    const a = await open();
    vi.spyOn(engine.plans, 'asked').mockImplementation(() => {
      throw new TypeError('broken');
    });
    expect(() => engine.askedChecks(a)).toThrow('broken');
  });

  it('share one list, also when they are named in one text, and are held against the first', async () => {
    const [a, b] = [await open(), await open()];
    const kept = await plan({ documents: JSON.stringify([a, b]), checklist: [CUP] });
    expect(kept.structuredContent).toMatchObject({ documents: [a, b] });
    docs.get('2')!.photo = jpeg([90, 90, 90], [90, 90, 90]);
    await curves(b);
    await save(a);
    const beside = textOf(await save(b));
    expect(beside).toMatch(/goes with the first photo of the set\. \(it is darker/);
    // Two scenes may look apart, so it is nothing to fix.
    expect(beside).not.toContain('Fix what is off');
    expect(textOf(await save(a))).not.toContain('the first photo');
  });

  describe('checked together', () => {
    const DARKER = { goal: 'Darker', check: 'darker' };
    const review = (documents: unknown, on: (a: Args) => ToolResult = (a) => generalPlan(a.op)) =>
      planEdit(engine, { op: 'review', documents }, async (a) => on(a));
    const critics = (r: ToolResult) =>
      ((r.structuredContent?.critics ?? []) as { document: string; checklist: Args[] }[]).map(
        (c) => [c.document, c.checklist.map((p) => p.result)]
      );
    const pictures = (r: ToolResult) => r.content!.filter((c) => c.type === 'image').length;
    /** What a mindset's critic says of a photo without one. */
    const noMindset = (): ToolResult => ({
      isError: true,
      content: [{ type: 'text', text: 'has no mindset yet' }],
      structuredContent: { code: 'failed', message: 'has no mindset yet' },
    });
    const both = async () => {
      const [a, b] = [await open(), await open()];
      await plan({ documents: [a, b], checklist: [DARKER] });
      docs.get('2')!.photo = jpeg([90, 90, 90], [90, 90, 90]);
      await curves(b);
      return [a, b] as const;
    };

    it.each([
      ['no mindsets', undefined],
      ['a critic that needs a mindset', noMindset],
    ])('answer for each, with a picture of each, with %s', async (_with, on) => {
      const [a, b] = await both();
      const r = await review([a, b], on);
      expect(r.isError, textOf(r)).toBeFalsy();
      expect(critics(r)).toEqual([
        [a, ['not_met']],
        [b, ['met', 'look']],
      ]);
      expect(textOf(r)).not.toMatch(/no mindset yet|needs? Editmamei Pro/);
      expect(pictures(r)).toBe(2);
    });

    it('name the one that has nothing to check, or is not open', async () => {
      const [a, b] = await both();
      const c = await open();
      const r = await review([a, b, c, 'ps:77'], noMindset);
      expect(critics(r).map(([id]) => id)).toEqual([a, b]);
      const said = `${c} has no checklist and no edits. ps:77 is not open.`;
      expect(r.structuredContent!.warning).toBe(said);
      expect(textOf(r)).toContain(said);
      busy = 'The editor is printing.';
      busyWith = '3';
      const later = await review([a, c, 'ps:77'], noMindset);
      busy = undefined;
      expect(later.structuredContent!.warning).toBe(
        `${c} could not be read just now. ps:77 is not open.`
      );
      // Its own warning stays beside that of a mindset's critic.
      const warned = await review([a, c], () => did({ warning: 'Too dark.' }));
      expect(warned.structuredContent!.warning).toBe(
        `Too dark. ${c} has no checklist and no edits.`
      );
    });

    it('say of an edit without a list that nothing is off, and leave a mindset’s to its critic', async () => {
      const [a, b] = await both();
      const c = await open();
      await curves(c);
      expect((await review([b, c])).structuredContent!.warning).toBe(
        `${c} has no checklist; nothing is off in it.`
      );
      const d = await open();
      await planEdit(engine, { op: 'plan', document: d, mindset: 'x' }, async () =>
        did({ mindset: 'x' })
      );
      await curves(d);
      const r = await review([a, d], () => did({ compared: true }));
      expect(r.structuredContent!.warning).toBeUndefined();
      expect(critics(r)).toEqual([]);
      expect(r.structuredContent!.critic).toMatchObject({ document: a });
    });

    it('say whose picture is whose, and look at a photo named twice once', async () => {
      const [a, b] = await both();
      expect(textOf(await review([a, b]))).toContain(`The pictures, in this order: ${a}, ${b}.`);
      const once = await review([a, a]);
      expect(once.structuredContent!.critic).toMatchObject({ document: a });
      expect(textOf(once)).not.toContain('in this order');
    });

    it('stay with the refusal when none can be checked, and when there are too many', async () => {
      const [a, b] = await both();
      expect(await review(['ps:77', 'ps:78'], noMindset)).toEqual(noMindset());
      const general = await review(['ps:77']);
      expect(general.isError).toBeFalsy();
      expect(general.structuredContent!.warning).toBe('ps:77 is not open.');
      const more = [await open(), await open(), await open()];
      const many = await review([a, b, ...more]);
      expect(many).toMatchObject({ isError: true, structuredContent: { code: 'bad_input' } });
      expect(textOf(many)).toContain('up to 4 at once');
    });

    it('come after what a mindset’s critic says of them', async () => {
      const [a, b] = await both();
      const r = await review([a, b], () => did({ compared: true }));
      expect(r.structuredContent).toMatchObject({ compared: true });
      expect(textOf(r)).toMatch(/^done\n/);
      expect(critics(r)).toHaveLength(2);
    });
  });

  describe('a list handed in twice', () => {
    const DARKER = { goal: 'Darker', check: 'darker' };
    const met = (r: ToolResult) =>
      (r.structuredContent!.critic as { checklist: Args[] }).checklist.map((p) => p.result);
    const darkened = async () => {
      const a = await open();
      await plan({ document: a, checklist: [DARKER] });
      docs.get('1')!.photo = jpeg([90, 90, 90], [90, 90, 90]);
      await curves(a);
      return a;
    };

    it('is still about the photo before the edit, until it was checked', async () => {
      const a = await darkened();
      await plan({ document: a, checklist: [DARKER] });
      expect(met(await plan({ op: 'review', document: a }))).toEqual(['met']);
      // Asked for once more after that, it is about the photo as it is now.
      await plan({ document: a, checklist: [DARKER] });
      expect(met(await plan({ op: 'review', document: a }))).toEqual(['not_met']);
    });

    it('stays that of a set, where a photo named twice is one photo', async () => {
      const [a, b] = [await open(), await open()];
      await plan({ documents: [a, b], checklist: [DARKER] });
      for (const id of ['1', '2']) docs.get(id)!.photo = jpeg([90, 90, 90], [90, 90, 90]);
      await curves(a);
      await curves(b);
      await plan({ documents: [a, b], checklist: [DARKER] });
      for (const document of [a, b]) {
        expect(met(await plan({ op: 'review', document }))).toEqual(['met']);
      }
      const c = await open();
      const kept = await plan({ documents: [c, c], checklist: [DARKER] });
      expect(kept.structuredContent).toMatchObject({ document: c });
    });

    it('is a new one with another goal', async () => {
      const a = await darkened();
      await plan({ document: a, checklist: [{ ...DARKER, goal: 'Darker still' }] });
      expect(met(await plan({ op: 'review', document: a }))).toEqual(['not_met']);
    });
  });

  it('refuse one that is not open, and take a last-used one that was closed for none', async () => {
    const a = await open();
    const r = await plan({ document: 'ps:77', checklist: [CUP] });
    expect(r).toMatchObject({ isError: true, structuredContent: { code: 'no_document' } });
    docs.delete('1');
    expect(textOf(await plan({ checklist: [CUP] }))).toContain('for the document you make next');
    expect(a).toBe('ps:1');
  });

  it('a design’s list goes to its page, not to a photo opened for it', async () => {
    await plan({ op: 'plan', job: 'design', checklist: [TITLE] });
    const photo = await open();
    await curves(photo);
    expect(goals(await save(photo))).toEqual([]);
    const page = await open('new_canvas');
    docs.get('2')!.texts = [{ name: 'T', words: 'Harbor Night' }];
    const r = await save(page);
    expect(goals(r)).toEqual(['The title']);
    expect(textOf(r)).toContain('1 of 1 measured points met');
  });

  it.each(['text', 'export_photo'])(
    'a design’s list reaches a page made by another tool at its first %s',
    async (verb) => {
      const old = await open();
      await plan({ op: 'plan', job: 'design', checklist: [TITLE] });
      await curves(old);
      expect(goals(await save(old))).toEqual([]);
      const page = `ps:${add()}`;
      docs.get('2')!.texts = [{ name: 'T', words: 'Harbor Night' }];
      if (verb === 'text') await call('text', { op: 'create', text: 'x', document: page });
      expect(goals(await save(page))).toEqual(['The title']);
      expect(goals(await save(await open('new_canvas')))).toEqual([]);
    }
  );

  it('a design’s list is not for the document in use', async () => {
    const byHand = add();
    engine.remember({ editor: 'photoshop', id: byHand }, 'one');
    await plan({ op: 'plan', job: 'design', checklist: [TITLE] });
    await curves(`ps:${byHand}`);
    expect(goals(await save(`ps:${byHand}`))).toEqual([]);
    expect(goals(await save(await open('new_canvas')))).toEqual(['The title']);
  });

  it('a list written before its photo is opened holds from the first look at it', async () => {
    await plan({ checklist: [CUP, { goal: 'Brighter', check: 'brighter' }] });
    const a = await open();
    docs.get('1')!.photo = jpeg(WHITE, WHITE);
    await curves(a);
    expect(textOf(await save(a))).toContain('2 of 2 measured points met');
  });

  it('a page that starts empty is not held to a look it had before', async () => {
    const BRIGHT = { goal: 'Bright colors', check: 'more_color' };
    // For a new design, for the next document, which is a page, and for a page still empty.
    await plan({ op: 'plan', job: 'design', checklist: [BRIGHT] });
    const one = await open('new_canvas');
    await plan({ checklist: [BRIGHT], job: 'design' });
    const two = await open('new_canvas');
    const three = await open('new_canvas');
    const r = await plan({ checklist: [BRIGHT], document: three });
    expect(r.structuredContent).toMatchObject({ checklist: [{ check: 'look' }] });
    for (const page of [one, two, three]) {
      await call('text', { op: 'create', text: 'x', document: page });
      expect(textOf(await save(page))).toContain('Judge by eye: Bright colors');
    }
    // Once it is made, a change of it is one.
    await plan({ checklist: [BRIGHT], document: three });
    await curves(three);
    expect(textOf(await save(three))).toContain('Not met: Bright colors');
  });

  it('a list for the next document leaves directions to the eye when that is an empty page', async () => {
    const BRIGHT = { goal: 'Bright colors', check: 'more_color' };
    await plan({ checklist: [BRIGHT] });
    const page = await open('new_canvas');
    await call('text', { op: 'create', text: 'x', document: page });
    expect(textOf(await save(page))).toContain('Judge by eye: Bright colors');
  });

  it('one conversation’s waiting list never reaches another', async () => {
    await plan({ op: 'plan', job: 'design', checklist: [TITLE] });
    chat = 'two';
    const theirs = await open('new_canvas');
    expect(goals(await save(theirs))).toEqual([]);
    chat = undefined;
    const r = await plan({ op: 'plan', job: 'design', checklist: [TITLE] });
    expect(textOf(r)).toContain('was not kept');
    chat = 'one';
    expect(goals(await save(await open('new_canvas')))).toEqual(['The title']);
  });

  it('a list follows its document to a new number', async () => {
    start('gimp');
    const a = await open();
    await plan({ document: a, checklist: [CUP] });
    await curves(a);
    const back = await call('history', { op: 'restore', checkpoint_id: 'x', document: a });
    expect(back.structuredContent).toMatchObject({ document: 'gimp:2' });
    expect(goals(await save('gimp:2'))).toEqual(['The cup is white']);
    docs.set('9', docs.get('2')!);
    engine.moveDocument({ editor: 'gimp', id: '2' }, { editor: 'gimp', id: '9' });
    expect(goals(await save('gimp:9'))).toEqual(['The cup is white']);
    engine.moveDocument({ editor: 'gimp', id: '9' });
    expect(goals(await save('gimp:9'))).toEqual([]);
  });

  it('a photo closed while its save is checked leaves the save as it was', async () => {
    start('photocraft');
    const [a, b] = [await open(), await open()];
    await plan({ document: a, checklist: [CUP] });
    meanwhile = () => call('close_photo', { document: b });
    const r = await save(a);
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).not.toHaveProperty('critic');
  });

  it('a number that comes back for another photo brings no list with it', async () => {
    const a = await open();
    await plan({ document: a, checklist: [CUP] });
    await call('close_photo', { document: a });
    next = 1;
    const again = await open();
    expect(again).toBe(a);
    expect(goals(await save(again))).toEqual([]);
  });

  it('steps are checked at each save, and every check names its document', async () => {
    const [a, b] = [await open(), await open()];
    for (const d of [a, b]) await plan({ document: d, checklist: [CUP] });
    const one = await engine.withOnePicture(async () => {
      await curves(a);
      await save(a);
      await save(a);
      await call('close_photo', { document: a });
      docs.get('2')!.photo = jpeg(PURPLE, YELLOW);
      await curves(b);
      return did();
    });
    expect(one.structuredContent).toMatchObject({ document: b, critic: { document: a } });
    expect(textOf(one).match(/Critic of ps:1: 0 of 1/g)).toHaveLength(1);

    const c = await open();
    await plan({ document: c, checklist: [CUP] });
    const both = await engine.withOnePicture(async () => {
      await curves(b);
      await save(b);
      await curves(c);
      await save(c);
      return did();
    });
    expect(both.structuredContent!.critics).toHaveLength(2);
    expect(textOf(both)).toContain('Critic of ps:2:');
    expect(textOf(both)).toContain('Critic of ps:3:');
  });
});

/**
 * One process, several conversations: withPhotoCraft gives each call its own PhotoCraft, and
 * every binding under it reaches that one, across awaits and while other scopes run.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  asOneCall,
  currentPhotoCraft,
  photoCraft,
  photoCraftPresent,
  setPhotoCraft,
  withPhotoCraft,
} from '@editmamei/editors/photocraft/connection.ts';
import { segmenterFor } from '@editmamei/editors/photocraft/select.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

const inspect = () =>
  photocraftAdapter.bindings.inspect!.layers!.run({ op: 'layers' }, ctx) as Promise<{
    structuredContent?: { layers?: Array<{ name: string }> };
  }>;
const names = (r: Awaited<ReturnType<typeof inspect>>) =>
  (r.structuredContent?.layers ?? []).map((l) => l.name);

function deferred() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

describe('withPhotoCraft', () => {
  it('gives each scope its own PhotoCraft, across awaits while another scope runs', async () => {
    const a = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Alpha' }] });
    const b = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Beta' }] });
    const gate = deferred();
    const first = withPhotoCraft(a.backend, async () => {
      await gate.p;
      return inspect();
    });
    const second = withPhotoCraft(b.backend, async () => {
      const r = await inspect();
      gate.open();
      return r;
    });
    const [ra, rb] = await Promise.all([first, second]);
    expect(names(ra)).toContain('Alpha');
    expect(names(ra)).not.toContain('Beta');
    expect(names(rb)).toContain('Beta');
    expect(names(rb)).not.toContain('Alpha');
    expect(a.log.length).toBeGreaterThan(0);
    expect(b.log.length).toBeGreaterThan(0);
  });

  it('keeps a scope away from the module-level PhotoCraft', async () => {
    const shared = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Shared' }] });
    const own = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Own' }] });
    setPhotoCraft(shared.backend);
    const r = await withPhotoCraft(own.backend, () => inspect());
    expect(names(r)).toContain('Own');
    expect(shared.log).toHaveLength(0);
  });

  it('uses the module-level PhotoCraft outside any scope', async () => {
    const shared = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Shared' }] });
    setPhotoCraft(shared.backend);
    expect(names(await inspect())).toContain('Shared');
    expect(currentPhotoCraft()).toBe(shared.backend);
  });

  it('refuses in a scope with no PhotoCraft, even when the module-level one is set', async () => {
    const shared = fakePhotoCraft({ mode: 'headless' });
    setPhotoCraft(shared.backend);
    await withPhotoCraft(undefined, async () => {
      expect(photoCraftPresent()).toBe(false);
      expect(currentPhotoCraft()).toBeUndefined();
      expect(() => photoCraft()).toThrow(VerbError);
      const e = await inspect().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(VerbError);
      expect((e as VerbError).code).toBe('editor_unavailable');
    });
    expect(shared.log).toHaveLength(0);
  });

  it('refuses a PhotoCraft in the window as a conversation of its own', () => {
    for (const mode of ['bridge', 'auto'] as const) {
      const f = fakePhotoCraft({ mode: 'headless' });
      (f.backend.config as { mode: string }).mode = mode;
      let ran = false;
      expect(() => withPhotoCraft(f.backend, () => (ran = true))).toThrow(/must run headless/);
      expect(ran).toBe(false);
    }
  });

  it('lets an inner scope override an outer one, and restores the outer after', async () => {
    const outer = fakePhotoCraft({ mode: 'headless' });
    const inner = fakePhotoCraft({ mode: 'headless' });
    await withPhotoCraft(outer.backend, async () => {
      expect(photoCraft()).toBe(outer.backend);
      await withPhotoCraft(inner.backend, async () => {
        expect(photoCraft()).toBe(inner.backend);
      });
      expect(photoCraft()).toBe(outer.backend);
    });
  });

  it('records one undo step on the scoped PhotoCraft only', async () => {
    const shared = fakePhotoCraft({ mode: 'headless' });
    const own = fakePhotoCraft({ mode: 'headless' });
    setPhotoCraft(shared.backend);
    const calls = { shared: 0, own: 0 };
    const count = (f: typeof own, key: keyof typeof calls) => {
      const real = f.backend.verbCall.bind(f.backend);
      f.backend.verbCall = ((fn: () => Promise<unknown>) => {
        calls[key]++;
        return real(fn);
      }) as typeof f.backend.verbCall;
    };
    count(shared, 'shared');
    count(own, 'own');
    await withPhotoCraft(own.backend, () => asOneCall(async () => 1));
    expect(calls).toEqual({ shared: 0, own: 1 });
  });

  it('shares one store with another copy of the module (a downloaded bundle)', async () => {
    const store = (globalThis as unknown as Record<symbol, unknown>)[
      Symbol.for('editmamei.photoCraftScope.v1')
    ] as { getStore(): { backend: unknown } | undefined };
    const own = fakePhotoCraft({ mode: 'headless' });
    await withPhotoCraft(own.backend, async () => {
      expect(store.getStore()?.backend).toBe(own.backend);
    });
    expect(store.getStore()).toBeUndefined();
  });
});

describe('the verb engine with a PhotoCraft per conversation', () => {
  function engine() {
    let key = '';
    const e = new VerbEngine({
      adapters: [photocraftAdapter],
      invoke: async (): Promise<never> => {
        throw new Error('no tools');
      },
      has: () => false,
      sessionKey: () => key,
    });
    return { e, at: (k: string) => (key = k) };
  }
  const closePhoto = CORE_VERBS.find((v) => v.name === 'close_photo')!;
  const pc0 = { editor: 'photocraft' as const, id: '0' };

  it("forgets a closed document only in its own conversation: another's pc:0 is another document", async () => {
    const a = fakePhotoCraft({ mode: 'headless' });
    const b = fakePhotoCraft({ mode: 'headless' });
    const { e, at } = engine();
    at('a');
    await withPhotoCraft(a.backend, async () => e.remember(pc0));
    at('b');
    await withPhotoCraft(b.backend, async () => e.remember(pc0));

    at('a');
    const r = await withPhotoCraft(a.backend, () => e.call(closePhoto, { document: 'pc:0' }));
    expect(r.isError).toBeFalsy();
    expect(e.recentDocument).toBeUndefined();
    at('b');
    expect(e.recentDocument).toEqual(pc0);
    const closes = (f: typeof a) => f.sent.filter((c) => /close/i.test(c.id));
    expect(closes(a)).toHaveLength(1);
    expect(closes(b)).toHaveLength(0);
  });

  it('forgets a closed document in every conversation when they share one PhotoCraft', async () => {
    const shared = fakePhotoCraft({ mode: 'headless' });
    setPhotoCraft(shared.backend);
    const { e, at } = engine();
    at('a');
    e.remember(pc0);
    at('b');
    e.remember(pc0);
    at('a');
    await e.call(closePhoto, { document: 'pc:0' });
    at('b');
    expect(e.recentDocument).toBeUndefined();
  });
});

describe('local AI segmenter', () => {
  it('keeps one segmenter, and so one embedding cache, per PhotoCraft', () => {
    const a = fakePhotoCraft({ mode: 'headless' }).backend;
    const b = fakePhotoCraft({ mode: 'headless' }).backend;
    expect(segmenterFor(a)).toBe(segmenterFor(a));
    expect(segmenterFor(a)).not.toBe(segmenterFor(b));
  });
});

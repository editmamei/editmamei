/**
 * The team's settings: a value a call leaves open is filled in, and the plan or guide an AI reads next
 * carries what the person chose. What a call says itself always stands, and with nothing set nothing changes.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  coerceTeam,
  isTeamValue,
  TEAM_CHOICES,
  TEAM_KEYS,
  type TeamChoiceKey,
  type TeamSettings,
} from '@editmamei/core/team-settings.ts';
import { runSteps } from '@editmamei/verbs/steps.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import {
  filledIn,
  linesFor,
  TEAM_FIELD,
  teamInterceptor,
  teamSteps,
} from '@editmamei/team/module.ts';
import { HEADING, LEVELS } from '@editmamei/team/words.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

type Args = Record<string, unknown>;

const deps = (
  team: TeamSettings,
  over: { usable?: string[]; photo?: string; fixed?: boolean } = {}
) => ({
  read: () => team,
  usable: (e: string) => (over.usable ?? ['photoshop', 'gimp', 'photocraft']).includes(e),
  photoEditor: () => over.photo,
  editorFixed: () => over.fixed ?? false,
});

/** Runs one call through the interceptor; says what the tool got and what came back. */
async function run(
  name: string,
  args: Args,
  team: TeamSettings,
  answer: ToolResult = { content: [{ type: 'text', text: 'answer' }], structuredContent: {} }
) {
  const next = vi.fn(async (_args?: Args) => answer);
  const result = await teamInterceptor(deps(team)).around({ name, args } as never, next as never);
  return { got: next.mock.calls[0]![0], result };
}

/** One of every setting. */
const ALL: TeamSettings = {
  mindset: 'romantic',
  removal: 'never',
  strength: 'light',
  photo_critic: 'strict',
  design_critic: 'relaxed',
  set_match: 'loose',
  fonts: 'Futura',
  colors: 'navy',
  design_editor: 'gimp',
  video_shape: 'wide',
  video_length: 'long',
  music_style: 'piano',
  sound_level: 'loud',
};

describe('what the settings file may hold', () => {
  it('keeps what is well formed and drops the rest', () => {
    expect(coerceTeam(ALL)).toEqual(ALL);
    expect(
      coerceTeam({ strength: 'huge', fonts: 7, colors: ' navy', other: 'x', removal: 'never' })
    ).toEqual({
      removal: 'never',
    });
    for (const bad of [undefined, null, 'x', [], 3]) expect(coerceTeam(bad)).toEqual({});
  });

  it('takes names of fonts and colors, and nothing that reads as an instruction or a command', () => {
    for (const ok of ['Futura, Garamond', '#1A2B3C', 'Grün', '3270 Nerd Font', 'x'.repeat(80)]) {
      expect(isTeamValue('fonts', ok), ok).toBe(true);
    }
    for (const bad of [
      '',
      '--help',
      'a"b',
      'a\nb',
      'a: b',
      '$(x)',
      '`x`',
      'x'.repeat(81),
      'Futura ',
    ]) {
      expect(isTeamValue('fonts', bad), bad).toBe(false);
    }
    expect(isTeamValue('mindset', 'mine-golden-hour')).toBe(true);
    expect(isTeamValue('mindset', '../golden')).toBe(false);
  });
});

describe('a value the call leaves open', () => {
  it('starts a new design in the editor set for designs', () => {
    const t: TeamSettings = { design_editor: 'photocraft' };
    const d = deps(t);
    expect(filledIn('new_canvas', { width: 10 }, t, d)).toEqual({
      width: 10,
      editor: 'photocraft',
    });
    expect(filledIn('plan_edit', { job: 'design' }, t, d).editor).toBe('photocraft');
    expect(filledIn('make_graphic', { op: 'build', html: '<p>' }, t, d).editor).toBe('photocraft');
  });

  it('leaves alone an editor that is named, a page that is open, and a photo', () => {
    const t: TeamSettings = { design_editor: 'photocraft' };
    const d = deps(t);
    for (const [name, args] of [
      ['new_canvas', { editor: 'gimp' }],
      ['plan_edit', { job: 'design', document: 'ps:1' }],
      ['plan_edit', { op: 'review', job: 'design' }],
      ['plan_edit', { mindset: 'romantic' }],
      ['make_graphic', { op: 'preview' }],
      ['make_graphic', { op: 'build', editor: 'photoshop' }],
      ['make_graphic', { op: 'build', photos: [{ document: 'ps:1' }] }],
    ] as [string, Args][]) {
      expect(filledIn(name, args, t, d), name).toBe(args);
    }
  });

  it('builds a page in the editor photos open in when designs have none of their own', () => {
    const build = { op: 'build' };
    expect(filledIn('make_graphic', build, {}, deps({}, { photo: 'photocraft' })).editor).toBe(
      'photocraft'
    );
    expect(filledIn('make_graphic', build, {}, deps({}))).toBe(build);
    // GIMP takes no picture files.
    for (const slots of [{ hero: 'C:/a.jpg' }, {}]) {
      const pictures = { op: 'build', slots };
      expect(filledIn('make_graphic', pictures, {}, deps({}, { photo: 'gimp' }))).toBe(pictures);
    }
  });

  const GIMP_REFUSES = [{ name: 'Flyer' }, { fill: '#336699' }, { color_mode: 'cmyk' }];

  it('starts a canvas that GIMP refuses in another editor', () => {
    const t: TeamSettings = { design_editor: 'gimp' };
    const size = { width: 10, height: 10 };
    for (const more of [{}, { fill: '#FFFFFF' }, { fill: 'white' }, { fill: 'transparent' }]) {
      const args = { color_mode: 'grayscale', ...size, ...more };
      expect(filledIn('new_canvas', args, t, deps(t))).toEqual({ ...args, editor: 'gimp' });
    }
    for (const more of GIMP_REFUSES) {
      const args = { ...size, ...more };
      const editor = (over: Parameters<typeof deps>[1]) =>
        filledIn('new_canvas', args, t, deps(t, over)).editor;
      expect(editor({})).toBe('photoshop');
      expect(editor({ photo: 'photocraft' })).toBe('photocraft');
      expect(editor({ photo: 'gimp', usable: ['gimp', 'photocraft'] })).toBe('photocraft');
      expect(editor({ usable: ['gimp'] })).toBeUndefined();
    }
  });

  it('gets such a canvas made with GIMP and PhotoCraft here', async () => {
    const t: TeamSettings = { design_editor: 'gimp' };
    const pc = fakePhotoCraft({ mode: 'headless' });
    setPhotoCraft(pc.backend);
    try {
      const engine = new VerbEngine({
        adapters: [gimpAdapter, photocraftAdapter],
        invoke: async () => ({
          content: [{ type: 'text', text: 'ok' }],
          structuredContent: { image: 7 },
        }),
        has: () => true,
        executeScript: async () => ({}),
        previewsAllowed: () => false,
      });
      const verb = CORE_VERBS.find((v) => v.name === 'new_canvas')!;
      for (const more of GIMP_REFUSES) {
        const args = { width: 64, height: 48, ...more };
        const usable = { usable: ['gimp', 'photocraft'] };
        const r = await engine.call(verb, filledIn('new_canvas', args, t, deps(t, usable)));
        expect(r.isError, JSON.stringify(r)).toBeFalsy();
        expect(r.structuredContent?.document).toMatch(/^pc:/);
      }
    } finally {
      setPhotoCraft(undefined);
    }
  });

  it('skips an editor that is not here, and an engine started for one editor', () => {
    const t: TeamSettings = { design_editor: 'gimp' };
    const args = { width: 10 };
    expect(filledIn('new_canvas', args, t, deps(t, { usable: ['photoshop'] }))).toBe(args);
    expect(filledIn('new_canvas', args, t, deps(t, { fixed: true }))).toBe(args);
  });

  it('asks whether that editor can run this very call', () => {
    const t: TeamSettings = { design_editor: 'gimp' };
    const usable = vi.fn(() => false);
    const d = { ...deps(t), usable };
    filledIn('new_canvas', {}, t, d);
    filledIn('plan_edit', { job: 'design' }, t, d);
    filledIn('make_graphic', { op: 'build' }, t, d);
    expect(usable.mock.calls).toEqual([
      ['gimp', 'new_canvas', undefined],
      ['gimp', 'plan_edit', 'plan'],
      ['gimp', 'make_graphic', 'build'],
    ]);
  });

  it('sets how loud a sound ends up, unless the call says', () => {
    const t: TeamSettings = { sound_level: 'quiet' };
    const d = deps(t);
    expect(filledIn('make_sound', { op: 'render' }, t, d).loudness).toBe(LEVELS.quiet);
    expect(filledIn('make_sound', { op: 'preview' }, t, d).loudness).toBe(LEVELS.quiet);
    expect(filledIn('make_video', { op: 'render', audio: 'C:/a.wav' }, t, d).loudness).toBe(
      LEVELS.quiet
    );
    expect(filledIn('make_sound', { op: 'render', loudness: -9 }, t, d).loudness).toBe(-9);
    expect(filledIn('make_video', { op: 'render' }, t, d)).not.toHaveProperty('loudness');
    expect(filledIn('make_sound', { op: 'guide' }, t, d)).not.toHaveProperty('loudness');
  });
});

describe('the steps of run_steps', () => {
  const list = async (
    steps: { tool: string; args?: Args }[],
    team: TeamSettings,
    { more = {}, fails = [] as string[], loaded = ['photoshop', 'gimp', 'photocraft'] } = {}
  ) => {
    const got: [string, Args][] = [];
    const result = await runSteps(
      {
        invoke: async (tool, args) => {
          got.push([tool, args]);
          return {
            content: [{ type: 'text', text: 'done' }],
            structuredContent: { mindset: args.mindset },
            ...(fails.includes(tool) ? { isError: true } : {}),
          };
        },
        has: () => true,
        loadedEditors: () => loaded,
        team: () => teamSteps(deps(team, { usable: loaded })),
      },
      { steps, ...more }
    );
    return { got, result };
  };
  const text = (r: ToolResult) => (r.content as { text: string }[]).map((c) => c.text).join('\n');

  it('get what the person set where they leave it open, and only there', async () => {
    const { got } = await list(
      [
        { tool: 'new_canvas', args: { width: 10 } },
        { tool: 'new_canvas', args: { width: 10, editor: 'gimp' } },
        { tool: 'add_adjustment', args: { type: 'exposure' } },
      ],
      { design_editor: 'photocraft' }
    );
    expect(got.map(([, a]) => a)).toEqual([
      { width: 10, editor: 'photocraft' },
      { width: 10, editor: 'gimp' },
      { type: 'exposure' },
    ]);
  });

  it('reach Photoshop as one list with what the person set too', async () => {
    const { got } = await list(
      [{ tool: 'make_sound', args: { op: 'render' } }],
      { sound_level: 'quiet' },
      { more: { on_error: 'rollback' }, loaded: ['photoshop'] }
    );
    expect(got).toHaveLength(1);
    expect(got[0]![0]).toBe('ps_sequence');
    expect(got[0]![1].steps).toEqual([
      { tool: 'make_sound', args: { op: 'render', loudness: LEVELS.quiet } },
    ]);
  });

  it('add what the person chose to the answer once, however many of them plan', async () => {
    const plans = ['romantic', 'explorer'].map((mindset) => ({
      tool: 'plan_edit',
      args: { mindset },
    }));
    const { result } = await list(plans, { strength: 'light' });
    expect(text(result).split(HEADING)).toHaveLength(2);
    expect(result.structuredContent![TEAM_FIELD]).toEqual([
      expect.stringContaining('Colorist, light'),
    ]);
  });

  it('add nothing for a step that failed, or with nothing set', async () => {
    const plan = [{ tool: 'plan_edit', args: { mindset: 'romantic' } }];
    const on = { more: { on_error: 'continue' } };
    const failed = await list(plan, { strength: 'light' }, { ...on, fails: ['plan_edit'] });
    expect(failed.result.isError).toBeFalsy();
    expect(text(failed.result)).not.toContain(HEADING);
    const none = await list(plan, {});
    expect(none.got).toEqual([['plan_edit', { mindset: 'romantic' }]]);
    expect(none.result.structuredContent).not.toHaveProperty(TEAM_FIELD);
  });
});

describe('what an answer adds', () => {
  const texts = (r: ToolResult) => (r.content as { text: string }[]).map((c) => c.text).join('\n');

  it('puts the person’s choices after the plan, in the text and in the structured answer', async () => {
    const { result } = await run(
      'plan_edit',
      { mindset: 'romantic' },
      { strength: 'light', removal: 'never' }
    );
    expect(texts(result)).toMatch(/^answer/);
    expect(texts(result)).toContain(HEADING);
    expect(result.structuredContent![TEAM_FIELD]).toEqual([
      expect.stringContaining('Colorist, light'),
      expect.stringContaining('Retoucher, removes nothing'),
    ]);
  });

  it('says it of the first photo of a set too, when the set starts', () => {
    const t: TeamSettings = { strength: 'light', removal: 'never' };
    const start = { op: 'start' };
    expect(linesFor('edit_set', start, { mindset: 'romantic' }, t)).toEqual([
      expect.stringContaining('Colorist, light'),
      expect.stringContaining('Retoucher, removes nothing'),
    ]);
    expect(linesFor('edit_set', start, { mindset: 'mine-dusk' }, t)).toEqual([]);
    for (const op of ['refit', 'review', 'status'])
      expect(linesFor('edit_set', { op }, { set: 's1' }, t), op).toEqual([]);
  });

  it('leaves every call and answer as it is when nothing is set', async () => {
    const answer: ToolResult = {
      content: [{ type: 'text', text: 'answer' }],
      structuredContent: { mindset: 'romantic' },
    };
    for (const [name, args] of [
      ['plan_edit', {}],
      ['plan_edit', { op: 'review' }],
      ['plan_edit', { job: 'design' }],
      ['make_graphic', { op: 'build' }],
      ['new_canvas', {}],
      ['make_video', { op: 'guide' }],
      ['make_sound', { op: 'render' }],
    ] as [string, Args][]) {
      const { got, result } = await run(name, args, {}, answer);
      expect(got, name).toBe(args);
      expect(result, name).toBe(answer);
    }
  });

  it('adds nothing to an error', async () => {
    const answer: ToolResult = {
      isError: true,
      content: [{ type: 'text', text: 'no photo is open' }],
    };
    expect((await run('plan_edit', {}, ALL, answer)).result).toBe(answer);
  });

  it('lets a mindset the person built keep its own strength, removals, type and colors', () => {
    const own = { mindset: 'mine-golden-hour' };
    expect(linesFor('plan_edit', { my_mindset: 'golden-hour' }, own, ALL)).toEqual([
      expect.stringContaining('Critic, strict'),
    ]);
    expect(linesFor('plan_edit', { my_mindset: 'golden-hour', job: 'design' }, own, ALL)).toEqual([
      expect.stringContaining('Critic, relaxed'),
    ]);
  });

  it('gives a design its fonts and colors, and its own critic', () => {
    const lines = linesFor('plan_edit', { job: 'design' }, {}, ALL).join('\n');
    // Quoted, so what someone typed reads as names.
    expect(lines).toContain('"Futura"');
    expect(lines).toContain('"navy"');
    expect(lines).toContain('Critic, relaxed');
    expect(lines).not.toContain('Colorist');
    expect(linesFor('plan_edit', { op: 'review' }, { job: 'design' }, ALL)).toEqual([
      expect.stringContaining('Critic, relaxed'),
    ]);
  });

  it('says again at the check what may be removed, except of a design or in a mindset of their own', () => {
    const review = (sc: Args) => linesFor('plan_edit', { op: 'review' }, sc, ALL);
    expect(review({ mindset: 'romantic' })).toEqual([
      expect.stringContaining('Retoucher, removes nothing'),
      expect.stringContaining('Critic, strict'),
    ]);
    const criticOnly = [expect.stringContaining('Critic, strict')];
    expect(review({ mindset: 'mine-dusk' })).toEqual(criticOnly);
    expect(review({ mindsets: ['mine-dusk', 'romantic'] })).toEqual(criticOnly);
    expect(review({ mindset: 'art_director', job: 'design' })).toEqual([
      expect.stringContaining('Critic, relaxed'),
    ]);
  });

  it('never tells a critic to leave out a warning', () => {
    const [relaxed] = linesFor('plan_edit', { op: 'review' }, {}, { photo_critic: 'relaxed' });
    expect(relaxed).toContain('fix every warning');
  });

  it('names the mindset to try first only while none is chosen', () => {
    const cast = { mindsets: [{ id: 'romantic' }], own: [{ my_mindset: 'golden-hour' }] };
    const first = (mindset: string, args: Args, sc: Args) =>
      linesFor('plan_edit', args, sc, { mindset });
    expect(first('romantic', {}, cast)).toEqual([expect.stringContaining('mindset "romantic"')]);
    expect(first('mine-golden-hour', {}, cast)).toEqual([
      expect.stringContaining('my_mindset "golden-hour"'),
    ]);
    expect(first('mine-gone', {}, cast)).toEqual([]);
    expect(first('romantic', { op: 'find' }, { basis: 'default' })).toHaveLength(1);
    // The words asked for one.
    expect(first('romantic', { op: 'find' }, { basis: 'words' })).toEqual([]);
    expect(first('romantic', { mindset: 'explorer' }, { mindset: 'explorer' })).toEqual([]);
    expect(first('romantic', { job: 'design' }, cast)).toEqual([]);
  });

  it('tells the video and the sound guide the usual shape, length and style', () => {
    const video = linesFor('make_video', { op: 'guide' }, undefined, ALL).join('\n');
    expect(video).toContain('1920 x 1080');
    expect(video).toContain('about 30 seconds');
    expect(linesFor('make_sound', { op: 'guide' }, undefined, ALL).join('\n')).toContain(
      'emotional piano'
    );
    expect(linesFor('make_video', { op: 'render' }, undefined, ALL)).toEqual([]);
    for (const tool of ['make_video', 'make_sound']) {
      const level = linesFor(tool, { op: 'guide' }, undefined, { sound_level: 'loud' });
      expect(level, tool).toEqual([expect.stringContaining(`${LEVELS.loud} LUFS`)]);
    }
  });

  it('has words for every value', () => {
    const at: Partial<Record<TeamChoiceKey, [string, Args]>> = {
      removal: ['plan_edit', {}],
      strength: ['plan_edit', {}],
      photo_critic: ['plan_edit', { op: 'review' }],
      design_critic: ['plan_edit', { op: 'review', job: 'design' }],
      video_shape: ['make_video', { op: 'guide' }],
      video_length: ['make_video', { op: 'guide' }],
      music_style: ['make_sound', { op: 'guide' }],
    };
    for (const [key, [name, args]] of Object.entries(at)) {
      const lines = TEAM_CHOICES[key as TeamChoiceKey].map((v) =>
        linesFor(name, args, {}, { [key]: v }).join()
      );
      for (const l of lines) expect(l, key).not.toMatch(/undefined|^$/);
      expect(new Set(lines).size, key).toBe(lines.length);
    }
    expect(TEAM_KEYS).toHaveLength(Object.keys(ALL).length);
  });
});

// The settings on the pages of the team: each is there only where it does something, and what it saves is what the engine takes.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '1.0.0' }));

import { isTeamValue, TEAM_CHOICES, TEAM_KEYS, type TeamSettings as Saved } from '../../src/core/team-settings';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { screens } from '../src/lib/nav';
import { closeExpert, guardLeaving, nav, openExpert, openScreen, openSettings } from '../src/lib/nav.svelte';
import { setup } from '../src/lib/setup.svelte';
import { TeamSaves } from '../src/lib/team/saves.svelte';
import { orderLine, OWN_WORDS_RULE, settingsOf, TEAM_SETTINGS, writtenValue, type SettingsContext } from '../src/lib/team/settings';
import TeamSettings from '../src/lib/team/TeamSettings.svelte';
import { TEAM, type ExpertId } from '../src/lib/team/team';
import { Unsaved } from '../src/lib/unsaved.svelte';
import Expert from '../src/screens/Expert.svelte';

const FOLLOWED = ['removal', 'strength', 'photo_critic', 'design_critic', 'set_match'];
const PRO_TOOLS = ['make_graphic', 'make_video', 'make_sound'];
const ctx = (over: Partial<SettingsContext> = {}): SettingsContext => ({
  plan: 'pro',
  editor: 'Photoshop',
  has: (t) => PRO_TOOLS.includes(t),
  team: {},
  followed: FOLLOWED,
  ...over
});
const keys = (id: ExpertId, c: SettingsContext) => settingsOf(id, c).map((s) => s.key);
const all = (c: SettingsContext) => TEAM.flatMap((e) => keys(e.id, c));

describe('which settings a page has', () => {
  it('has all of them on Pro, with values the engine takes', () => {
    expect([...all(ctx()), 'mindset', 'design_editor'].sort()).toEqual([...TEAM_KEYS].sort());
    for (const s of TEAM_SETTINGS) {
      const values = (s.options ?? []).map(([v]) => v);
      const engineHas = (TEAM_CHOICES as Record<string, readonly string[]>)[s.key] ?? [];
      expect([...values].sort(), s.key).toEqual([...engineHas].sort());
      if (s.example) expect(isTeamValue(s.key, s.example), s.key).toBe(true);
    }
  });

  it('shows on Free only what works without the Pro module', () => {
    expect(all(ctx({ plan: 'free', has: () => false, followed: [] }))).toEqual([
      'removal', 'strength', 'photo_critic', 'design_critic', 'fonts', 'colors'
    ]);
  });

  it('leaves out what this Pro module would work against, or has no tool for', () => {
    expect(all(ctx({ followed: [] }))).toEqual(['fonts', 'colors', 'video_shape', 'video_length', 'music_style', 'sound_level']);
    expect(keys('filmmaker', ctx({ has: () => false }))).toEqual([]);
  });

  it('has none while the plan is not known, on an engine without them, or for retouching in GIMP', () => {
    expect(all(ctx({ plan: null }))).toEqual([]);
    expect(all(ctx({ team: null }))).toEqual([]);
    expect(keys('retoucher', ctx({ editor: 'GIMP' }))).toEqual([]);
  });

  it('says which one counts, a mindset of their own only where one can say something', () => {
    expect(orderLine('colorist', 'pro')).toContain('a mindset you built yourself');
    expect(orderLine('colorist', 'free')).not.toContain('mindset');
    for (const id of ['composer', 'director'] as const) expect(orderLine(id, 'pro'), id).not.toContain('mindset');
  });
});

it('saves what someone wrote tidied, nothing as unset, and refuses what the engine would', () => {
  expect(writtenValue('fonts', '  Futura,   Garamond ')).toBe('Futura, Garamond');
  for (const none of ['   ', 'Auto', 'null']) expect(writtenValue('fonts', none), none).toBe('auto');
  expect(writtenValue('colors', 'red; blue')).toBeNull();
});

it('has the same values in the Rust list that lets them through', () => {
  const rust = readFileSync(new URL('../src-tauri/src/cli.rs', import.meta.url), 'utf8');
  const list = /const TEAM_CHOICES[^=]*= \[([\s\S]*?)\n\];/.exec(rust)![1]!;
  const found = Object.fromEntries(
    [...list.matchAll(/\(\s*"(\w+)",\s*&\[([^\]]*)\]/g)].map((m) => [m[1], [...m[2]!.matchAll(/"([^"]+)"/g)].map((v) => v[1])])
  );
  expect(found).toEqual(TEAM_CHOICES);
});

const html = (c: unknown, props = {}) => render(c as typeof Expert, { props: props as never }).body;

function be(plan: 'free' | 'pro', team: Saved | null = {}): void {
  const names = ['status', 'open_photo', 'plan_edit', 'my_mindset', ...(plan === 'pro' ? PRO_TOOLS : [])];
  engine.status = 'ready';
  engine.tools = names.map((name) => ({ name, family: 'photos', description: name, inputSchema: { type: 'object' } })) as never;
  engine.toolNames = names;
  engine.photoshopFound = true;
  engine.gimpFound = true;
  engine.photocraftFound = false;
  engine.loadedEditors = ['photoshop', 'gimp'];
  engine.defaultEditor = 'photoshop';
  engine.team = team;
  engine.teamFollowed = FOLLOWED;
  setup.status = { editors: { photoshop: { found: true }, gimp: { found: true }, photocraft: { found: false } }, clients: [], modules: [] } as never;
  edition.license = { activated: plan === 'pro', entitled: plan === 'pro', reason: 'ok' };
}

beforeEach(() => {
  invoke.mockReset().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
  guardLeaving(null);
  openScreen('home');
  be('pro');
});

describe('the pages', () => {
  it('show the saved choice, and the order things count in', () => {
    be('pro', { strength: 'strong', fonts: 'Futura' });
    const colorist = html(Expert, { id: 'colorist' });
    expect(colorist).toMatch(/<option value="strong" selected/);
    expect(colorist).toContain('data-testid="team-order"');
    expect(html(Expert, { id: 'designer' })).toContain('value="Futura"');
  });

  it('have the photo editor where an expert works in it, and say when it is not there', () => {
    for (const e of TEAM) {
      expect(html(TeamSettings, { id: e.id }).includes('data-testid="default-editor"'), e.id).toBe(e.usesEditor === true);
    }
    expect(html(TeamSettings, { id: 'colorist' })).not.toContain('default-editor-missing');
    engine.defaultEditor = 'photocraft';
    expect(html(TeamSettings, { id: 'colorist' })).toContain('data-testid="default-editor-missing"');
  });

  it('give new designs an editor of their own when there is one to choose', () => {
    expect(html(TeamSettings, { id: 'designer' })).toContain('data-testid="team-design_editor"');
    engine.gimpFound = false;
    expect(html(TeamSettings, { id: 'designer' })).not.toContain('data-testid="team-design_editor"');
  });

  it('say what needs no photo editor, and that GIMP has no retouching', () => {
    for (const id of ['filmmaker', 'composer']) expect(html(Expert, { id })).toContain('Needs no photo editor.');
    engine.defaultEditor = 'gimp';
    expect(html(Expert, { id: 'retoucher' })).toContain('GIMP has no retouching.');
  });

  it('offer the Director a first mindset on Pro only, and show one that is gone', () => {
    const mindsets = [{ id: 'romantic', name: 'The Romantic' }, { id: 'mine-dusk', name: 'dusk', isDefault: true }];
    const marked = html(TeamSettings, { id: 'director', mindsets });
    expect(marked).toContain('data-testid="team-mindset"');
    expect(marked).toContain('data-testid="team-marked"');
    be('pro', { mindset: 'mine-gone' });
    const gone = html(TeamSettings, { id: 'director', mindsets });
    expect(gone).toContain('gone (not found)');
    expect(gone).not.toContain('data-testid="team-marked"');
    be('free');
    expect(html(TeamSettings, { id: 'director', mindsets })).not.toContain('data-testid="team-mindset"');
  });
});

describe('mindsets', () => {
  it('are on the Director’s page, and no tab of their own', () => {
    expect(screens.map((s) => s.id)).toEqual(['home', 'chat', 'connect']);
    expect(html(Expert, { id: 'director' })).toContain('data-testid="expert-mindsets"');
    expect(html(Expert, { id: 'critic' })).not.toContain('data-testid="expert-mindsets"');
  });

  it('with unsaved work ask before any way off the page', () => {
    openExpert('director');
    let go: (() => void) | null = null;
    guardLeaving((step) => (go = step));
    for (const leave of [() => closeExpert(), () => openScreen('chat'), () => openSettings('general')]) {
      leave();
      expect(nav).toMatchObject({ current: 'home', expert: 'director' });
    }
    go!();
    expect(nav).toMatchObject({ current: 'settings', section: 'general' });
  });
});

it('saves a setting through the engine’s command, and keeps the old one when that fails', async () => {
  await engine.setTeam('strength', 'light');
  expect(invoke).toHaveBeenCalledWith('config_set', { key: 'team.strength', value: 'light' });
  expect(engine.team).toEqual({ strength: 'light' });
  invoke.mockResolvedValue({ code: 1, stdout: '', stderr: 'no' });
  await expect(engine.setTeam('strength', 'strong')).rejects.toThrow('no');
  expect(engine.team).toEqual({ strength: 'light' });
  invoke.mockResolvedValue({ code: 0, stdout: '', stderr: '' });
  await engine.setTeam('strength', 'auto');
  expect(engine.team).toEqual({});
});

describe('saving', () => {
  const OK = { code: 0, stdout: '', stderr: '' };
  /** Each save as it reached the app, and the way to end it. */
  function held() {
    const open: { key: string; end: (out: typeof OK) => void }[] = [];
    invoke.mockImplementation((_cmd: string, { key }: { key: string }) => new Promise((end) => open.push({ key, end })));
    return open;
  }
  const settle = () => new Promise((r) => setTimeout(r));

  it('goes one at a time, so two settings in a row are both kept', async () => {
    const open = held();
    const all = Promise.allSettled([engine.setTeam('fonts', 'Futura'), engine.setTeam('colors', 'navy'), engine.setDefaultEditor('gimp')]);
    await settle();
    expect(open.map((o) => o.key)).toEqual(['team.fonts']);
    open[0].end(OK);
    await settle();
    expect(open.map((o) => o.key)).toEqual(['team.fonts', 'team.colors']);
    // One that fails holds nothing up.
    open[1].end({ ...OK, code: 1, stderr: 'no' });
    await settle();
    expect(open.map((o) => o.key)).toEqual(['team.fonts', 'team.colors', 'default_editor']);
    open[2].end(OK);
    expect((await all).map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
    expect(engine.team).toEqual({ fonts: 'Futura' });
  });

  it('says of each setting whether it is being saved, and what went wrong', async () => {
    const open = held();
    const saves = new TeamSaves();
    const fonts = saves.save('fonts', 'Futura');
    const colors = saves.save('colors', 'navy');
    expect(saves.busy).toEqual({ fonts: true, colors: true });
    await settle();
    open[0].end(OK);
    expect(await fonts).toBe(true);
    expect(saves.busy).toEqual({ colors: true });
    await settle();
    open[1].end({ ...OK, code: 1, stderr: 'no room' });
    expect(await colors).toBe(false);
    expect(saves.busy).toEqual({});
    expect(saves.failed).toEqual({ colors: 'no room' });
    expect(await saves.save('fonts', null)).toBe(false);
    expect(saves.failed.fonts).toBe(OWN_WORDS_RULE);
    expect(open).toHaveLength(2);
    void saves.save('colors', 'red');
    expect(saves.failed.colors).toBeUndefined();
    await settle();
    open[2].end(OK);
    await settle();
  });
});

describe('unsaved work', () => {
  it('holds the step until it is discarded or saved, and forgets it when the work is kept', () => {
    const unsaved = new Unsaved();
    const step = vi.fn();
    unsaved.before(false, step);
    expect(step).toHaveBeenCalledTimes(1);
    unsaved.before(true, step);
    expect([unsaved.asking, step.mock.calls.length]).toEqual([true, 1]);
    unsaved.keep();
    unsaved.go();
    expect([unsaved.asking, step.mock.calls.length]).toEqual([false, 1]);
    unsaved.before(true, step);
    unsaved.go();
    expect([unsaved.asking, step.mock.calls.length]).toEqual([false, 2]);
  });

  it('has its question on the page wherever the builder is not', () => {
    // Loading, no Pro tools and the free edition each take the builder off the page; the question stands before them all.
    const page = readFileSync(new URL('../src/screens/Mindsets.svelte', import.meta.url), 'utf8');
    const outside = page.indexOf('{#if unsaved.asking && !building}{@render discardQuestion()}{/if}');
    expect(outside).toBeGreaterThan(0);
    expect(outside).toBeLessThan(page.indexOf('<MindsetPreview />'));
  });
});

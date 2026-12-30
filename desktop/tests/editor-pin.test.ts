// "Editors to use" in Settings, and what each choice does to the rest of the app.
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { leftOutNote } from '../src/lib/default-editor';
import { editorPinOptions } from '../src/lib/editor-pin';
import EditorRow from '../src/lib/settings/EditorRow.svelte';
import { drivenEditor, editorAwaitingRestart, openChoices } from '../src/lib/tool-names';

type Input = Parameters<typeof editorPinOptions>[0];
const all: Input = { photoshopFound: true, gimpFound: true, photocraftFound: true, linux: false, saved: 'auto' };
const labels = (over: Partial<Input>) => editorPinOptions({ ...all, ...over }).map((o) => o.label);

describe('the choices of editors to use', () => {
  it('are all, and each editor on this computer alone', () => {
    expect(editorPinOptions(all)).toEqual([
      { value: 'auto', label: 'All I have' },
      { value: 'photoshop', label: 'Only Photoshop' },
      { value: 'gimp', label: 'Only GIMP' },
      { value: 'photocraft', label: 'Only PhotoCraft' }
    ]);
    expect(labels({ photoshopFound: false, photocraftFound: false })).toEqual(['All I have', 'Only GIMP']);
  });

  it('keep an editor while it is not known whether it is here', () => {
    expect(labels({ photoshopFound: null, gimpFound: null, photocraftFound: null })).toHaveLength(4);
  });

  it('never offer Photoshop on Linux', () => {
    expect(labels({ linux: true, photoshopFound: null })).toEqual(['All I have', 'Only GIMP', 'Only PhotoCraft']);
  });

  it('keep a saved choice whose editor is missing, marked', () => {
    expect(labels({ saved: 'photocraft', photocraftFound: false })).toContain('Only PhotoCraft (not found)');
    expect(labels({ saved: 'photoshop', linux: true })).toContain('Only Photoshop (not found)');
  });

  it('are drawn as the row of the default editor is', () => {
    const { body } = render(EditorRow, {
      props: { label: 'Editors to use', help: 'h', options: editorPinOptions(all), value: 'gimp', testid: 'pin', save: async () => {} }
    });
    expect(body).toContain('appearance-none');
    expect(body).toContain('Only PhotoCraft');
  });
});

describe('the default editor when the editors to use leave it out', () => {
  it('says where photos open instead', () => {
    expect(leftOutNote('photoshop', 'gimp')).toBe('Editors to use leaves it out, so photos open in GIMP.');
    expect(leftOutNote('gimp', 'photocraft')).toBe('Editors to use leaves it out, so photos open in PhotoCraft.');
  });

  it('says nothing when it is kept, or none is saved', () => {
    expect(leftOutNote('gimp', 'gimp')).toBe('');
    expect(leftOutNote('gimp', 'auto')).toBe('');
    expect(leftOutNote('auto', 'photoshop')).toBe('');
  });
});

describe.each([
  ['auto', ['Photoshop', 'PhotoCraft', 'GIMP']],
  ['photoshop', ['Photoshop']],
  ['gimp', ['GIMP']],
  ['photocraft', ['PhotoCraft']]
] as const)('with the editors to use set to %s', (pinned, expected) => {
  const found = { photoshopFound: true, gimpFound: true, photocraftFound: true };
  const nothing = { ...found, saved: 'auto' as const, loaded: [], absent: [], pinned };

  it('offers only those to open a photo in', () => {
    expect(openChoices(nothing)).toEqual(expected);
  });

  it('names one of them before the engine has answered, also over a saved default it leaves out', () => {
    expect(drivenEditor(nothing)).toBe(expected[0]);
    const saved = drivenEditor({ ...nothing, saved: 'gimp' });
    expect(saved).toBe(pinned === 'auto' || pinned === 'gimp' ? 'GIMP' : expected[0]);
  });

  it('asks for a restart only for one of them', () => {
    const waiting = editorAwaitingRestart({ ...found, loaded: ['photoshop'], absent: [], pinned });
    expect(waiting).toBe(({ auto: 'GIMP', photoshop: null, gimp: 'GIMP', photocraft: 'PhotoCraft' } as const)[pinned]);
  });
});

it('names PhotoCraft, not Photoshop, when it alone may be used and was not found', () => {
  expect(
    drivenEditor({ saved: 'auto', loaded: [], absent: [], photoshopFound: true, gimpFound: true, photocraftFound: false, pinned: 'photocraft' })
  ).toBe('PhotoCraft');
});

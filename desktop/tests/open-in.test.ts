// Which editors "Open in..." offers for a photo, and the pop-up that asks.
import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import OpenIn from '../src/lib/OpenIn.svelte';
import { openChoices } from '../src/lib/tool-names';

type Input = Parameters<typeof openChoices>[0];
const all: Input = {
  saved: 'auto',
  loaded: ['photoshop', 'gimp', 'photocraft'],
  absent: [],
  photoshopFound: true,
  gimpFound: true,
  photocraftFound: true,
  pinned: 'auto'
};
const offered = (over: Partial<Input>) => openChoices({ ...all, ...over }).map((c) => (c.why ? `${c.editor} (later)` : c.editor));

describe('the editors a photo can be opened in', () => {
  it('are all that are there, the default one first', () => {
    expect(offered({})).toEqual(['Photoshop', 'PhotoCraft', 'GIMP']);
    expect(offered({ saved: 'gimp' })).toEqual(['GIMP', 'Photoshop', 'PhotoCraft']);
  });

  it('are not the ones this computer does not have', () => {
    expect(offered({ loaded: ['photoshop', 'photocraft'], absent: ['photoshop'], photoshopFound: false, gimpFound: false })).toEqual(['PhotoCraft']);
  });

  it('say what to do first when the engine does not have one yet', () => {
    const choices = openChoices({ ...all, loaded: ['photoshop', 'photocraft'] });
    expect(choices.map((c) => c.editor)).toEqual(['Photoshop', 'PhotoCraft', 'GIMP']);
    expect(choices[2]!.why).toContain('restart the engine');
  });

  it('do not have GIMP when the setting leaves it out', () => {
    expect(offered({ loaded: ['photoshop', 'photocraft'], pinned: 'photoshop' })).toEqual(['Photoshop', 'PhotoCraft']);
  });

  it('always have one to try, so the engine can say what is missing', () => {
    const none = { loaded: [], photoshopFound: false, gimpFound: false, photocraftFound: false };
    expect(offered(none)).toEqual(['Photoshop']);
    expect(offered({ ...none, loaded: ['photoshop'], absent: ['photoshop'], photocraftFound: true })).toEqual(['Photoshop', 'PhotoCraft (later)']);
  });
});

describe('the pop-up', () => {
  it('names the photo and has a button for each editor, off for one that has to wait', () => {
    const { body } = render(OpenIn, {
      props: {
        name: 'beach.jpg',
        choices: [{ editor: 'PhotoCraft', why: null }, { editor: 'GIMP', why: 'Restart the engine first.' }],
        onpick: () => {},
        onclose: () => {}
      }
    });
    const button = (id: string) => new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`).exec(body)?.[0] ?? '';
    expect(body).toContain('beach.jpg');
    expect(button('open-in-PhotoCraft')).not.toBe('');
    expect(button('open-in-PhotoCraft')).not.toContain('disabled=""');
    expect(button('open-in-GIMP')).toContain('disabled=""');
    expect(body).toContain('Restart the engine first.');
    expect(button('open-in-cancel')).not.toBe('');
  });
});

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
const offered = (over: Partial<Input>) => openChoices({ ...all, ...over });

describe('the editors a photo can be opened in', () => {
  it('are all that are there, the default one first', () => {
    expect(offered({})).toEqual(['Photoshop', 'PhotoCraft', 'GIMP']);
    expect(offered({ saved: 'gimp' })).toEqual(['GIMP', 'Photoshop', 'PhotoCraft']);
  });

  it('are not the ones this computer does not have', () => {
    expect(offered({ loaded: ['photoshop', 'photocraft'], absent: ['photoshop'], photoshopFound: false, gimpFound: false })).toEqual(['PhotoCraft']);
  });

  it('have GIMP and PhotoCraft also when the engine does not, since they open in their own window', () => {
    expect(offered({ loaded: ['photoshop'] })).toEqual(['Photoshop', 'PhotoCraft', 'GIMP']);
    expect(offered({ loaded: ['photocraft'] })).toEqual(['PhotoCraft', 'GIMP']);
  });

  it('do not have GIMP when the setting leaves it out', () => {
    expect(offered({ loaded: ['photoshop', 'photocraft'], pinned: 'photoshop' })).toEqual(['Photoshop', 'PhotoCraft']);
    expect(offered({ loaded: ['photocraft'], pinned: 'photocraft' })).toEqual(['PhotoCraft']);
  });

  it('have an editor the engine has loaded, also when the search did not find it', () => {
    expect(offered({ gimpFound: false, photocraftFound: null })).toEqual(['Photoshop', 'PhotoCraft', 'GIMP']);
  });

  it('always have one to try, so that says what is missing', () => {
    const none = { loaded: [], photoshopFound: false, gimpFound: false, photocraftFound: false };
    expect(offered(none)).toEqual(['Photoshop']);
    expect(offered({ ...none, loaded: ['photoshop'], absent: ['photoshop'], photocraftFound: true })).toEqual(['PhotoCraft']);
  });
});

describe('the pop-up', () => {
  it('names the photo and has a button for each editor', () => {
    const { body } = render(OpenIn, {
      props: {
        name: 'beach.jpg',
        choices: ['PhotoCraft', 'GIMP'],
        onpick: () => {},
        onclose: () => {}
      }
    });
    const button = (id: string) => new RegExp(`<button[^>]*data-testid="${id}"[^>]*>`).exec(body)?.[0] ?? '';
    expect(body).toContain('beach.jpg');
    expect(button('open-in-PhotoCraft')).not.toBe('');
    expect(button('open-in-GIMP')).not.toBe('');
    expect(button('open-in-Photoshop')).toBe('');
    expect(button('open-in-cancel')).not.toBe('');
  });
});

// Things to ask for, on Home: each is one that the team can really do on this plan and in this editor. Pure, so it is unit tested.
import type { ExpertId, TeamContext } from './team';

export interface Ask {
  text: string;
  /** Who does it, the leading one first. */
  who: ExpertId[];
}

export function asksFor(c: TeamContext): Ask[] {
  // The engine is not running, or not yet.
  if (c.plan === null) return [];
  const pro = c.plan === 'pro';
  const edits = c.editor !== null;
  const all: (Ask & { can: boolean })[] = [
    { text: 'Make this photo better', who: ['director', 'colorist', 'critic'], can: edits },
    { text: 'Warm up the light, but keep it natural', who: ['colorist'], can: edits },
    { text: 'Take out the spots and scratches', who: ['retoucher'], can: edits && c.editor !== 'GIMP' },
    { text: 'Add a title in big white letters', who: ['designer'], can: edits },
    { text: 'Find the photos I took last week', who: ['producer'], can: edits && !pro },
    { text: 'Give the photos from my last trip one look', who: ['producer', 'director'], can: edits && pro && c.has('edit_set') },
    { text: 'Make a poster for a bake sale on Saturday', who: ['designer', 'director'], can: pro && c.has('make_graphic') },
    { text: 'Make a short reel with music from these photos', who: ['filmmaker', 'composer'], can: pro && c.has('make_video') && c.has('make_sound') }
  ];
  return all.filter((a) => a.can).map(({ text, who }) => ({ text, who }));
}

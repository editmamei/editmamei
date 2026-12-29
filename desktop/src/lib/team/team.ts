// The eight experts on Home: who they are, and what each does on this plan and in this editor. Pure, so it is unit tested.
// A line here says only what the engine really does. No expert is "free" or "Pro": what needs Pro is said under `adds`.
import type { EditorName } from '../tool-names';

export type ExpertId = 'director' | 'retoucher' | 'colorist' | 'critic' | 'designer' | 'filmmaker' | 'composer' | 'producer';

export interface TeamContext {
  /** Null while it is not known: the engine lists what this plan has once it runs. */
  plan: 'free' | 'pro' | null;
  /** The engine is on its way, so a plan that is not known will be soon. */
  starting: boolean;
  /** The editor photos open in, or null when there is none on this computer. */
  editor: EditorName | null;
  has: (tool: string) => boolean;
}

export interface Expert {
  id: ExpertId;
  name: string;
  job: string;
  /** What Pro adds to this one. */
  adds: string;
  /** It works in the photo editor, so its page leads to that setting. */
  usesEditor?: true;
}

export const TEAM: readonly Expert[] = [
  {
    id: 'director',
    name: 'Director',
    job: 'Picks the look and plans the edit.',
    adds: 'Mindsets: whole ways of editing a photo or a design, each with its own eye and its own plan. The one that fits is picked for you, or you name it. Tune one, or build your own.'
  },
  {
    id: 'retoucher',
    name: 'Retoucher',
    job: "Removes what shouldn't be there, and repairs what should.",
    adds: "Each mindset has its own rules on what may be removed from a photo and what has to stay.",
    usesEditor: true
  },
  {
    id: 'colorist',
    name: 'Colorist',
    job: 'Sets the light and color, in layers.',
    adds: 'Each mindset has its own recipe for light and color, and its own styles.',
    usesEditor: true
  },
  {
    id: 'critic',
    name: 'Critic',
    job: 'Checks the result and says what to fix.',
    adds: 'With a mindset, it also corrects the light and color of a photo where they miss what the mindset wants, as changes you can take out.'
  },
  {
    id: 'designer',
    name: 'Designer',
    job: 'Lays out posters, cards and ads.',
    adds: 'Finished layouts for posters, cards, ads and menus, and mindsets made for design.',
    usesEditor: true
  },
  {
    id: 'filmmaker',
    name: 'Filmmaker',
    job: 'Makes reels, titles and video ads.',
    adds: 'Short videos and GIFs from your photos and your words.'
  },
  {
    id: 'composer',
    name: 'Composer',
    job: 'Writes the music and sound effects.',
    adds: 'Music and sound effects, for a video or on their own.'
  },
  {
    id: 'producer',
    name: 'Producer',
    job: 'Gives a whole set of photos one look.',
    adds: 'One look for a whole set of photos. From your AI app, the same steps on every photo in a folder.'
  }
];

export const expertOf = (id: ExpertId): Expert => TEAM.find((e) => e.id === id)!;

const NEEDS_EDITOR = 'Needs a photo editor on this computer.';
const NEEDS_UPDATE = 'Your Editmamei Pro needs an update for this one.';

/** The experts whose whole work is one tool of the Pro module. */
const OWN_TOOL: Partial<Record<ExpertId, { tool: string; makes: string; does: string }>> = {
  filmmaker: { tool: 'make_video', makes: 'Making video', does: 'Makes reels, slideshows, titles and GIFs from your photos and your words.' },
  composer: { tool: 'make_sound', makes: 'Making music and sound', does: 'Makes music and sound effects, for a video or on their own.' }
};

const LIST = 'Before an edit, big or small, has your AI write down each thing you asked for as a point to check.';

/** What the expert does here now, a line each: the first is the short one on its card. */
export function doesNow(id: ExpertId, c: TeamContext): { line: string; more: string[] } {
  if (c.plan === null) {
    return { line: c.starting ? 'Checking...' : 'Waiting for the editing engine.', more: [] };
  }
  const pro = c.plan === 'pro';
  const own = OWN_TOOL[id];
  if (own) {
    if (!pro) return { line: `${own.makes} needs Pro.`, more: [] };
    return c.has(own.tool) ? { line: 'Ready.', more: [own.does, 'Needs no photo editor.'] } : { line: NEEDS_UPDATE, more: [] };
  }
  switch (id) {
    case 'director':
      return pro
        ? {
            line: 'Makes a checklist and plans with a mindset.',
            more: [
              LIST,
              "When you ask for a better photo without saying how, picks the mindset that fits the photo and your words, and plans the edit with it.",
              'Uses the mindsets you built yourself, too.'
            ]
          }
        : {
            line: 'Turns what you ask into a checklist.',
            more: [
              LIST,
              'When you ask for a better photo without saying how, your AI gets a plan for a good edit: what to look at, what to measure, and the order to work in.',
              'A new poster, flyer or card gets a plan of its own.'
            ]
          };
    case 'retoucher':
      if (!c.editor) return { line: NEEDS_EDITOR, more: [] };
      if (c.editor === 'GIMP') {
        return { line: "Can't work in GIMP.", more: ['GIMP has no retouching. It works in Photoshop and PhotoCraft.'] };
      }
      return {
        line: `Works in ${c.editor}.`,
        more: [
          'Heals spots, scratches and blemishes.',
          'Fills in what you want gone from its surroundings, or copies a clean part over it.',
          'When your AI has the photo checked, it is told to look at the last repaired places again.'
        ]
      };
    case 'colorist':
      if (!c.editor) return { line: NEEDS_EDITOR, more: [] };
      return {
        line: `Works in ${c.editor}.`,
        more: [
          'Sets exposure, contrast, color temperature, curves and more, for the whole photo or for one part of it.',
          c.editor === 'GIMP'
            ? 'Keeps its changes as live filters, so you can adjust one or take it out later.'
            : 'Keeps its changes on layers of their own, so you can adjust one or take it out later.',
          'What you ask of the light and color, like a brighter photo or a cup that should be white, can be measured at the end.'
        ]
      };
    case 'critic':
      if (!c.editor) return { line: NEEDS_EDITOR, more: [] };
      return {
        line: 'Checks the edit against what you asked.',
        more: [
          'When a photo is saved, and when you ask for a check, goes through the list of what you asked for and says what is still open.',
          'Measures what can be measured, like brightness, the shape of the picture or the words on a design. Your AI judges the rest by eye.',
          `${pro ? 'Without a mindset, says' : 'Says'} so when an edit gives the photo a new color cast, washes out whites or turns blacks gray, and when text runs off the page or over other text.`,
          ...(pro
            ? [
                'With a mindset, corrects the light and color of a photo where they miss what the mindset wants. Each correction is a change of its own named "Critic", which you can take out.',
                'A design gets a critique from its mindset, and no corrections.'
              ]
            : ['It only reports: it never stops a save and never changes the photo.'])
        ]
      };
    case 'designer': {
      const checked = 'The Critic looks for the words you asked for, and for text that runs off the page or over other text.';
      const inEditor =
        c.editor === 'GIMP'
          ? 'Adds text to your photos and designs in GIMP.'
          : `Adds text, shapes and layer styles to your photos and designs in ${c.editor}.`;
      if (pro && c.has('make_graphic')) {
        return {
          line: 'Lays out finished pages.',
          more: [
            'Lays out posters, cards, ads and menus from your words and photos.',
            ...(c.has('make_font') ? ['Makes a font of your own, from your words or a photo of your handwriting.'] : []),
            ...(c.editor ? [inEditor, checked] : [])
          ]
        };
      }
      if (!c.editor) return { line: NEEDS_EDITOR, more: [] };
      return {
        line: `Works in ${c.editor}.`,
        more: [inEditor, 'Starts a new design from a plan: its size, type, colors, and what is read first.', checked]
      };
    }
    default: {
      const edits = pro && c.editor !== null;
      return {
        line: edits ? 'Edits a whole set in one look.' : 'Finds photos in your folders.',
        more: [
          ...(edits ? ['Edits a set of photos, like a trip or a wedding, so they look like one.', 'From your AI app, runs the same steps on every photo in a folder.'] : []),
          'Finds photos in a folder by name, date, camera or stars, and shows them small in one picture to choose from.',
          ...(c.editor ? ['When you ask for photos that match, compares each with the first, and says when one looks lighter, darker, warmer or cooler.'] : [])
        ]
      };
    }
  }
}

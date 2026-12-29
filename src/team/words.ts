/**
 * What each team setting means, in the words an AI works by. The one place these levels are
 * written, for the plan with a mindset and the general plan alike.
 */
import type { TeamSettings } from '../core/team-settings.js';

const STRENGTH: Record<NonNullable<TeamSettings['strength']>, string> = {
  light:
    'Colorist, light: use about 60% of each amount a recipe gives for light and color, and stop ' +
    'at the first version that is clearly better.',
  strong:
    'Colorist, strong: use about one and a half times each amount a recipe gives for light and ' +
    'color, so the edit is plain to see. Whites keep their texture and skin stays believable.',
};

const REMOVAL: Record<NonNullable<TeamSettings['removal']>, string> = {
  never:
    'Retoucher, removes nothing: leave everything that is in the photo in it, spots on skin too. ' +
    'Crop or darken a distraction instead.',
  distractions:
    'Retoucher, small distractions only: remove dust, spots, litter and what cuts in at the ' +
    'edges. Leave people, buildings and anything that belongs to the place.',
  anything:
    'Retoucher, anything that weakens the photo: larger things may go too (a sign, a car, a ' +
    'stranger in the background). Never the subject or what the photo is about. Say what went.',
};

const CRITIC: Record<'relaxed' | 'strict', string> = {
  relaxed:
    'Critic, relaxed: fix every warning and what anyone would notice. Leave small imperfections, ' +
    'and do not start another round for them.',
  strict:
    'Critic, strict: go through every point of the check up close, fix the small faults too, and ' +
    'check once more after the last fix.',
};

export const SHAPES: Record<NonNullable<TeamSettings['video_shape']>, string> = {
  reel: 'tall, format "reel" (1080 x 1920)',
  portrait: 'portrait, format "portrait" (1080 x 1350)',
  square: 'square, format "square" (1080 x 1080)',
  wide: 'wide, format "wide" (1920 x 1080)',
};

const LENGTHS: Record<NonNullable<TeamSettings['video_length']>, string> = {
  short: 'about 8 seconds',
  medium: 'about 15 seconds',
  long: 'about 30 seconds',
};

const STYLES: Record<NonNullable<TeamSettings['music_style']>, string> = {
  cinematic: 'a cinematic build',
  piano: 'emotional piano',
  orchestral: 'orchestral, like a trailer',
  warm: 'warm, like a documentary',
  pop: 'upbeat pop',
  lofi: 'lo-fi',
  ambient: 'ambient',
  tech: 'motion design and tech',
  synthwave: 'synthwave',
};

/** The loudness (LUFS) each level finishes a sound at. Without one the tools use -16. */
export const LEVELS: Record<NonNullable<TeamSettings['sound_level']>, number> = {
  quiet: -22,
  loud: -12,
};

/** For the plan of a photo's edit. A mindset the person built keeps its own strength and removals. */
export function photoWords(t: TeamSettings, ownMindset: boolean): string[] {
  return [
    ...(t.strength && !ownMindset ? [STRENGTH[t.strength]] : []),
    ...(t.removal && !ownMindset ? [REMOVAL[t.removal]] : []),
    ...(t.photo_critic ? [CRITIC[t.photo_critic]] : []),
  ];
}

/** For the plan of a design. A mindset the person built keeps its own type and colors. */
export function designWords(t: TeamSettings, ownMindset: boolean): string[] {
  return [
    ...(t.fonts && !ownMindset
      ? [
          `Designer, usual fonts (names this person typed): "${t.fonts}". Use them when the request names none.`,
        ]
      : []),
    ...(t.colors && !ownMindset
      ? [
          `Designer, usual colors (names or codes this person typed): "${t.colors}". Use them when the request names none.`,
        ]
      : []),
    ...(t.design_critic ? [CRITIC[t.design_critic]] : []),
  ];
}

/** For the check of a finished edit. What may be removed is said again: a finding can propose it. */
export function reviewWords(t: TeamSettings, design: boolean, ownMindset: boolean): string[] {
  const level = design ? t.design_critic : t.photo_critic;
  return [
    ...(t.removal && !design && !ownMindset ? [REMOVAL[t.removal]] : []),
    ...(level ? [CRITIC[level]] : []),
  ];
}

const soundLevel = (t: TeamSettings): string[] =>
  t.sound_level
    ? [
        `Composer, how loud: ${LEVELS[t.sound_level]} LUFS. Leave loudness out of the call and the sound ends up there; give it only when the request asks for another.`,
      ]
    : [];

/** For make_video's guide. */
export function videoWords(t: TeamSettings): string[] {
  return [
    ...(t.video_shape
      ? [
          `Filmmaker, usual shape: ${SHAPES[t.video_shape]}, when the request names none. A video made to match a photo or a template keeps that shape.`,
        ]
      : []),
    ...(t.video_length
      ? [`Filmmaker, usual length: ${LENGTHS[t.video_length]}, when the request names none.`]
      : []),
    ...soundLevel(t),
  ];
}

/** For make_sound's guide. */
export function soundWords(t: TeamSettings): string[] {
  return [
    ...(t.music_style
      ? [
          `Composer, usual style: ${STYLES[t.music_style]}, when the request and the video it goes with ask for no other.`,
        ]
      : []),
    ...soundLevel(t),
  ];
}

/** The mindset the person wants tried first. */
export function firstWords(mindset: string): string {
  const own = /^mine-(.+)$/.exec(mindset)?.[1];
  return (
    `Director: this person wants ${own ? `their own mindset "${own}" (my_mindset "${own}")` : `mindset "${mindset}"`} ` +
    'tried first. Use it, in place of the default, unless their words call for another.'
  );
}

export const HEADING =
  'Set by this person for their team. The words of the request come before these, and these come ' +
  'before what is said above:';

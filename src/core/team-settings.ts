/**
 * What a person set for their team in Editmamei Desktop (or with `editmamei config set team.<key>`):
 * one small choice per expert, kept under `team` in settings.json. A missing key means "as it comes".
 * What each choice does is in src/team; this file only says which values there are.
 */

/** The keys that take one of a few words. */
export const TEAM_CHOICES = {
  /** Retoucher: how far a planned edit goes when it removes things. */
  removal: ['never', 'distractions', 'anything'],
  /** Colorist: how strong a planned edit is. */
  strength: ['light', 'strong'],
  /** Critic: how small a fault is still told, on photos and on designs. */
  photo_critic: ['relaxed', 'strict'],
  design_critic: ['relaxed', 'strict'],
  /** Producer: the photos of a set keep some of their own light. */
  set_match: ['loose'],
  /** Designer: the editor a new design or a blank page starts in. */
  design_editor: ['photoshop', 'gimp', 'photocraft'],
  /** Filmmaker: a video's usual shape and length. */
  video_shape: ['reel', 'portrait', 'square', 'wide'],
  video_length: ['short', 'medium', 'long'],
  /** Composer: the usual style, and how loud the finished sound is. */
  music_style: [
    'cinematic',
    'piano',
    'orchestral',
    'warm',
    'pop',
    'lofi',
    'ambient',
    'tech',
    'synthwave',
  ],
  sound_level: ['quiet', 'loud'],
} as const;

type Choices = typeof TEAM_CHOICES;
export type TeamChoiceKey = keyof Choices;

export type TeamSettings = {
  -readonly [K in TeamChoiceKey]?: Choices[K][number];
} & {
  /** Director: the mindset tried first, a built-in one's id or `mine-<name>`. */
  mindset?: string;
  /** Designer: the usual fonts and colors, in the person's words. */
  fonts?: string;
  colors?: string;
};
export type TeamKey = keyof TeamSettings;

/** The longest fonts or colors text. */
export const TEAM_WORDS_MAX = 80;
/**
 * Names of fonts and colors, and color codes. Nothing else gets in: the text becomes part of what
 * the AI reads, and of a command line.
 */
const WORDS = /^[\p{L}\p{N}#][\p{L}\p{M}\p{N} ,.#-]*$/u;
const MINDSET = /^(?:mine-[a-z0-9][a-z0-9-]{0,39}|[a-z][a-z_]{1,39})$/;

export const TEAM_KEYS: readonly TeamKey[] = [
  'mindset',
  ...(Object.keys(TEAM_CHOICES) as TeamChoiceKey[]),
  'fonts',
  'colors',
];

/** What `key` takes, in words for an error. */
export function teamValues(key: TeamKey): string {
  if (key === 'mindset') return 'auto, a mindset id, or mine-<name>';
  if (key === 'fonts' || key === 'colors') {
    return `auto, or up to ${TEAM_WORDS_MAX} letters, digits, spaces, commas, periods, dashes and #`;
  }
  return `one of auto|${TEAM_CHOICES[key].join('|')}`;
}

/** Whether `value` is one `key` may hold. */
export function isTeamValue(key: TeamKey, value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (key === 'mindset') return MINDSET.test(value);
  if (key === 'fonts' || key === 'colors') {
    return value.length <= TEAM_WORDS_MAX && WORDS.test(value) && value === value.trim();
  }
  return (TEAM_CHOICES[key] as readonly string[]).includes(value);
}

/** The well-formed settings in `raw`. Anything else reads as not set. */
export function coerceTeam(raw: unknown): TeamSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const r = raw as Record<string, unknown>;
  return Object.fromEntries(
    TEAM_KEYS.filter((k) => Object.hasOwn(r, k) && isTeamValue(k, r[k])).map((k) => [k, r[k]])
  ) as TeamSettings;
}

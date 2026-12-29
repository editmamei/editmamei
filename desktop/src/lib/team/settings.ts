// What a person can set on each expert's page, and when a setting is there: only where it does something on this plan
// and with this Pro module. The values are the engine's own (src/core/team-settings.ts). Pure, so it is unit tested.
import { isTeamValue, TEAM_WORDS_MAX, type TeamKey, type TeamSettings } from '../../../../src/core/team-settings';
import type { ExpertId, TeamContext } from './team';

export interface TeamSetting {
  key: TeamKey;
  expert: ExpertId;
  label: string;
  help: string;
  /** What it is called when nothing is set. */
  auto: string;
  /** The values besides that one. Without them the person writes the value. */
  options?: readonly (readonly [value: string, label: string])[];
  /** An example of what to write. */
  example?: string;
  /** Needs this tool of the Pro module. */
  tool?: string;
  /** Only on Pro. */
  pro?: true;
  /** On Pro the module has to follow it, and one that does not would work against it. */
  followed?: true;
}

const CRITIC_HELP = 'What it measures stays the same, and a warning is never left out.';

export const TEAM_SETTINGS: readonly TeamSetting[] = [
  {
    key: 'removal',
    expert: 'retoucher',
    label: 'What it may remove',
    help: 'When you ask for a better photo without saying how.',
    auto: 'What the photo calls for',
    options: [
      ['never', 'Nothing'],
      ['distractions', 'Small distractions'],
      ['anything', 'Anything that weakens the photo']
    ],
    followed: true
  },
  {
    key: 'strength',
    expert: 'colorist',
    label: 'How strong its edits are',
    help: 'Light keeps close to your photo. Strong is plain to see.',
    auto: 'Moderate',
    options: [
      ['light', 'Light'],
      ['strong', 'Strong']
    ],
    followed: true
  },
  {
    key: 'photo_critic',
    expert: 'critic',
    label: 'How strict it is with photos',
    help: CRITIC_HELP,
    auto: 'Balanced',
    options: [
      ['relaxed', 'Relaxed: clear problems'],
      ['strict', 'Strict: small ones too']
    ],
    followed: true
  },
  {
    key: 'design_critic',
    expert: 'critic',
    label: 'How strict it is with designs',
    help: CRITIC_HELP,
    auto: 'Balanced',
    options: [
      ['relaxed', 'Relaxed: clear problems'],
      ['strict', 'Strict: small ones too']
    ],
    followed: true
  },
  {
    key: 'fonts',
    expert: 'designer',
    label: 'Usual fonts',
    help: 'Used when you name none.',
    auto: 'None',
    example: 'Futura, Garamond'
  },
  {
    key: 'colors',
    expert: 'designer',
    label: 'Usual colors',
    help: 'Used when you name none. Names or codes.',
    auto: 'None',
    example: 'navy, #F4C542'
  },
  {
    key: 'video_shape',
    expert: 'filmmaker',
    label: 'Usual shape',
    help: 'Used when you name none. A video made to match a photo or a template keeps that shape.',
    auto: 'What the video is for',
    options: [
      ['reel', 'Tall, for reels (9:16)'],
      ['portrait', 'Portrait (4:5)'],
      ['square', 'Square (1:1)'],
      ['wide', 'Wide (16:9)']
    ],
    tool: 'make_video',
    pro: true
  },
  {
    key: 'video_length',
    expert: 'filmmaker',
    label: 'Usual length',
    help: 'Used when you name none.',
    auto: 'What the video needs',
    options: [
      ['short', 'Short, about 8 seconds'],
      ['medium', 'Medium, about 15 seconds'],
      ['long', 'Long, about 30 seconds']
    ],
    tool: 'make_video',
    pro: true
  },
  {
    key: 'music_style',
    expert: 'composer',
    label: 'Usual style',
    help: 'Used when neither you nor the video asks for another.',
    auto: 'What fits',
    options: [
      ['cinematic', 'Cinematic'],
      ['piano', 'Emotional piano'],
      ['orchestral', 'Orchestral'],
      ['warm', 'Warm, like a documentary'],
      ['pop', 'Upbeat pop'],
      ['lofi', 'Lo-fi'],
      ['ambient', 'Ambient'],
      ['tech', 'Tech'],
      ['synthwave', 'Synthwave']
    ],
    tool: 'make_sound',
    pro: true
  },
  {
    key: 'sound_level',
    expert: 'composer',
    label: 'How loud',
    help: 'For a sound on its own, and for the sound of a video.',
    auto: 'Normal',
    options: [
      ['quiet', 'Quiet'],
      ['loud', 'Loud']
    ],
    tool: 'make_sound',
    pro: true
  },
  {
    key: 'set_match',
    expert: 'producer',
    label: 'How closely the photos match',
    help: 'Loosely lets each photo keep some of its own light and warmth.',
    auto: 'Closely',
    options: [['loose', 'Loosely']],
    pro: true,
    followed: true
  }
];

export interface SettingsContext extends Pick<TeamContext, 'plan' | 'editor' | 'has'> {
  /** What is set; null on an engine without these settings, which would ignore them. */
  team: TeamSettings | null;
  followed: readonly string[];
}

/** The settings that do something on this expert's page now. */
export function settingsOf(expert: ExpertId, c: SettingsContext): TeamSetting[] {
  if (!c.team || c.plan === null) return [];
  // GIMP has no retouching.
  if (expert === 'retoucher' && c.editor === 'GIMP') return [];
  const pro = c.plan === 'pro';
  return TEAM_SETTINGS.filter(
    (s) =>
      s.expert === expert &&
      (pro || !s.pro) &&
      (!s.tool || c.has(s.tool)) &&
      (!pro || !s.followed || c.followed.includes(s.key))
  );
}

/** Whether the Director's page can offer the mindset to try first. */
export const picksFirst = (c: SettingsContext): boolean => c.team !== null && c.plan === 'pro';

export const OWN_WORDS_RULE = `Use up to ${TEAM_WORDS_MAX} letters, digits, spaces, commas, periods, dashes and #.`;

/** What the person wrote, ready to save: 'auto' for nothing, null for text the setting can't hold. */
export function writtenValue(key: TeamKey, text: string): string | null {
  const v = text.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (/^(?:auto|null)?$/i.test(v)) return 'auto';
  return isTeamValue(key, v) ? v : null;
}

/** Which one counts when several say something: the same rule on every page. */
export const orderLine = (expert: ExpertId, plan: TeamContext['plan']): string =>
  plan === 'pro' && ['retoucher', 'colorist', 'designer'].includes(expert)
    ? 'What you ask for comes first, then a mindset you built yourself, then what you set here.'
    : 'What you ask for comes first, then what you set here.';
